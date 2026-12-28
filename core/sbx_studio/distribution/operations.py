"""Обработчики операций раздачи: `template.remove`, `image.export`, `template.load`,
`dist.copy`, `dist.publish`.

Удаление шаблона проверяет его наличие и использование песочницами, затем
выполняет команду и сверяет отсутствие. Экспорт создаёт чистую песочницу из
шаблона, останавливает её, сохраняет тар, пишет сумму и паспорт; очистка
песочницы идёт в `finally`. Импорт проверяет файл и сумму (если есть рядом),
загружает тар и сверяет появление шаблона. Копирование выпуска переносит тар,
сумму и паспорт в папку назначения блоками с прогрессом и сверяет сумму копии;
публикация релиза GitHub проводит черновик через `gh`-токен, загрузку
ресурсов и публикацию.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import re
import time
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, cast
from uuid import uuid4

from pydantic import JsonValue

from sbx_studio.distribution import github
from sbx_studio.distribution.passport import (
    ReplaceFailed,
    checksum_path_for,
    file_sha256,
    parse_tar_name,
    passport_path_for,
    read_checksum,
    read_passport,
    replace_with_backups,
    write_checksum,
    write_passport,
)
from sbx_studio.ops.engine import OperationContext
from sbx_studio.ops.models import LogLevel, StepStatus
from sbx_studio.pipeline.runtime import call_cli, checkpoint
from sbx_studio.platform import folders
from sbx_studio.registry.release import (
    release_passport_from_tar_passport,
    save_image_from_passport,
)
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import SandboxInfo, TemplateImage
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized, Params

if TYPE_CHECKING:
    from sbx_studio.distribution.service import DistributionService
    from sbx_studio.pipeline.models import TarPassport

#: Префикс имени чистой песочницы экспорта и предел длины имени песочницы.
EXPORT_SANDBOX_PREFIX = "sbxstudio-export-"
SANDBOX_NAME_MAX = 63
#: Размер блока копирования тара в папку (1 МиБ).
COPY_BLOCK_BYTES = 1024 * 1024

_DIST_STEPS = {
    "create": "step.distribution.create",
    "stop": "step.distribution.stop",
    "save": "step.distribution.save",
    "passport": "step.distribution.passport",
    "check": "step.distribution.check",
    "load": "step.distribution.load",
    "verify": "step.distribution.verify",
    "image": "step.store.fetch.image",
    "copy": "step.distribution.copy",
    "gh": "step.distribution.gh",
    "token": "step.distribution.token",
    "release": "step.distribution.release",
    "upload": "step.distribution.upload",
    "publish": "step.distribution.publish",
}

_TEMPLATE_STEPS = {
    "check": "step.templates.check",
    "remove": "step.templates.remove",
    "verify": "step.templates.verify",
}


def _title(code: str) -> Localized:
    return Localized(code=code)


@dataclass(frozen=True, slots=True)
class TarInspection:
    """Итог проверки файла тара перед загрузкой шаблона."""

    path: Path
    checksum_verified: bool
    passport: TarPassport | None


# --- чистые помощники шаблонов ----------------------------------------------


def qualify_repository(repository: str) -> str:
    """Репозиторий с доменом — как есть; без домена — дополняется docker.io/library/."""
    repo = repository.strip()
    first = repo.split("/", 1)[0]
    if "." in first or ":" in first or first == "localhost":
        return repo
    return "docker.io/library/" + repo


def template_reference(repository: str, tag: str) -> str:
    """Полная ссылка шаблона `docker.io/library/<имя>:<версия>`."""
    qualified = qualify_repository(repository)
    return f"{qualified}:{tag}" if tag else qualified


def image_template_reference(name: str, version: str) -> str:
    """Ссылка шаблона, который снимает конвейер сборки для образа."""
    return f"docker.io/library/{name}:{version}"


def is_service_template(repository: str) -> bool:
    """Служебные образы сборщика, которые не показываются среди шаблонов образа."""
    return repository.endswith(("sbx-kit-src", "sandbox-kit-assembled"))


def template_uses_image(template: TemplateImage, name: str, version: str) -> bool:
    """Шаблон соответствует образу библиотеки: имя репозитория и версия совпали."""
    repository_name = template.repository.rsplit("/", 1)[-1]
    return template.tag == version and repository_name == name


def sandbox_uses_template(info: SandboxInfo, template: TemplateImage) -> bool:
    """Песочница создана из шаблона: digest совпал или образ оканчивается на :тег."""
    if template.digest and info.image_digest == template.digest:
        return True
    return bool(template.tag and info.image.endswith(":" + template.tag))


def export_sandbox_name(image: str, operation_id: str) -> str:
    """Имя чистой песочницы экспорта: `sbxstudio-export-<образ>-<6 символов id>`."""
    slug = re.sub(r"[^a-z0-9]+", "-", image.lower()).strip("-")
    source = re.sub(r"[^a-z0-9]", "", operation_id.lower())
    suffix = source[-6:] if len(source) >= 6 else (source + uuid4().hex)[:6]
    limit = SANDBOX_NAME_MAX - len(EXPORT_SANDBOX_PREFIX) - len(suffix) - 1
    slug = slug[:limit].rstrip("-") or "image"
    return f"{EXPORT_SANDBOX_PREFIX}{slug}-{suffix}"


def expected_template_from_tar_name(file_name: str) -> str | None:
    """Ссылка шаблона по имени файла `<имя>-<версия>.tar`; не разбирается — None."""
    parsed = parse_tar_name(file_name)
    if parsed is None:
        return None
    name, version = parsed
    return image_template_reference(name, version)


# --- сбор использующих песочниц ---------------------------------------------


async def _sandbox_names(
    ctx: OperationContext, service: DistributionService, template: TemplateImage
) -> list[str]:
    """Имена песочниц, созданных из шаблона (через список и inspect)."""
    client = service.require_client()
    summaries = await call_cli(ctx, client, client.list_sandboxes)
    names: list[str] = []
    for summary in summaries:
        await checkpoint(ctx)
        try:
            info = await call_cli(ctx, client, client.inspect, summary.name)
        except SbxError as error:
            await ctx.log(
                f"could not inspect sandbox {summary.name}: {error.body.code}",
                level=LogLevel.WARNING,
            )
            continue
        if sandbox_uses_template(info, template):
            names.append(info.name or summary.name)
    return names


# --- удаление шаблона --------------------------------------------------------


async def run_remove(ctx: OperationContext, service: DistributionService, reference: str) -> None:
    client = service.require_client()
    await checkpoint(ctx)
    ctx.step("check", _title(_TEMPLATE_STEPS["check"]), StepStatus.RUNNING)
    templates = await call_cli(ctx, client, client.list_all_templates)
    found = next(
        (
            template
            for template in templates
            if template_reference(template.repository, template.tag) == reference
        ),
        None,
    )
    if found is None:
        await ctx.log(f"template {reference} is not in the sbx store", level=LogLevel.ERROR)
        ctx.step("check", _title(_TEMPLATE_STEPS["check"]), StepStatus.FAILED)
        raise CodeError(
            ErrorBody(
                code="template.not_found",
                params={"reference": reference},
                technical=f"template {reference} is not in the sbx store",
            )
        )
    used = await _sandbox_names(ctx, service, found)
    if used:
        joined = ", ".join(used)
        await ctx.log(
            f"template {reference} is in use by sandboxes: {joined}", level=LogLevel.ERROR
        )
        ctx.step(
            "check",
            _title(_TEMPLATE_STEPS["check"]),
            StepStatus.FAILED,
            detail={"sandboxes": joined},
        )
        raise CodeError(
            ErrorBody(
                code="template.in_use",
                params={"reference": reference, "sandboxes": joined},
                technical=f"template {reference} is used by sandboxes: {joined}",
            )
        )
    ctx.step(
        "check",
        _title(_TEMPLATE_STEPS["check"]),
        StepStatus.SUCCEEDED,
        detail={"sandboxes": 0},
    )
    await checkpoint(ctx)
    ctx.step("remove", _title(_TEMPLATE_STEPS["remove"]), StepStatus.RUNNING)
    try:
        await call_cli(ctx, client, client.template_remove, reference)
    except SbxError:
        ctx.step("remove", _title(_TEMPLATE_STEPS["remove"]), StepStatus.FAILED)
        raise
    ctx.step("remove", _title(_TEMPLATE_STEPS["remove"]), StepStatus.SUCCEEDED)
    await checkpoint(ctx)
    ctx.step("verify", _title(_TEMPLATE_STEPS["verify"]), StepStatus.RUNNING)
    after = await call_cli(ctx, client, client.list_all_templates)
    if any(
        template_reference(template.repository, template.tag) == reference for template in after
    ):
        await ctx.log(f"template {reference} is still present after removal", level=LogLevel.ERROR)
        ctx.step("verify", _title(_TEMPLATE_STEPS["verify"]), StepStatus.FAILED)
        raise CodeError(
            ErrorBody(
                code="template.not_removed",
                params={"reference": reference},
                technical=f"template {reference} is still present after removal",
            )
        )
    ctx.step("verify", _title(_TEMPLATE_STEPS["verify"]), StepStatus.SUCCEEDED)


# --- экспорт тара ------------------------------------------------------------

StepCallback = Callable[[str, StepStatus, Params | None], None]


async def save_sandbox_to_tar(
    ctx: OperationContext,
    client: SbxApi,
    *,
    name: str,
    version: str,
    expected_reference: str,
    tar_path: Path,
    sandbox: str,
    on_step: StepCallback | None = None,
    after_save: Callable[[str], Awaitable[None]] | None = None,
) -> str:
    """Снимает тар с чистой песочницы: `create` → `stop` → `template save`.

    Общая часть экспорта (`image.export`) и публикации (`store.publish`):
    песочница создаётся из шаблона `expected_reference`, останавливается,
    шаблон сохраняется в `tar_path`, а песочница удаляется в `finally`.
    `on_step` получает идентификаторы шагов `create`, `stop`, `save` (если
    вызывающему нужны шаги); `after_save` вызывается после сохранения тара
    до уборки песочницы (экспорту нужен паспорт до удаления). При отмене
    поднимается `CancelledError` после уборки песочницы. Возвращает ссылку
    шаблона из вывода или ожидаемую.
    """
    cleanup_started = False

    def emit(step_id: str, status: StepStatus, detail: Params | None = None) -> None:
        if on_step is not None:
            on_step(step_id, status, detail)

    try:
        await checkpoint(ctx)
        emit("create", StepStatus.RUNNING)
        cleanup_started = True
        await ctx.log(f"creating clean sandbox {sandbox} from {expected_reference}")
        try:
            await call_cli(ctx, client, client.create_from_template, sandbox, expected_reference)
        except SbxError:
            emit("create", StepStatus.FAILED)
            raise
        emit("create", StepStatus.SUCCEEDED, cast(Params, {"sandbox": sandbox}))
        await checkpoint(ctx)
        emit("stop", StepStatus.RUNNING)
        try:
            await call_cli(ctx, client, client.stop_sandbox, sandbox)
        except SbxError:
            emit("stop", StepStatus.FAILED)
            raise
        emit("stop", StepStatus.SUCCEEDED)
        await checkpoint(ctx)
        emit("save", StepStatus.RUNNING)
        try:
            saved = await call_cli(
                ctx,
                client,
                client.template_save,
                sandbox,
                f"{name}:{version}",
                output=str(tar_path),
            )
        except SbxError:
            emit("save", StepStatus.FAILED)
            raise
        reference = saved or expected_reference
        emit("save", StepStatus.SUCCEEDED, cast(Params, {"tar": tar_path.name}))
        if after_save is not None:
            await after_save(reference)
        return reference
    finally:
        if cleanup_started:
            try:
                await asyncio.to_thread(client.remove_sandbox, sandbox)
            except Exception as error:
                code = error.body.code if isinstance(error, SbxError) else type(error).__name__
                await ctx.log(
                    f"could not remove export sandbox {sandbox}: {code}",
                    level=LogLevel.WARNING,
                )


async def run_export(ctx: OperationContext, service: DistributionService, name: str) -> None:
    client = service.require_client()
    await checkpoint(ctx)
    image = service.ensure_image(name)
    version = image.version
    expected_reference = image_template_reference(name, version)
    templates = await call_cli(ctx, client, client.list_all_templates)
    if not any(
        template_reference(template.repository, template.tag) == expected_reference
        for template in templates
    ):
        await ctx.log(
            f"template {expected_reference} is not in the sbx store; build image {name} first",
            level=LogLevel.ERROR,
        )
        raise CodeError(
            ErrorBody(
                code="template.not_found",
                params={"reference": expected_reference, "name": name},
                hints=["template.hint.build_first"],
                technical=f"template {expected_reference} is not in the sbx store",
            )
        )
    dist_dir = service.dist_dir()
    await asyncio.to_thread(dist_dir.mkdir, parents=True, exist_ok=True)
    tar_path = dist_dir / f"{name}-{version}.tar"
    checksum_path = checksum_path_for(tar_path)
    passport_path = passport_path_for(tar_path)
    suffix = uuid4().hex[:8]
    temp_tar = tar_path.with_name(f"{tar_path.stem}.{suffix}.tmp.tar")
    temp_checksum = checksum_path.with_name(f"{checksum_path.name}.{suffix}.tmp")
    temp_passport = passport_path.with_name(f"{passport_path.name}.{suffix}.tmp")
    temp_files = (temp_tar, temp_checksum, temp_passport)
    sandbox = export_sandbox_name(name, ctx.op_id)

    def on_step(step_id: str, status: StepStatus, detail: Params | None) -> None:
        if step_id == "save" and status is StepStatus.SUCCEEDED and detail is not None:
            detail = {**detail, "tar": tar_path.name}
        ctx.step(step_id, _title(_DIST_STEPS[step_id]), status, detail=detail)

    async def fail_replace(stage: str, target: Path, error: OSError) -> None:
        await ctx.log(
            f"cannot replace {target.name} at stage {stage}: {type(error).__name__}",
            level=LogLevel.ERROR,
        )
        ctx.step("passport", _title(_DIST_STEPS["passport"]), StepStatus.FAILED)
        raise CodeError(
            ErrorBody(
                code="tar.replace_failed",
                params={"name": tar_path.name, "stage": stage},
                technical=(
                    f"cannot replace {target.name} at stage {stage}: {type(error).__name__}"
                ),
            )
        ) from error

    async def finish_passport(reference: str) -> None:
        await checkpoint(ctx)
        ctx.step("passport", _title(_DIST_STEPS["passport"]), StepStatus.RUNNING)
        hashing_started = time.monotonic()
        digest = await asyncio.to_thread(file_sha256, temp_tar)
        hashing_seconds = round(time.monotonic() - hashing_started, 1)
        await ctx.log(f"sha256 {digest[:12]}… in {hashing_seconds} s")
        size = await asyncio.to_thread(lambda: temp_tar.stat().st_size)
        sbx_version = await read_sbx_version(ctx, client)
        passport = service.build_passport(
            image=image,
            name=name,
            version=version,
            tar_path=tar_path,
            sha256=digest,
            size=size,
            template=reference,
            sbx_version=sbx_version,
        )
        try:
            await asyncio.to_thread(write_checksum, temp_checksum, digest, tar_path.name)
        except OSError as error:
            await fail_replace("checksum", checksum_path, error)
        try:
            await asyncio.to_thread(
                write_passport, temp_passport, passport, scrubber=service.scrubber
            )
        except OSError as error:
            await fail_replace("passport", passport_path, error)
        await checkpoint(ctx)
        replacements = (
            (temp_tar, tar_path, "tar"),
            (temp_checksum, checksum_path, "checksum"),
            (temp_passport, passport_path, "passport"),
        )
        try:
            await asyncio.to_thread(replace_with_backups, replacements)
        except ReplaceFailed as failed:
            await fail_replace(failed.stage, failed.target, failed.error)
        ctx.step(
            "passport",
            _title(_DIST_STEPS["passport"]),
            StepStatus.SUCCEEDED,
            detail={"sha256": digest, "size": size},
        )

    try:
        await save_sandbox_to_tar(
            ctx,
            client,
            name=name,
            version=version,
            expected_reference=expected_reference,
            tar_path=temp_tar,
            sandbox=sandbox,
            on_step=on_step,
            after_save=finish_passport,
        )
    finally:
        for path in temp_files:
            with contextlib.suppress(OSError):
                await asyncio.to_thread(path.unlink, missing_ok=True)


async def read_sbx_version(ctx: OperationContext, client: SbxApi) -> str | None:
    """Версия клиента `sbx` для паспорта; ошибка CLI — предупреждение и `None`."""
    try:
        version = await call_cli(ctx, client, client.version)
    except SbxError as error:
        await ctx.log(f"could not read sbx version: {error.body.code}", level=LogLevel.WARNING)
        return None
    return version.client.version or None


# --- импорт тара -------------------------------------------------------------


async def inspect_tar_for_load(ctx: OperationContext, path_text: str) -> TarInspection:
    """Проверяет тар и сумму (если рядом есть). Ошибки: tar.not_found, tar.checksum_mismatch."""
    path = Path(path_text)
    if not path.is_absolute() or not path.name.endswith(".tar") or not path.is_file():
        await ctx.log(f"tar file not found: {path_text}", level=LogLevel.ERROR)
        raise CodeError(
            ErrorBody(
                code="tar.not_found",
                params={"path": path_text},
                technical=f"tar file not found: {path_text}",
            )
        )
    checksum_path = checksum_path_for(path)
    checksum_verified = False
    if checksum_path.is_file():
        actual = await asyncio.to_thread(file_sha256, path)
        expected = await asyncio.to_thread(read_checksum, checksum_path) or ""
        if expected != actual:
            await ctx.log(
                f"checksum mismatch for {path.name}: expected {expected or 'none'}, got {actual}",
                level=LogLevel.ERROR,
            )
            raise CodeError(
                ErrorBody(
                    code="tar.checksum_mismatch",
                    params={"path": path_text, "expected": expected, "actual": actual},
                    technical=f"tar checksum mismatch for {path.name}",
                )
            )
        checksum_verified = True
        await ctx.log(f"sha256 {actual[:12]}… matches {checksum_path.name}")
    passport_path = passport_path_for(path)
    passport: TarPassport | None = None
    if passport_path.is_file():
        passport = await asyncio.to_thread(read_passport, passport_path)
        if passport is None:
            await ctx.log(
                f"passport {passport_path.name} is unreadable; ignored",
                level=LogLevel.WARNING,
            )
    return TarInspection(
        path=path,
        checksum_verified=checksum_verified,
        passport=passport,
    )


def expected_reference_for(inspection: TarInspection) -> str | None:
    """Ссылка шаблона по паспорту или имени тара; не определяется — None."""
    passport = inspection.passport
    if passport is not None and passport.template:
        return passport.template
    return expected_template_from_tar_name(inspection.path.name)


async def load_template_tar(ctx: OperationContext, client: SbxApi, path_text: str) -> None:
    """Загружает тар в хранилище шаблонов командой sbx template load."""
    await call_cli(ctx, client, client.template_load, path_text)


async def verify_template_loaded(
    ctx: OperationContext, client: SbxApi, expected_reference: str
) -> None:
    """Сверяет появление шаблона после загрузки; иначе template.not_loaded."""
    templates = await call_cli(ctx, client, client.list_all_templates)
    if not any(
        template_reference(template.repository, template.tag) == expected_reference
        for template in templates
    ):
        await ctx.log(
            f"template {expected_reference} is not in the sbx store after load",
            level=LogLevel.ERROR,
        )
        raise CodeError(
            ErrorBody(
                code="template.not_loaded",
                params={"reference": expected_reference},
                technical=f"template {expected_reference} is missing after load",
            )
        )


async def run_load(
    ctx: OperationContext,
    service: DistributionService,
    path_text: str,
    *,
    replace: bool = False,
) -> None:
    client = service.require_client()
    await checkpoint(ctx)
    ctx.step("check", _title(_DIST_STEPS["check"]), StepStatus.RUNNING)
    try:
        inspection = await inspect_tar_for_load(ctx, path_text)
    except CodeError as error:
        detail: dict[str, JsonValue] | None = None
        if error.body.code == "tar.checksum_mismatch":
            detail = {
                "expected": error.body.params.get("expected", ""),
                "actual": error.body.params.get("actual", ""),
            }
        ctx.step("check", _title(_DIST_STEPS["check"]), StepStatus.FAILED, detail=detail)
        raise
    ctx.step(
        "check",
        _title(_DIST_STEPS["check"]),
        StepStatus.SUCCEEDED,
        detail={
            "checksum": inspection.checksum_verified,
            "passport": inspection.passport is not None,
        },
    )
    await checkpoint(ctx)
    ctx.step("load", _title(_DIST_STEPS["load"]), StepStatus.RUNNING)
    try:
        await load_template_tar(ctx, client, path_text)
    except SbxError:
        ctx.step("load", _title(_DIST_STEPS["load"]), StepStatus.FAILED)
        raise
    ctx.step("load", _title(_DIST_STEPS["load"]), StepStatus.SUCCEEDED)
    await checkpoint(ctx)
    ctx.step("verify", _title(_DIST_STEPS["verify"]), StepStatus.RUNNING)
    expected_reference = expected_reference_for(inspection)
    if expected_reference is None:
        await ctx.log(
            f"cannot determine template reference from tar name {inspection.path.name}; "
            "verification skipped",
            level=LogLevel.WARNING,
        )
        ctx.step(
            "verify",
            _title(_DIST_STEPS["verify"]),
            StepStatus.SKIPPED,
            detail={"reason": "name"},
        )
    else:
        try:
            await verify_template_loaded(ctx, client, expected_reference)
        except CodeError:
            ctx.step(
                "verify",
                _title(_DIST_STEPS["verify"]),
                StepStatus.FAILED,
                detail={"reference": expected_reference},
            )
            raise
        ctx.step(
            "verify",
            _title(_DIST_STEPS["verify"]),
            StepStatus.SUCCEEDED,
            detail={"template": expected_reference},
        )
    await checkpoint(ctx)
    ctx.step("image", _title(_DIST_STEPS["image"]), StepStatus.RUNNING)
    passport = inspection.passport
    if passport is None:
        await ctx.log("passport is not found in tar; image is not created")
        ctx.step(
            "image",
            _title(_DIST_STEPS["image"]),
            StepStatus.SKIPPED,
            detail={"reason": "no_passport", "hint": "template.hint.create_image"},
        )
        return
    try:
        image_id, created = await asyncio.to_thread(
            save_image_from_passport,
            service.library.current(),
            release_passport_from_tar_passport(passport),
            replace=replace,
        )
    except CodeError:
        ctx.step("image", _title(_DIST_STEPS["image"]), StepStatus.FAILED)
        raise
    ctx.step(
        "image",
        _title(_DIST_STEPS["image"]),
        StepStatus.SUCCEEDED,
        detail={"image": image_id, "created": created},
    )
    await ctx.log(f"image {image_id} {'created' if created else 'updated'} in library")


# --- копирование выпуска в папку --------------------------------------------


def _tar_not_found(path: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="tar.not_found",
            params={"path": path},
            technical=f"tar file not found: {path}",
        )
    )


def _destination_invalid(path: str, reason: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="tar.destination_invalid",
            params={"path": path, "reason": reason},
            technical=f"destination {path} is invalid: {reason}",
        )
    )


def _destination_same(dist_dir: Path, destination: Path) -> bool:
    """Совпадает ли папка назначения с каталогом раздачи или лежит внутри него."""
    try:
        dist_resolved = dist_dir.resolve()
    except OSError:
        dist_resolved = dist_dir
    try:
        destination_resolved = destination.resolve()
    except OSError:
        destination_resolved = destination
    dist_key = os.path.normcase(str(dist_resolved))
    if os.path.normcase(str(destination_resolved)) == dist_key:
        return True
    return any(os.path.normcase(str(parent)) == dist_key for parent in destination_resolved.parents)


def validate_copy_destination(destination: str, dist_dir: Path) -> Path:
    """Проверяет папку назначения копирования: абсолютность, наличие, каталог, не свой."""
    path = Path(destination)
    if not path.is_absolute():
        raise _destination_invalid(destination, "not_absolute")
    if not path.exists():
        raise _destination_invalid(destination, "not_found")
    if not path.is_dir():
        raise _destination_invalid(destination, "not_dir")
    if _destination_same(dist_dir, path):
        raise _destination_invalid(destination, "same_folder")
    return path


def check_synced_destination(destination: str, *, confirmed: bool) -> None:
    """Облачная или сетевая папка без подтверждения — tar.destination_synced."""
    kind = folders.synced_folder_kind(destination)
    if kind is not None and not confirmed:
        raise CodeError(
            ErrorBody(
                code="tar.destination_synced",
                params={"path": destination, "kind": kind},
                hints=["tar.hint.synced_folder"],
                technical=(
                    f"destination {destination} is synchronized with {kind}; confirmation required"
                ),
            )
        )


def source_checksum(tar_path: Path) -> str:
    """Сумма источника по фактическому файлу тара (боковая сумма могла устареть)."""
    return file_sha256(tar_path)


def check_copy_conflict(tar_path: Path, destination_dir: Path) -> None:
    """В назначении уже есть файл с тем же именем и другой суммой — tar.destination_exists."""
    target = destination_dir / tar_path.name
    if not target.exists():
        return
    expected = source_checksum(tar_path)
    if target.is_file():
        try:
            actual = file_sha256(target)
        except OSError:
            actual = ""
        if actual == expected:
            return
    raise CodeError(
        ErrorBody(
            code="tar.destination_exists",
            params={"path": str(target)},
            technical=f"destination already contains {tar_path.name} with a different checksum",
        )
    )


async def _copy_blocks(
    ctx: OperationContext,
    source: Path,
    temp: Path,
    *,
    done_before: int,
    total: int,
    started: float,
) -> int:
    """Копирует файл блоками по 1 МиБ; отмена проверяется между блоками."""
    done = done_before
    with source.open("rb") as reader, temp.open("wb") as writer:
        while True:
            if ctx.cancel.is_set():
                raise SbxError("sbx.cancelled")
            block = await asyncio.to_thread(reader.read, COPY_BLOCK_BYTES)
            if not block:
                break
            await asyncio.to_thread(writer.write, block)
            done += len(block)
            elapsed = time.monotonic() - started
            rate = done / elapsed if elapsed > 0 else 0.0
            ctx.progress(done, total, unit="bytes", rate=rate)
            if ctx.cancel.is_set():
                raise SbxError("sbx.cancelled")
        await asyncio.to_thread(writer.flush)
        await asyncio.to_thread(os.fsync, writer.fileno())
    return done


async def _remove_copied(ctx: OperationContext, targets: Sequence[Path]) -> None:
    for target in targets:
        try:
            await asyncio.to_thread(target.unlink, missing_ok=True)
        except OSError as error:
            await ctx.log(
                f"could not remove {target.name}: {type(error).__name__}",
                level=LogLevel.WARNING,
            )


def check_copy(
    service: DistributionService,
    name: str,
    destination: str,
    confirmed: bool,
) -> tuple[Path, Path]:
    """Синхронные проверки шага `check` копирования; возвращает тар и папку назначения.

    Хеширование файла назначения при конфликте имён тяжёлое — вызывается в потоке
    (`asyncio.to_thread`), чтобы не блокировать цикл событий.
    """
    tar_path = service.require_tar(name)
    destination_dir = validate_copy_destination(destination, service.dist_dir())
    check_copy_conflict(tar_path, destination_dir)
    check_synced_destination(destination, confirmed=confirmed)
    return tar_path, destination_dir


async def run_copy(
    ctx: OperationContext,
    service: DistributionService,
    name: str,
    destination: str,
    confirmed: bool,
) -> None:
    """Копирует тар, файл суммы и паспорт в папку назначения и сверяет сумму копии."""
    await checkpoint(ctx)
    ctx.step("check", _title(_DIST_STEPS["check"]), StepStatus.RUNNING)
    try:
        tar_path, destination_dir = await asyncio.to_thread(
            check_copy, service, name, destination, confirmed
        )
    except CodeError:
        ctx.step("check", _title(_DIST_STEPS["check"]), StepStatus.FAILED)
        raise
    sources: list[Path] = [tar_path]
    checksum_source = checksum_path_for(tar_path)
    if checksum_source.is_file():
        sources.append(checksum_source)
    passport_source = passport_path_for(tar_path)
    if passport_source.is_file():
        sources.append(passport_source)
    expected = await asyncio.to_thread(file_sha256, tar_path)
    targets = [destination_dir / source.name for source in sources]
    total_bytes = sum(source.stat().st_size for source in sources)
    ctx.step(
        "check",
        _title(_DIST_STEPS["check"]),
        StepStatus.SUCCEEDED,
        detail={"files": len(sources), "bytes": total_bytes},
    )
    await checkpoint(ctx)
    ctx.step("copy", _title(_DIST_STEPS["copy"]), StepStatus.RUNNING)
    started = time.monotonic()
    temps: list[Path] = []
    copied: list[Path] = []
    try:
        ctx.progress(0, total_bytes, unit="bytes", rate=0.0)
        done = 0
        for source, target in zip(sources, targets, strict=True):
            temp = target.with_name(f"{target.name}.{uuid4().hex[:8]}.tmp")
            temps.append(temp)
            done = await _copy_blocks(
                ctx,
                source,
                temp,
                done_before=done,
                total=total_bytes,
                started=started,
            )
            await asyncio.to_thread(os.replace, temp, target)
            copied.append(target)
            await ctx.log(f"copied {target.name} ({source.stat().st_size} bytes)")
        elapsed = time.monotonic() - started
        rate = total_bytes / elapsed if elapsed > 0 else 0.0
        ctx.progress(total_bytes, total_bytes, unit="bytes", rate=rate)
    finally:
        for temp in temps:
            with contextlib.suppress(OSError):
                await asyncio.to_thread(temp.unlink, missing_ok=True)
    ctx.step(
        "copy",
        _title(_DIST_STEPS["copy"]),
        StepStatus.SUCCEEDED,
        detail={"files": len(sources), "bytes": total_bytes},
    )
    await checkpoint(ctx)
    ctx.step("verify", _title(_DIST_STEPS["verify"]), StepStatus.RUNNING)
    destination_tar = targets[0]
    actual = await asyncio.to_thread(file_sha256, destination_tar)
    if actual != expected:
        await ctx.log(
            f"checksum mismatch for {destination_tar.name}: expected {expected}, got {actual}",
            level=LogLevel.ERROR,
        )
        await _remove_copied(ctx, copied)
        ctx.step(
            "verify",
            _title(_DIST_STEPS["verify"]),
            StepStatus.FAILED,
            detail={"expected": expected, "actual": actual},
        )
        raise CodeError(
            ErrorBody(
                code="tar.checksum_mismatch",
                params={"path": str(destination_tar), "expected": expected, "actual": actual},
                technical=f"tar checksum mismatch for {destination_tar.name}",
            )
        )
    total_seconds = time.monotonic() - started
    await ctx.log(
        f"copied {len(sources)} file(s), {total_bytes} bytes in {total_seconds:.2f} s;"
        f" sha256 {actual[:12]}… verified"
    )
    ctx.step(
        "verify",
        _title(_DIST_STEPS["verify"]),
        StepStatus.SUCCEEDED,
        detail={"sha256": actual},
    )


# --- публикация релиза GitHub -----------------------------------------------


async def run_publish(
    ctx: OperationContext,
    service: DistributionService,
    names: Sequence[str],
    repository: str,
    tag: str,
    title: str,
    notes: str,
    replace: bool,
    confirmed_tag: str | None,
) -> None:
    """Проверяет `gh`, берёт токен в памяти, публикует черновик и сверяет релиз."""
    del confirmed_tag  # подтверждение перезаписи проверено при подаче операции
    assets = [service.require_tar(name) for name in names]
    await checkpoint(ctx)
    ctx.step("gh", _title(_DIST_STEPS["gh"]), StepStatus.RUNNING)
    if github.find_gh() is None:
        await ctx.log("gh is not installed or not in PATH", level=LogLevel.ERROR)
        ctx.step("gh", _title(_DIST_STEPS["gh"]), StepStatus.FAILED)
        raise CodeError(
            ErrorBody(
                code="release.gh_missing",
                hints=["release.hint.install_gh"],
                technical="gh executable not found in PATH",
            )
        )
    logged_in, output = await asyncio.to_thread(github.gh_logged_in, service.runner)
    if not logged_in:
        await ctx.log("gh is not logged in", level=LogLevel.ERROR)
        ctx.step("gh", _title(_DIST_STEPS["gh"]), StepStatus.FAILED)
        raise CodeError(
            ErrorBody(
                code="release.gh_not_logged_in",
                hints=["release.hint.login"],
                technical=output or "gh auth status reported no login",
            )
        )
    ctx.step("gh", _title(_DIST_STEPS["gh"]), StepStatus.SUCCEEDED)
    await checkpoint(ctx)
    ctx.step("token", _title(_DIST_STEPS["token"]), StepStatus.RUNNING)
    token = ""
    try:
        try:
            token = await asyncio.to_thread(github.gh_token, service.runner)
        except CodeError:
            ctx.step("token", _title(_DIST_STEPS["token"]), StepStatus.FAILED)
            raise
        ctx.secret(token)
        ctx.step("token", _title(_DIST_STEPS["token"]), StepStatus.SUCCEEDED)

        def on_stage(stage: str, phase: github.StagePhase) -> None:
            status = StepStatus.RUNNING if phase == "start" else StepStatus.SUCCEEDED
            ctx.step(stage, _title(_DIST_STEPS[stage]), status)

        html_url = await github.publish_release(
            ctx,
            token=token,
            repository=repository,
            tag=tag,
            title=title,
            notes=notes,
            assets=assets,
            replace=replace,
            on_stage=on_stage,
        )
        await checkpoint(ctx)
        ctx.step("verify", _title(_DIST_STEPS["verify"]), StepStatus.RUNNING)
        try:
            await github.verify_release(
                ctx,
                token=token,
                repository=repository,
                tag=tag,
                assets=assets,
            )
        except CodeError:
            ctx.step("verify", _title(_DIST_STEPS["verify"]), StepStatus.FAILED)
            raise
        await ctx.log(f"published release {repository}@{tag}: {html_url}")
        ctx.step(
            "verify",
            _title(_DIST_STEPS["verify"]),
            StepStatus.SUCCEEDED,
            detail={"htmlUrl": html_url, "assets": len(assets)},
        )
    finally:
        # Ссылка на секрет не держится до конца обработчика; из фильтра движок
        # уберёт значение при финализации операции.
        token = ""


__all__ = [
    "COPY_BLOCK_BYTES",
    "EXPORT_SANDBOX_PREFIX",
    "SANDBOX_NAME_MAX",
    "TarInspection",
    "check_copy",
    "check_copy_conflict",
    "check_synced_destination",
    "expected_reference_for",
    "expected_template_from_tar_name",
    "export_sandbox_name",
    "image_template_reference",
    "inspect_tar_for_load",
    "is_service_template",
    "load_template_tar",
    "qualify_repository",
    "read_sbx_version",
    "run_copy",
    "run_export",
    "run_load",
    "run_publish",
    "run_remove",
    "sandbox_uses_template",
    "save_sandbox_to_tar",
    "source_checksum",
    "template_reference",
    "template_uses_image",
    "validate_copy_destination",
    "verify_template_loaded",
]
