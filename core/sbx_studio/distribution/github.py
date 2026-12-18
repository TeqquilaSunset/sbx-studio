"""Клиент API GitHub для публикации релиза (T-3.5.2, FR-DST-05, NFR-PRV-01, NFR-SEC-11).

Запросы идут через общий HTTP-клиент ядра `platform/http.py::create_client`
(системный прокси и доверие, сокрытие секретов в журналах запросов). Токен
`gh` передаётся заголовком Authorization и в журналы операции не пишется.
Наличие `gh` и вход проверяются через `ProcessRunner` (10.2: процессы — только
через `platform.processes`), сеть для этого не нужна.
"""

from __future__ import annotations

import asyncio
import contextlib
import re
import shutil
import time
from collections.abc import AsyncIterator, Callable, Sequence
from pathlib import Path
from typing import Any, Literal, cast

import httpx

from sbx_studio.ops.engine import OperationContext
from sbx_studio.ops.models import LogLevel
from sbx_studio.platform.http import create_client
from sbx_studio.platform.processes import TIMEOUT_NORMAL_S, ProcessResult, ProcessRunner
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody

#: Адреса API GitHub по умолчанию: REST и загрузка ресурсов релиза.
DEFAULT_API_URL = "https://api.github.com"
DEFAULT_UPLOAD_URL = "https://uploads.github.com"
#: Исполняемый файл `gh` и версия REST API в заголовке запроса.
GH_EXECUTABLE = "gh"
API_VERSION = "2022-11-28"
#: Размер блока потоковой загрузки ресурса (1 МиБ) и предел фрагмента тела ошибки.
BLOCK_BYTES = 1024 * 1024
BODY_FRAGMENT_LIMIT = 200
_ACCOUNT_PATTERN = re.compile(r"Logged in to github\.com account\s+(\S+)")

#: Фазы этапа публикации для обработчика операции.
StagePhase = Literal["start", "done"]
StageCallback = Callable[[str, StagePhase], None]


# --- проверка gh и токен ----------------------------------------------------


def find_gh() -> str | None:
    """Путь к `gh` в PATH или None."""
    return shutil.which(GH_EXECUTABLE)


def _result_ok(result: ProcessResult) -> bool:
    return result.exit_code == 0 and not result.cancelled and not result.timed_out


def _output_tail(result: ProcessResult, *, max_lines: int = 10) -> str:
    """Последние непустые строки вывода процесса — для `technical`."""
    text = "\n".join(part for part in (result.stdout, result.stderr) if part)
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    return "\n".join(lines[-max_lines:])


def _stderr_tail(result: ProcessResult, *, max_lines: int = 10) -> str:
    """Последние непустые строки потока ошибок — для `technical` без сырого stdout."""
    lines = [line.strip() for line in result.stderr.splitlines() if line.strip()]
    return "\n".join(lines[-max_lines:])


def gh_logged_in(runner: ProcessRunner) -> tuple[bool, str]:
    """Проверяет вход `gh`: `gh auth status`; второй элемент — последние строки вывода."""
    try:
        result = runner.run([GH_EXECUTABLE, "auth", "status"], timeout=TIMEOUT_NORMAL_S)
    except OSError as error:
        return False, f"gh failed to start: {type(error).__name__}"
    return _result_ok(result), _output_tail(result)


def gh_token(runner: ProcessRunner) -> str:
    """Токен `gh` (`gh auth token`, стандартный вывод без перевода строки) — секрет.

    Stdout читается без сокрытия (`raw_stdout=True`): иначе фильтр замаскировал бы
    токен по виду (`gho-***`), и публикация получила бы 401. Сырой stdout не попадает
    ни в журнал/события процесса, ни в `technical` ошибок; токен регистрируется в
    фильтре сокрытия вызывающей операцией (`ctx.secret`).
    """
    try:
        result = runner.run(
            [GH_EXECUTABLE, "auth", "token"],
            timeout=TIMEOUT_NORMAL_S,
            raw_stdout=True,
        )
    except OSError as error:
        raise _not_logged_in(f"gh failed to start: {type(error).__name__}") from error
    if not _result_ok(result):
        tail = _stderr_tail(result) or f"gh auth token exited with {result.exit_code}"
        raise _not_logged_in(tail)
    token = result.stdout.strip()
    if not token:
        raise _not_logged_in("gh auth token returned an empty token")
    return token


def parse_account(output: str) -> str | None:
    """Имя учётной записи из строки `Logged in to github.com account <имя>`."""
    match = _ACCOUNT_PATTERN.search(output)
    return match.group(1) if match is not None else None


def _not_logged_in(technical: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="release.gh_not_logged_in",
            hints=["release.hint.login"],
            technical=technical,
        )
    )


# --- запросы API ------------------------------------------------------------


def _headers(token: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": API_VERSION,
    }


def _error_params_none(operation: str) -> dict[str, Any]:
    return {"operation": operation, "status": None}


def _raise_for_status(response: httpx.Response, operation: str) -> None:
    status = response.status_code
    if 200 <= status < 300:
        return
    technical = response.text[:BODY_FRAGMENT_LIMIT] or (
        f"GitHub API {operation} failed with HTTP {status}"
    )
    if status in (401, 403):
        raise CodeError(ErrorBody(code="release.gh_not_logged_in", technical=technical))
    if status == 429:
        raise CodeError(ErrorBody(code="release.rate_limited", technical=technical))
    raise CodeError(
        ErrorBody(
            code="release.request_failed",
            params={"operation": operation, "status": status},
            technical=technical,
        )
    )


async def _send(
    client: httpx.AsyncClient,
    method: str,
    url: str,
    *,
    operation: str,
    **kwargs: Any,
) -> httpx.Response:
    try:
        return await client.request(method, url, **kwargs)  # outbound: release.publish
    except httpx.RequestError as error:
        technical = f"{type(error).__name__}: {error}"[:BODY_FRAGMENT_LIMIT]
        raise CodeError(
            ErrorBody(
                code="release.request_failed",
                params=_error_params_none(operation),
                technical=technical,
            )
        ) from error


def _invalid_json(response: httpx.Response, operation: str, reason: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="release.request_failed",
            params={"operation": operation, "status": response.status_code},
            technical=f"invalid GitHub API response: {reason}"[:BODY_FRAGMENT_LIMIT],
        )
    )


def _json_object(response: httpx.Response, operation: str) -> dict[str, Any]:
    try:
        data: object = response.json()
    except ValueError as error:
        raise _invalid_json(response, operation, type(error).__name__) from error
    if not isinstance(data, dict):
        raise _invalid_json(response, operation, f"expected object, got {type(data).__name__}")
    return cast(dict[str, Any], data)


def _release_id(data: dict[str, Any], operation: str, response: httpx.Response) -> str:
    raw = data.get("id")
    if isinstance(raw, bool) or not isinstance(raw, (int, str)) or str(raw) == "":
        raise CodeError(
            ErrorBody(
                code="release.request_failed",
                params={"operation": operation, "status": response.status_code},
                technical="GitHub API response has no release id",
            )
        )
    return str(raw)


# --- публикация --------------------------------------------------------------


def _notify(on_stage: StageCallback | None, stage: str, phase: StagePhase) -> None:
    if on_stage is not None:
        on_stage(stage, phase)


async def _upload_asset(
    ctx: OperationContext,
    client: httpx.AsyncClient,
    headers: dict[str, str],
    upload_url: str,
    repository: str,
    release_id: str,
    asset: Path,
) -> None:
    """Загружает ресурс потоком блоков с прогрессом по байтам и отменой между блоками."""
    size = asset.stat().st_size
    started = time.monotonic()
    done = 0
    if ctx.cancel.is_set():
        raise SbxError("sbx.cancelled")
    ctx.progress(0, size, unit="bytes", rate=0.0)

    async def body() -> AsyncIterator[bytes]:
        nonlocal done
        with asset.open("rb") as handle:
            while True:
                if ctx.cancel.is_set():
                    raise SbxError("sbx.cancelled")
                block = await asyncio.to_thread(handle.read, BLOCK_BYTES)
                if not block:
                    break
                yield block
                done += len(block)
                elapsed = time.monotonic() - started
                rate = done / elapsed if elapsed > 0 else 0.0
                ctx.progress(done, size, unit="bytes", rate=rate)
                if ctx.cancel.is_set():
                    raise SbxError("sbx.cancelled")

    upload_headers = {
        **headers,
        "Content-Type": "application/octet-stream",
        "Content-Length": str(size),
    }
    response = await _send(
        client,
        "POST",
        f"{upload_url}/repos/{repository}/releases/{release_id}/assets",
        operation="upload_asset",
        headers=upload_headers,
        params={"name": asset.name},
        content=body(),
    )
    _raise_for_status(response, "upload_asset")
    elapsed = time.monotonic() - started
    ctx.progress(size, size, unit="bytes", rate=size / elapsed if elapsed > 0 else 0.0)
    data = _json_object(response, "upload_asset")
    uploaded_size = data.get("size")
    if uploaded_size != size:
        raise CodeError(
            ErrorBody(
                code="release.asset_mismatch",
                params={"name": asset.name},
                technical=f"uploaded asset {asset.name} has size {uploaded_size}, expected {size}",
            )
        )


async def _delete_release(
    client: httpx.AsyncClient,
    headers: dict[str, str],
    api_url: str,
    repository: str,
    release_id: str,
) -> None:
    response = await _send(
        client,
        "DELETE",
        f"{api_url}/repos/{repository}/releases/{release_id}",
        operation="delete_release",
        headers=headers,
    )
    _raise_for_status(response, "delete_release")


async def _delete_draft_quietly(
    client: httpx.AsyncClient,
    headers: dict[str, str],
    api_url: str,
    repository: str,
    release_id: str,
) -> None:
    """Лучшее усилие: убирает черновик после сбоя, исходную ошибку не подменяет."""
    with contextlib.suppress(Exception, asyncio.CancelledError):
        await client.delete(  # outbound: release.publish
            f"{api_url}/repos/{repository}/releases/{release_id}",
            headers=headers,
        )


async def _publish_with_client(
    ctx: OperationContext,
    client: httpx.AsyncClient,
    *,
    token: str,
    repository: str,
    tag: str,
    title: str,
    notes: str,
    assets: Sequence[Path],
    replace: bool,
    api_url: str,
    upload_url: str,
    on_stage: StageCallback | None,
) -> str:
    headers = _headers(token)
    releases_url = f"{api_url}/repos/{repository}/releases"
    _notify(on_stage, "release", "start")
    if ctx.cancel.is_set():
        raise SbxError("sbx.cancelled")
    existing_response = await _send(
        client,
        "GET",
        f"{releases_url}/tags/{tag}",
        operation="get_release",
        headers=headers,
    )
    existing: dict[str, Any] | None
    if existing_response.status_code == 404:
        existing = None
    elif 200 <= existing_response.status_code < 300:
        existing = _json_object(existing_response, "get_release")
    else:
        _raise_for_status(existing_response, "get_release")
        existing = None  # pragma: no cover - _raise_for_status всегда бросает
    old_id: str | None = None
    if existing is not None and not bool(existing.get("draft", False)):
        if not replace:
            raise CodeError(
                ErrorBody(
                    code="release.tag_exists",
                    params={"tag": tag},
                    technical=f"release for tag {tag} already exists",
                )
            )
        old_id = _release_id(existing, "get_release", existing_response)
    if ctx.cancel.is_set():
        raise SbxError("sbx.cancelled")
    # Черновик с существующим тегом GitHub допускает: старый релиз удаляется
    # только после того, как все ресурсы загружены в новый черновик.
    draft_response = await _send(
        client,
        "POST",
        releases_url,
        operation="create_release",
        headers=headers,
        json={"tag_name": tag, "name": title, "body": notes, "draft": True},
    )
    _raise_for_status(draft_response, "create_release")
    draft = _json_object(draft_response, "create_release")
    draft_id = _release_id(draft, "create_release", draft_response)
    await ctx.log(f"created draft release {draft_id} for {repository} at {tag}")
    _notify(on_stage, "release", "done")
    old_deleted = False
    try:
        _notify(on_stage, "upload", "start")
        for asset in assets:
            if ctx.cancel.is_set():
                raise SbxError("sbx.cancelled")
            await _upload_asset(ctx, client, headers, upload_url, repository, draft_id, asset)
            await ctx.log(f"uploaded release asset {asset.name}")
        _notify(on_stage, "upload", "done")
        if ctx.cancel.is_set():
            raise SbxError("sbx.cancelled")
        if old_id is not None:
            await _delete_release(client, headers, api_url, repository, old_id)
            old_deleted = True
            await ctx.log(f"deleted existing release {old_id} for tag {tag}")
        _notify(on_stage, "publish", "start")
        publish_response = await _send(
            client,
            "PATCH",
            f"{releases_url}/{draft_id}",
            operation="publish_release",
            headers=headers,
            json={"draft": False},
        )
        _raise_for_status(publish_response, "publish_release")
        published = _json_object(publish_response, "publish_release")
        # Ссылка из ответа публикации: у черновика она `untagged-…`.
        html_url = str(published.get("html_url") or "") or str(draft.get("html_url") or "")
        _notify(on_stage, "publish", "done")
    except BaseException:
        if old_deleted:
            # Старый релиз уже удалён: черновик с загруженными ресурсами оставляем,
            # чтобы не потерять и его; исходная ошибка пробрасывается как есть.
            await ctx.log(
                f"publish failed after deleting release {old_id}; "
                f"draft release {draft_id} with uploaded assets was left",
                level=LogLevel.WARNING,
            )
            raise
        await _delete_draft_quietly(client, headers, api_url, repository, draft_id)
        raise
    return html_url


async def publish_release(
    ctx: OperationContext,
    *,
    token: str,
    repository: str,
    tag: str,
    title: str,
    notes: str,
    assets: Sequence[Path],
    replace: bool,
    client: httpx.AsyncClient | None = None,
    api_url: str = DEFAULT_API_URL,
    upload_url: str = DEFAULT_UPLOAD_URL,
    on_stage: StageCallback | None = None,
) -> str:
    """Публикует релиз GitHub: черновик → ресурсы потоком → публикация; возвращает html_url.

    Без переданного `client` клиент создаётся общим `platform/http.py::create_client`.
    При замене (`replace=True`) старый релиз удаляется после загрузки ресурсов в
    черновик и до публикации. При ошибке до удаления старого черновик удаляется
    лучшим усилием; после удаления старого черновик с ресурсами оставляется.
    """
    if client is None:
        async with create_client() as owned:  # outbound: release.publish
            return await _publish_with_client(
                ctx,
                owned,
                token=token,
                repository=repository,
                tag=tag,
                title=title,
                notes=notes,
                assets=assets,
                replace=replace,
                api_url=api_url,
                upload_url=upload_url,
                on_stage=on_stage,
            )
    return await _publish_with_client(
        ctx,
        client,
        token=token,
        repository=repository,
        tag=tag,
        title=title,
        notes=notes,
        assets=assets,
        replace=replace,
        api_url=api_url,
        upload_url=upload_url,
        on_stage=on_stage,
    )


async def verify_release(
    ctx: OperationContext,
    *,
    token: str,
    repository: str,
    tag: str,
    assets: Sequence[Path],
    client: httpx.AsyncClient | None = None,
    api_url: str = DEFAULT_API_URL,
) -> dict[str, Any]:
    """Сверяет релиз после публикации: не черновик, все ресурсы с теми же размерами."""
    if client is None:
        async with create_client() as owned:  # outbound: release.publish
            return await _verify_with_client(
                ctx,
                owned,
                token=token,
                repository=repository,
                tag=tag,
                assets=assets,
                api_url=api_url,
            )
    return await _verify_with_client(
        ctx,
        client,
        token=token,
        repository=repository,
        tag=tag,
        assets=assets,
        api_url=api_url,
    )


async def _verify_with_client(
    ctx: OperationContext,
    client: httpx.AsyncClient,
    *,
    token: str,
    repository: str,
    tag: str,
    assets: Sequence[Path],
    api_url: str,
) -> dict[str, Any]:
    if ctx.cancel.is_set():
        raise SbxError("sbx.cancelled")
    response = await _send(
        client,
        "GET",
        f"{api_url}/repos/{repository}/releases/tags/{tag}",
        operation="verify_release",
        headers=_headers(token),
    )
    _raise_for_status(response, "verify_release")
    data = _json_object(response, "verify_release")
    if bool(data.get("draft", True)):
        raise CodeError(
            ErrorBody(
                code="release.not_published",
                params={"tag": tag},
                technical=f"release {tag} is still a draft after publishing",
            )
        )
    release_assets = data.get("assets")
    sizes: dict[str, object] = {}
    if isinstance(release_assets, list):
        for item in release_assets:
            if isinstance(item, dict) and isinstance(item.get("name"), str):
                sizes[str(item["name"])] = item.get("size")
    for asset in assets:
        expected = asset.stat().st_size
        actual = sizes.get(asset.name)
        if actual != expected:
            raise CodeError(
                ErrorBody(
                    code="release.asset_mismatch",
                    params={"name": asset.name},
                    technical=f"release asset {asset.name}: expected size {expected}, got {actual}",
                )
            )
    return data


__all__ = [
    "API_VERSION",
    "BLOCK_BYTES",
    "DEFAULT_API_URL",
    "DEFAULT_UPLOAD_URL",
    "GH_EXECUTABLE",
    "StageCallback",
    "StagePhase",
    "find_gh",
    "gh_logged_in",
    "gh_token",
    "parse_account",
    "publish_release",
    "verify_release",
]
