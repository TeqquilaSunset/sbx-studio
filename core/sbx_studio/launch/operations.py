"""Обработчик операции ``profile.launch``: поэтапный запуск песочницы профиля.

Шаги идут в порядке сценария F-01: ``check`` -> ``template`` (импорт тара,
если шаблона нет) -> ``sandbox`` (создание, запуск существующей) -> ``link``
-> ``rules`` -> ``password`` -> ``server`` -> ``wait`` -> ``guard`` -> ``open``
-> ``done``. После каждого шага - точка отмены. Пароль и порт сервера агента
задаются, пока сервер не работает (песочница создана или поднята из остановки);
сервер поднимается вызовом оболочки входа при каждом запуске - хук образа
поднимает его, только если он не работает, а после остановки песочницы сервера
нет (проверено настоящей пробой 16.12.2026). Ожидание сервера опрашивает
``127.0.0.1`` без системного прокси, пишет строку состояния каждые 2 секунды и
обновляет прогресс четвертьсекундными тактами. Значение пароля сервера
регистрируется в фильтре сокрытия до вызова CLI и передаётся только
стандартным вводом адаптера.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import re
import time
from collections.abc import Iterable, Mapping, Sequence
from pathlib import Path
from typing import TYPE_CHECKING, cast

from pydantic import JsonValue

from sbx_studio.distribution.operations import (
    image_template_reference,
    inspect_tar_for_load,
    load_template_tar,
    template_reference,
    verify_template_loaded,
)
from sbx_studio.launch import plan
from sbx_studio.library.models import IMAGE_NAME_PATTERN, Image, Provider
from sbx_studio.library.service import Library
from sbx_studio.network.hosts import effective_hosts
from sbx_studio.network.rules import denied_resources, granted_resources
from sbx_studio.ops.engine import OperationContext
from sbx_studio.ops.models import LogLevel, StepStatus
from sbx_studio.pipeline.runtime import call_cli, checkpoint
from sbx_studio.platform.processes import OutputCallback, command_scope
from sbx_studio.platform.terminal import TerminalError
from sbx_studio.registry.resolution import (
    RegistryReleaseResolution,
    RegistryReleaseState,
)
from sbx_studio.render.ports import GroupSource, ProviderSource
from sbx_studio.render.render import opencode_config
from sbx_studio.sandboxes import ports as sandbox_ports
from sbx_studio.sandboxes.operations import remove_sandbox_force
from sbx_studio.sandboxes.ports import (
    PORT_CHECK_TIMEOUT_S,
    PortCheck,
    first_busy_port,
    port_busy_error,
)
from sbx_studio.sandboxes.terminal import TerminalSession
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.sandboxes import sandbox_name_problem
from sbx_studio.sbx.models import PolicyRules, TemplateImage
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized

if TYPE_CHECKING:
    from sbx_studio.launch.service import LaunchService
    from sbx_studio.profiles.models import Profile

#: Ожидание ответа сервера агента: всего и такт опроса (FR-PRF-05).
WAIT_TIMEOUT_S = 60.0
WAIT_STEP_S = 0.25
WAIT_LOG_EVERY_S = 2.0
#: Прогресс ожидания в четвертьсекундных тактах: 60 с / 0,25 с.
WAIT_TOTAL_TICKS = 240
#: Таймаут одного запроса проверки защиты.
GUARD_TIMEOUT_S = 3.0

_STEP_TITLES: dict[str, str] = {
    "check": "step.launch.check",
    "template": "step.launch.template",
    "sandbox": "step.launch.sandbox",
    "link": "step.launch.link",
    "rules": "step.launch.rules",
    "password": "step.launch.password",
    "server": "step.launch.server",
    "wait": "step.launch.wait",
    "guard": "step.launch.guard",
    "open": "step.launch.open",
    "done": "step.launch.done",
}


#: Шаги переключения профиля на новую версию выпуска (T-3.14.10, FR-REG-17).
_SWITCH_STEP_TITLES: dict[str, str] = {
    "profile": "step.switch.profile",
    "sandbox": "step.switch.sandbox",
}


def _title(step_id: str) -> Localized:
    return Localized(code=_STEP_TITLES[step_id])


def _switch_title(step_id: str) -> Localized:
    return Localized(code=_SWITCH_STEP_TITLES[step_id])


def _image_not_found(name: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="render.image_not_found",
            params={"name": name},
            technical=f"image {name} not found",
        )
    )


def _require_image(bound: Library, name: str) -> Image:
    """Описание образа библиотеки профиля; неизвестный — render.image_not_found."""
    if re.fullmatch(IMAGE_NAME_PATTERN, name) is None:
        raise _image_not_found(name)
    try:
        document = bound.read_document("image", name)
    except (CodeError, FileNotFoundError, OSError) as error:
        raise _image_not_found(name) from error
    return cast(Image, document.model)


def _profile_library(service: LaunchService, profile: Profile) -> Library:
    """Библиотека профиля; ссылка на снятую библиотеку ведёт к текущей."""
    if not profile.library:
        return service.library.current()
    try:
        return service.library.get(profile.library)
    except CodeError as error:
        if error.body.code != "library.not_found":
            raise
        return service.library.current()


def image_tar_path(root: Path, image_name: str, version: str) -> Path:
    """Тар образа в каталоге раздачи библиотеки: ``.studio/dist/<образ>-<версия>.tar``."""
    return root / ".studio" / "dist" / f"{image_name}-{version}.tar"


def template_for_image_present(
    templates: Iterable[TemplateImage], image_name: str, version: str
) -> bool:
    """Есть ли в хранилище шаблон образа ``<образ>:<версия>`` (по репозиторию и тегу)."""
    reference = image_template_reference(image_name, version)
    return any(
        template_reference(template.repository, template.tag) == reference for template in templates
    )


def _provider_model(bound: Library, name: str) -> Provider:
    """Описание провайдера библиотеки; нет файла - кодированная ошибка provider.not_found."""
    try:
        document = bound.read_document("provider", name)
    except CodeError as error:
        if error.body.code == "file.not_found":
            raise CodeError(
                ErrorBody(
                    code="provider.not_found",
                    params={"value": name},
                    technical=f"provider {name} not found in library",
                )
            ) from error
        raise
    return cast(Provider, document.model)


def _required_hosts(bound: Library, image: Image, provider_name: str | None) -> list[str]:
    """Эффективный список хостов образа с группами и провайдером профиля."""
    group_ids = list(image.network.groups)
    provider: ProviderSource | None = None
    chosen_provider = provider_name or image.provider
    if chosen_provider:
        provider_model = _provider_model(bound, chosen_provider)
        provider = ProviderSource(chosen_provider, provider_model)
        for group_id in provider_model.network.groups:
            if group_id not in group_ids:
                group_ids.append(group_id)
    groups = [
        GroupSource(group_id, bound.read_document("group", group_id).model)
        for group_id in group_ids
    ]
    return [entry.host for entry in effective_hosts(image, groups, provider=provider)]


def _rules_plan(
    rules: PolicyRules, sandbox: str, hosts: Sequence[str]
) -> tuple[list[str], set[str]]:
    """Хосты для команды выдачи и хосты под локальным запретом песочницы.

    Уже разрешённые (локальным или глобальным ``allow``) повторно не выдаются;
    запрещённые локальным ``deny`` команда не получает - CLI отклоняет
    противоположное решение, а решение пользователя запуск не отменяет.
    """
    granted = granted_resources(rules, sandbox, hosts)
    denied = denied_resources(rules, sandbox, hosts)
    missing = [host for host in hosts if host not in granted and host not in denied]
    return missing, denied


async def _policy_allow(
    ctx: OperationContext, client: SbxApi, resources: list[str], sandbox: str
) -> str:
    """Одна команда выдачи разрешающих правил песочнице с живым выводом."""

    def invoke(*, on_output: OutputCallback | None = None) -> str:
        del on_output
        return client.policy_allow(resources, sandbox=sandbox)

    return await call_cli(ctx, client, invoke)


def _key_missing_recreate(sandbox: str, provider: str | None, env: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="provider.key_missing",
            params={"provider": provider or "", "env": env},
            hints=["provider.hint.recreate_sandbox"],
            technical=(
                f"sandbox {sandbox} has no variable {env}; "
                "recreate the sandbox after saving the secret"
            ),
        )
    )


def _port_unsupported(image: Image, port: int) -> CodeError:
    return CodeError(
        ErrorBody(
            code="launch.server_port_unsupported",
            params={"kind": image.agent.kind, "port": port},
            technical=f"server port {port} cannot be set for agent kind {image.agent.kind}",
        )
    )


async def _resolve_registry_release(
    ctx: OperationContext,
    service: LaunchService,
    bound: Library,
    image_name: str,
    version: str,
) -> RegistryReleaseResolution | None:
    """Поиск выпуска в подключённых OCI-хранилищах (FR-REG-08, R-4).

    ``None`` — порта нет (демо, тесты без зависимости) или выпуска нет в
    подключённых хранилищах: вызывающий оставляет прежнее ``launch.template_missing``.
    """
    resolver = service.registry_releases
    if resolver is None:
        return None
    reference = image_template_reference(image_name, version)
    await ctx.log(f"local template {reference} and tar are missing; checking connected OCI stores")
    resolution = await resolver.resolve(bound, image_name, version, register_secret=ctx.secret)
    if resolution is None:
        await ctx.log(f"no registry release {image_name}:{version} found in connected OCI stores")
        return None
    if resolution.state is RegistryReleaseState.MISMATCH:
        await ctx.log(
            f"registry release {image_name}:{version} in store {resolution.store} changed: "
            f"expected digest {resolution.expected_digest or 'unknown'}, "
            f"got {resolution.actual_digest or 'missing'}",
            level=LogLevel.ERROR,
        )
        return resolution
    if resolution.state is RegistryReleaseState.CACHE:
        await ctx.log(
            f"registry store {resolution.store} is unavailable ({resolution.reason or 'unknown'}); "
            f"template {resolution.reference} may be taken from cache",
            level=LogLevel.WARNING,
        )
    else:
        await ctx.log(
            f"registry release {image_name}:{version} found in store {resolution.store}: "
            f"{resolution.reference} (digest {resolution.digest})"
        )
    return resolution


def _release_changed_error(
    image_name: str, version: str, resolution: RegistryReleaseResolution
) -> CodeError:
    expected = resolution.expected_digest or ""
    actual = resolution.actual_digest or "—"
    return CodeError(
        ErrorBody(
            code="launch.release_changed",
            params={
                "image": image_name,
                "version": version,
                "store": resolution.store,
                "expected": expected,
                "actual": actual,
            },
            hints=["launch.hint.release_changed"],
            technical=(
                f"registry release {image_name}:{version} in store {resolution.store} has changed: "
                f"expected digest {expected or 'unknown'}, "
                f"actual {resolution.actual_digest or 'missing'}"
            ),
        )
    )


def _registry_unavailable_error(
    image_name: str,
    version: str,
    resolution: RegistryReleaseResolution,
    error: SbxError,
) -> CodeError:
    hints = ["launch.hint.check_registry"]
    for hint in error.body.hints:
        if hint not in hints:
            hints.append(hint)
    technical = f"sbx create from registry template failed: {error.body.code}"
    if error.body.technical:
        technical = f"{technical}: {error.body.technical}"
    return CodeError(
        ErrorBody(
            code="launch.registry_unavailable",
            params={
                "image": image_name,
                "version": version,
                "store": resolution.store,
            },
            hints=hints,
            details=list(error.body.details),
            technical=technical,
            output=error.body.output,
        )
    )


async def _ensure_server_port(
    ctx: OperationContext,
    client: SbxApi,
    profile: Profile,
    image: Image,
    sandbox: str,
    *,
    server_down: bool,
) -> None:
    """Публикация порта сервера на хосте и, если нужно, настройка порта в песочнице.

    Порт из профиля, отличный от порта образа, задаётся серверу командой
    ``opencode service set port`` - только пока сервер не работает: у работающей
    песочницы сервер слушает прежний порт, и запуск падает с пояснением, пока
    песочницу не остановят (смена порта у работающего сервера не проверялась).
    """
    server_port = plan.server_sandbox_port(profile, image)
    host_port = plan.server_host_port(profile, image)
    published = await call_cli(ctx, client, client.list_ports, sandbox)
    if not any(
        item.sandbox_port == server_port and item.host_port == host_port for item in published
    ):
        await ctx.log(f"publishing sandbox port {server_port} on {plan.LOCAL_HOST}:{host_port}")
        await call_cli(
            ctx,
            client,
            client.publish_port,
            sandbox,
            f"{plan.LOCAL_HOST}:{host_port}:{server_port}",
        )
    if server_port == image.server.port:
        return
    if image.agent.kind != "opencode":
        raise _port_unsupported(image, server_port)
    current = (await call_cli(ctx, client, client.agent_server_port, sandbox)).strip()
    if current == str(server_port):
        return
    if not server_down:
        raise CodeError(
            ErrorBody(
                code="launch.server_port_mismatch",
                params={"port": server_port, "current": current},
                hints=["launch.hint.restart_sandbox"],
                technical=(
                    f"running sandbox keeps server port {current}, profile expects {server_port}"
                ),
            )
        )
    await ctx.log(f"setting agent server port to {server_port}")
    await call_cli(ctx, client, client.set_agent_server_port, sandbox, server_port)


async def _probe_port(
    ctx: OperationContext,
    service: LaunchService,
    host_port: int,
    *,
    timeout: float,
    path: str = "/",
    headers: Mapping[str, str] | None = None,
) -> PortCheck:
    """Запрос к ``127.0.0.1`` без системного прокси, прерываемый отменой операции."""
    probe: asyncio.Task[PortCheck] = asyncio.create_task(
        sandbox_ports.check_port(
            host_port,
            timeout=timeout,
            transport=service.transport,
            path=path,
            headers=headers,
        )
    )
    cancelled: asyncio.Task[bool] = asyncio.create_task(ctx.cancel.wait())
    try:
        done, _pending = await asyncio.wait({probe, cancelled}, return_when=asyncio.FIRST_COMPLETED)
        if cancelled in done:
            probe.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await probe
            raise asyncio.CancelledError
        return probe.result()
    finally:
        cancelled.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await cancelled


async def _remove_left_sandbox(ctx: OperationContext, client: SbxApi, name: str) -> None:
    """Убирает песочницу, созданную прерванной операцией запуска (T-3.13.29).

    Команда удаления идёт в новой области команд: отмена операции уже взведена,
    и её ``cancel_active`` не должен гасить удаление (10.6.6).
    """
    await ctx.log(f"removing sandbox {name} left by the interrupted launch")
    try:
        with command_scope():
            await asyncio.to_thread(client.remove_sandbox, name)
    except Exception as error:
        await ctx.log(
            f"sandbox {name} was not removed: {type(error).__name__}: {error}",
            level=LogLevel.ERROR,
        )


async def _wait_for_server(ctx: OperationContext, service: LaunchService, host_port: int) -> float:
    """Опрос ``http://127.0.0.1:<host_port>/`` без системного прокси до 60 с."""
    address = f"http://{plan.LOCAL_HOST}:{host_port}"
    started = time.monotonic()
    deadline = started + WAIT_TIMEOUT_S
    next_log_at = WAIT_LOG_EVERY_S
    while True:
        await checkpoint(ctx)
        now = time.monotonic()
        if now >= deadline:
            await ctx.log(
                f"server at {address} did not respond within {WAIT_TIMEOUT_S:.0f} s",
                level=LogLevel.ERROR,
            )
            raise CodeError(
                ErrorBody(
                    code="launch.server_not_ready",
                    params={"address": address},
                    hints=["launch.hint.service_status"],
                    technical=f"server at {address} is not ready after {WAIT_TIMEOUT_S:.0f} s",
                )
            )
        remaining = max(0.05, deadline - now)
        result = await _probe_port(
            ctx,
            service,
            host_port,
            timeout=min(PORT_CHECK_TIMEOUT_S, remaining),
        )
        elapsed = time.monotonic() - started
        ticks = int(elapsed / WAIT_STEP_S) + 1 if WAIT_STEP_S > 0 else WAIT_TOTAL_TICKS
        ctx.progress(
            done=min(WAIT_TOTAL_TICKS, max(1, ticks)),
            total=WAIT_TOTAL_TICKS,
            unit="tick",
        )
        if result.reachable:
            await ctx.log(f"server responded in {elapsed:.2f} s")
            return elapsed
        if elapsed >= next_log_at:
            await ctx.log(f"waiting for server: {int(elapsed)} s")
            next_log_at += WAIT_LOG_EVERY_S
        if time.monotonic() >= deadline:
            continue
        # Такт ожидания прерывается сразу при отмене операции.
        try:
            await asyncio.wait_for(ctx.cancel.wait(), timeout=WAIT_STEP_S)
        except TimeoutError:
            pass
        else:
            raise asyncio.CancelledError


async def run_launch(ctx: OperationContext, service: LaunchService, profile_id: str) -> None:
    """Выполняет операцию ``profile.launch`` по шагам сценария F-01."""
    await checkpoint(ctx)
    profile = service.profiles.require_profile(profile_id)
    client = service.require_client()
    image_name = profile.image
    name = profile.sandbox.name or image_name or profile.id
    env = plan.launch_env(profile)
    for value in env.values():
        ctx.secret(value)

    # --- check ------------------------------------------------------------
    ctx.step("check", _title("check"), StepStatus.RUNNING)
    problem = sandbox_name_problem(name)
    if problem is not None:
        await ctx.log(f"sandbox name {name!r} is invalid: {problem}", level=LogLevel.ERROR)
        ctx.step("check", _title("check"), StepStatus.FAILED, detail={"reason": problem})
        raise CodeError(
            ErrorBody(
                code="sandbox.name_invalid",
                params={"name": name, "reason": problem},
                technical=f"sandbox name {name!r} is invalid: {problem}",
            )
        )
    for folder in plan.workspace_folders(profile):
        if not await asyncio.to_thread(Path(folder).is_dir):
            await ctx.log(f"workspace folder not found: {folder}", level=LogLevel.ERROR)
            ctx.step("check", _title("check"), StepStatus.FAILED, detail={"path": folder})
            raise CodeError(
                ErrorBody(
                    code="launch.folder_not_found",
                    params={"path": folder},
                    technical=f"workspace folder not found or not a directory: {folder}",
                )
            )
    try:
        bound = _profile_library(service, profile)
        image = _require_image(bound, image_name)
    except CodeError as error:
        await ctx.log(
            f"profile image {image_name} is unavailable: {error.body.code}",
            level=LogLevel.ERROR,
        )
        ctx.step("check", _title("check"), StepStatus.FAILED, detail={"image": image_name})
        if error.body.code in ("library.not_found", "library.no_current"):
            raise _image_not_found(image_name) from error
        raise
    version = profile.image_version or image.version
    if (
        profile.server.port is not None
        and profile.server.port != image.server.port
        and image.agent.kind != "opencode"
    ):
        unsupported = _port_unsupported(image, profile.server.port)
        await ctx.log(
            f"server port {profile.server.port} is not supported: {unsupported.body.code}",
            level=LogLevel.ERROR,
        )
        ctx.step("check", _title("check"), StepStatus.FAILED, detail={"image": image_name})
        raise unsupported
    reference = image_template_reference(image_name, version)
    try:
        templates = await call_cli(ctx, client, client.list_all_templates)
    except SbxError:
        ctx.step("check", _title("check"), StepStatus.FAILED)
        raise
    template_present = template_for_image_present(templates, image_name, version)
    tar_path = image_tar_path(bound.root, image_name, version)
    tar_present = await asyncio.to_thread(tar_path.is_file)
    check_detail: dict[str, JsonValue] = {"template": template_present, "tar": tar_present}
    registry_release: RegistryReleaseResolution | None = None
    if not template_present and not tar_present:
        registry_release = await _resolve_registry_release(ctx, service, bound, image_name, version)
        if registry_release is not None and registry_release.state is RegistryReleaseState.MISMATCH:
            ctx.step("check", _title("check"), StepStatus.FAILED, detail=check_detail)
            raise _release_changed_error(image_name, version, registry_release)
        if registry_release is None:
            await ctx.log(
                f"template {reference} is missing and tar {tar_path.name} was not found",
                level=LogLevel.ERROR,
            )
            ctx.step("check", _title("check"), StepStatus.FAILED, detail=check_detail)
            hints = ["launch.hint.build"] if profile.launch.build_if_missing else []
            raise CodeError(
                ErrorBody(
                    code="launch.template_missing",
                    params={"image": image_name, "version": version, "reference": reference},
                    hints=hints,
                    technical=f"template {reference} is missing and no tar was found",
                )
            )
    try:
        summaries = await call_cli(ctx, client, client.list_sandboxes)
    except SbxError:
        ctx.step("check", _title("check"), StepStatus.FAILED, detail=check_detail)
        raise
    existing = next((item for item in summaries if item.name == name), None)
    # Провайдер профиля (или образа) с ключом: переменная с заглушкой попадает
    # в песочницу только при создании, поэтому ключ должен быть в списке sbx до
    # создания, а в существующей песочнице переменная должна быть уже внутри.
    chosen_provider = profile.provider or image.provider
    provider_env: str | None = None
    if chosen_provider:
        provider_model = await asyncio.to_thread(_provider_model, bound, chosen_provider)
        provider_secret = provider_model.auth.secret
        provider_env = provider_secret.env if provider_secret is not None else None
        if provider_env:
            try:
                secrets = await call_cli(ctx, client, client.list_secrets)
            except SbxError:
                ctx.step("check", _title("check"), StepStatus.FAILED, detail=check_detail)
                raise
            if not any(item.env == provider_env for item in secrets.custom_secrets):
                await ctx.log(
                    f"provider {chosen_provider} requires key {provider_env}, "
                    "but sbx secrets have no such custom secret",
                    level=LogLevel.ERROR,
                )
                ctx.step(
                    "check",
                    _title("check"),
                    StepStatus.FAILED,
                    detail={"provider": chosen_provider, "env": provider_env},
                )
                raise CodeError(
                    ErrorBody(
                        code="provider.key_missing",
                        params={"provider": chosen_provider, "env": provider_env},
                        hints=["provider.hint.add_key"],
                        technical=(
                            f"provider {chosen_provider} requires key {provider_env}; "
                            "no custom secret with such env was found"
                        ),
                    )
                )
            # Остановленную песочницу здесь не трогаем: sbx exec над ней её
            # будит (M-3) - её переменная проверяется на шаге server, после запуска.
            if existing is not None and existing.status == "running":
                try:
                    has_env = await call_cli(
                        ctx, client, client.sandbox_has_env, name, provider_env
                    )
                except SbxError:
                    ctx.step("check", _title("check"), StepStatus.FAILED, detail=check_detail)
                    raise
                if not has_env:
                    await ctx.log(
                        f"sandbox {name} has no variable {provider_env}; the key appears "
                        "only in a sandbox created after the secret was set",
                        level=LogLevel.ERROR,
                    )
                    ctx.step(
                        "check",
                        _title("check"),
                        StepStatus.FAILED,
                        detail={"recreate": True},
                    )
                    raise _key_missing_recreate(name, chosen_provider, provider_env)
    # Работающая своя песочница уже держит свои порты; иначе занятый порт хоста
    # закончился бы ошибкой публикации без указания, кто его держит.
    if existing is None or existing.status != "running":
        busy = await first_busy_port(client, plan.publish_specs(profile, image), exclude=name)
        if busy is not None:
            port, owner = busy
            await ctx.log(
                f"host port {port} is already in use" + (f" by sandbox {owner}" if owner else ""),
                level=LogLevel.ERROR,
            )
            ctx.step("check", _title("check"), StepStatus.FAILED, detail={"port": port})
            raise port_busy_error("launch.port_busy", "launch.hint.port_busy", port, owner)
    ctx.step("check", _title("check"), StepStatus.SUCCEEDED, detail=check_detail)
    await checkpoint(ctx)

    # --- template ---------------------------------------------------------
    if registry_release is not None:
        store_title = registry_release.store_title or registry_release.store
        registry_step_title = Localized(
            code="step.launch.template_registry",
            params={"reference": f"{image_name}:{version}", "store": store_title},
        )
        ctx.step("template", registry_step_title, StepStatus.RUNNING)
        await ctx.log(
            f"pulling template {image_name}:{version} from store {registry_release.store}: "
            f"{registry_release.reference}"
        )
        if registry_release.cache:
            await ctx.log(
                f"registry store {registry_release.store} is unavailable "
                f"({registry_release.reason or 'unknown'}); using cached template if present",
                level=LogLevel.WARNING,
            )
        template_detail: dict[str, JsonValue] = {
            "templateSource": "registry",
            "store": registry_release.store,
            "storeTitle": registry_release.store_title,
            "reference": registry_release.reference,
            "digest": registry_release.digest,
            "cache": registry_release.cache,
            "registryAvailable": registry_release.registry_available,
        }
        if registry_release.reason is not None:
            template_detail["reason"] = registry_release.reason
        ctx.step(
            "template",
            registry_step_title,
            StepStatus.SUCCEEDED,
            detail=template_detail,
        )
    elif not template_present and tar_present:
        ctx.step("template", _title("template"), StepStatus.RUNNING)
        try:
            await inspect_tar_for_load(ctx, str(tar_path))
            await load_template_tar(ctx, client, str(tar_path))
            await verify_template_loaded(ctx, client, reference)
        except CodeError as error:
            detail: dict[str, JsonValue] = {}
            if error.body.code == "tar.checksum_mismatch":
                detail = {
                    "expected": error.body.params.get("expected", ""),
                    "actual": error.body.params.get("actual", ""),
                }
            elif error.body.code == "template.not_loaded":
                detail = {"reference": reference}
            ctx.step("template", _title("template"), StepStatus.FAILED, detail=detail or None)
            raise
        except SbxError:
            ctx.step("template", _title("template"), StepStatus.FAILED)
            raise
        ctx.step("template", _title("template"), StepStatus.SUCCEEDED)
    else:
        ctx.step("template", _title("template"), StepStatus.SKIPPED)
    await checkpoint(ctx)

    # --- sandbox ----------------------------------------------------------
    defaults = service.settings.data.default_resources if service.settings is not None else None
    cpus, memory = plan.effective_resources(profile, image, defaults)
    created = False
    if existing is not None and existing.status == "running":
        ctx.set_cancellable(False)
        await ctx.log(f"sandbox {name} is already running")
        ctx.step(
            "sandbox",
            _title("sandbox"),
            StepStatus.SKIPPED,
            detail={"existing": True, "state": "running"},
        )
    else:
        ctx.step("sandbox", _title("sandbox"), StepStatus.RUNNING)
        try:
            try:
                if existing is not None:
                    await ctx.log(f"starting sandbox {name}")
                    await call_cli(ctx, client, client.start_sandbox, name)
                else:
                    created = True
                    if registry_release is not None:
                        await ctx.log(
                            f"creating sandbox {name} from registry template "
                            f"{registry_release.reference} (pull always)"
                        )
                    else:
                        await ctx.log(f"creating sandbox {name} from template {reference}")
                    try:
                        if registry_release is not None:
                            await call_cli(
                                ctx,
                                client,
                                client.create_sandbox,
                                name,
                                template=registry_release.reference,
                                template_pull="always",
                                agent="shell",
                                workspaces=plan.workspace_specs(profile),
                                env=env,
                                cpus=cpus,
                                memory=memory,
                                publish=plan.publish_specs(profile, image),
                                skills=profile.sandbox.skills,
                            )
                        else:
                            await call_cli(
                                ctx,
                                client,
                                client.create_sandbox,
                                name,
                                template=reference,
                                agent="shell",
                                workspaces=plan.workspace_specs(profile),
                                env=env,
                                cpus=cpus,
                                memory=memory,
                                publish=plan.publish_specs(profile, image),
                                skills=profile.sandbox.skills,
                            )
                    except SbxError as error:
                        # Истёкший вход в Docker — не «реестр недоступен»: код
                        # login.required (FR-GEN-15) сохраняется для интерфейса.
                        if error.body.code == "login.required":
                            raise
                        if registry_release is not None and error.body.code != "sbx.cancelled":
                            raise _registry_unavailable_error(
                                image_name, version, registry_release, error
                            ) from error
                        raise
                info = await call_cli(ctx, client, client.inspect, name)
            except SbxError:
                ctx.step("sandbox", _title("sandbox"), StepStatus.FAILED)
                raise
            except CodeError as error:
                failure_detail: dict[str, JsonValue] | None = None
                if (
                    registry_release is not None
                    and error.body.code == "launch.registry_unavailable"
                ):
                    failure_detail = {
                        "templateSource": "registry",
                        "store": registry_release.store,
                        "cache": registry_release.cache,
                    }
                ctx.step("sandbox", _title("sandbox"), StepStatus.FAILED, detail=failure_detail)
                raise
            if info.state != "running":
                await ctx.log(
                    f"sandbox {name} state is {info.state}, expected running",
                    level=LogLevel.ERROR,
                )
                ctx.step(
                    "sandbox",
                    _title("sandbox"),
                    StepStatus.FAILED,
                    detail={"state": info.state},
                )
                raise CodeError(
                    ErrorBody(
                        code="launch.sandbox_not_running",
                        params={"state": info.state},
                        technical=f"sandbox {name} state is {info.state}, expected running",
                    )
                )
        except BaseException:
            # Песочница, созданная этой операцией, не должна пережить её отмену
            # или сбой до подтверждения работы (T-3.13.29).
            if created:
                await _remove_left_sandbox(ctx, client, name)
            raise
        sandbox_detail: dict[str, JsonValue] = {
            "existing": existing is not None,
            "state": "running",
        }
        if registry_release is not None:
            sandbox_detail["templateSource"] = "registry"
            sandbox_detail["store"] = registry_release.store
            sandbox_detail["cache"] = registry_release.cache
        ctx.step(
            "sandbox",
            _title("sandbox"),
            StepStatus.SUCCEEDED,
            detail=sandbox_detail,
        )
        ctx.set_cancellable(False)
    await ctx.log(f"sandbox {name} is running; launch continues without cancellation")
    # Сервер агента сейчас не работает: песочница создана заново или поднята
    # из остановки (после остановки сервера в песочнице нет). Пароль и порт
    # задаются до первого запуска сервера.
    server_down = created or (existing is not None and existing.status != "running")
    await checkpoint(ctx)

    # --- link -------------------------------------------------------------
    primary = profile.sandbox.workspaces.primary
    if not profile.launch.workspace_link or not primary:
        ctx.step("link", _title("link"), StepStatus.SKIPPED)
    else:
        ctx.step("link", _title("link"), StepStatus.RUNNING)
        try:
            current = await call_cli(ctx, client, client.list_sandboxes)
        except SbxError:
            ctx.step("link", _title("link"), StepStatus.FAILED)
            raise
        record = next((item for item in current if item.name == name), None)
        target = plan.mount_target_for(record.mounts if record is not None else [], primary)
        if target is None:
            await ctx.log(
                f"workspace {primary} is not mounted in sandbox {name}; link skipped",
                level=LogLevel.WARNING,
            )
            ctx.step(
                "link",
                _title("link"),
                StepStatus.SKIPPED,
                detail={"mounted": False},
            )
        else:
            try:
                await call_cli(ctx, client, client.link_workspace, name, target)
            except SbxError:
                ctx.step("link", _title("link"), StepStatus.FAILED)
                raise
            ctx.step(
                "link",
                _title("link"),
                StepStatus.SUCCEEDED,
                detail={"target": target},
            )
    await checkpoint(ctx)

    # --- rules ------------------------------------------------------------
    ctx.step("rules", _title("rules"), StepStatus.RUNNING)
    try:
        image_hosts = await asyncio.to_thread(_required_hosts, bound, image, profile.provider)
        # Дополнительные разрешения профиля («Разрешить и запомнить», FR-PRF-15)
        # выдаются при каждом запуске; дубликаты хостов не повторяются.
        needed_hosts = list(dict.fromkeys([*image_hosts, *profile.network.extra_allow]))
        current_rules = await call_cli(ctx, client, client.policy_list)
    except CodeError as error:
        ctx.step("rules", _title("rules"), StepStatus.FAILED)
        await ctx.log(
            f"cannot build required network hosts: {error.body.code}",
            level=LogLevel.ERROR,
        )
        raise
    except SbxError:
        ctx.step("rules", _title("rules"), StepStatus.FAILED)
        raise
    missing, denied = _rules_plan(current_rules, name, needed_hosts)
    rules_detail: dict[str, JsonValue] = {"added": len(missing), "total": len(needed_hosts)}
    for host in sorted(denied):
        await ctx.log(
            f"host {host} stays denied by a local rule of sandbox {name}",
            level=LogLevel.WARNING,
        )
    if not missing:
        await ctx.log(f"network rules already granted: {len(needed_hosts)} hosts")
        ctx.step("rules", _title("rules"), StepStatus.SKIPPED, detail=rules_detail)
    else:
        await ctx.log(f"granting {len(missing)} network rules to sandbox {name}")
        try:
            output = await _policy_allow(ctx, client, missing, name)
            for line in output.splitlines():
                if line.strip():
                    await ctx.log(line)
            fresh_rules = await call_cli(ctx, client, client.policy_list)
        except SbxError:
            ctx.step("rules", _title("rules"), StepStatus.FAILED, detail=rules_detail)
            raise
        covered = granted_resources(fresh_rules, name, needed_hosts)
        still_missing = [
            host for host in needed_hosts if host not in covered and host not in denied
        ]
        if still_missing:
            await ctx.log(
                f"network rules incomplete: {len(still_missing)} hosts are not covered",
                level=LogLevel.ERROR,
            )
            ctx.step("rules", _title("rules"), StepStatus.FAILED, detail=rules_detail)
            raise CodeError(
                ErrorBody(
                    code="launch.rules_incomplete",
                    params={"missing": len(still_missing)},
                    technical=(
                        f"{len(still_missing)} of {len(needed_hosts)} hosts "
                        "are not covered by allow rules"
                    ),
                )
            )
        await ctx.log(f"network rules granted: {len(missing)} of {len(needed_hosts)} hosts added")
        ctx.step("rules", _title("rules"), StepStatus.SUCCEEDED, detail=rules_detail)
    await checkpoint(ctx)

    # --- password ---------------------------------------------------------
    # Пароль задаётся, пока сервер не работает. После остановки песочницы
    # конфигурация сохраняется, но пароль в профиле мог измениться.
    password_set: bool | None = None
    profile_password: str | None = None
    if image.agent.kind == "opencode" and profile.sandbox.mode != "none" and server_down:
        ctx.step("password", _title("password"), StepStatus.RUNNING)
        try:
            password_info = await asyncio.to_thread(service.profiles.ensure_password, profile.id)
            if password_info.generated:
                await ctx.log(f"server password generated: source={password_info.source}")
            if password_info.warning is not None:
                await ctx.log(
                    f"server password warning: {password_info.warning.code}",
                    level=LogLevel.WARNING,
                )
            password = await asyncio.to_thread(service.profiles.show_password, profile.id)
            profile_password = password.value
            ctx.secret(password.value)
            await call_cli(ctx, client, client.set_agent_password, name, password.value)
        except (CodeError, SbxError):
            ctx.step("password", _title("password"), StepStatus.FAILED)
            raise
        password_set = True
        ctx.step(
            "password",
            _title("password"),
            StepStatus.SUCCEEDED,
            detail={"source": password_info.source, "generated": password_info.generated},
        )
    else:
        ctx.step("password", _title("password"), StepStatus.SKIPPED)
    await checkpoint(ctx)

    # --- server -----------------------------------------------------------
    server_port = plan.server_sandbox_port(profile, image)
    if profile.sandbox.mode != "server":
        ctx.step("server", _title("server"), StepStatus.SKIPPED)
    else:
        ctx.step("server", _title("server"), StepStatus.RUNNING)
        try:
            await _ensure_server_port(ctx, client, profile, image, name, server_down=server_down)
            # Песочница поднята из остановки: переменная ключа провайдера
            # проверяется теперь (на шаге проверки её не будили).
            if server_down and existing is not None and provider_env is not None:
                has_env = await call_cli(ctx, client, client.sandbox_has_env, name, provider_env)
                if not has_env:
                    await ctx.log(
                        f"sandbox {name} has no variable {provider_env}; the key appears "
                        "only in a sandbox created after the secret was set",
                        level=LogLevel.ERROR,
                    )
                    raise _key_missing_recreate(name, chosen_provider, provider_env)
            # Конфигурация провайдера профиля записывается до вызова оболочки
            # входа: работающий сервер подхватывает файл сам, без перезапуска.
            if profile.provider and profile.provider != image.provider:
                provider_model = await asyncio.to_thread(_provider_model, bound, profile.provider)
                content = opencode_config(ProviderSource(profile.provider, provider_model)).encode(
                    "utf-8"
                )
                await call_cli(ctx, client, client.write_agent_config, name, content)
                await ctx.log(f"agent provider set to {profile.provider}")
        except (CodeError, SbxError):
            ctx.step("server", _title("server"), StepStatus.FAILED)
            raise
        await ctx.log(f"starting agent server in sandbox {name}")
        try:
            await call_cli(ctx, client, client.wake_agent, name)
        except SbxError:
            ctx.step("server", _title("server"), StepStatus.FAILED)
            raise
        ctx.step("server", _title("server"), StepStatus.SUCCEEDED, detail={"port": server_port})
    await checkpoint(ctx)

    # --- wait, guard ------------------------------------------------------
    address: str | None = None
    protected = False
    if profile.sandbox.mode == "server":
        host_port = plan.server_host_port(profile, image)
        address = f"http://{plan.LOCAL_HOST}:{host_port}"
        ctx.step("wait", _title("wait"), StepStatus.RUNNING)
        try:
            seconds = await _wait_for_server(ctx, service, host_port)
        except CodeError:
            ctx.step("wait", _title("wait"), StepStatus.FAILED)
            raise
        ctx.step(
            "wait",
            _title("wait"),
            StepStatus.SUCCEEDED,
            detail={"seconds": round(seconds, 2)},
        )
        await checkpoint(ctx)

        ctx.step("guard", _title("guard"), StepStatus.RUNNING)
        # Защита проверяется по API агента под /api: GET /api/config без пароля
        # отклоняется кодом 401, страницы веб-интерфейса публичны.
        probe = await _probe_port(
            ctx,
            service,
            host_port,
            timeout=GUARD_TIMEOUT_S,
            path="/api/config",
        )
        protected = probe.reachable and probe.status_code in (401, 403)
        if not protected:
            if probe.reachable and probe.status_code == 200:
                await ctx.log(
                    "server API answers without a password",
                    level=LogLevel.WARNING,
                )
            else:
                await ctx.log(
                    "server protection check returned "
                    f"{probe.status_code if probe.status_code is not None else probe.error}",
                    level=LogLevel.WARNING,
                )
        password_verified: bool | None = None
        if profile_password is None and image.agent.kind == "opencode":
            # Тёплый запуск: пароль задавался раньше - сверяем хранимый в профиле.
            try:
                stored = await asyncio.to_thread(service.profiles.show_password, profile.id)
            except CodeError:
                stored = None
            if stored is not None:
                profile_password = stored.value
        if profile_password is not None:
            ctx.secret(profile_password)
            token = base64.b64encode(f"opencode:{profile_password}".encode()).decode("ascii")
            auth_probe = await _probe_port(
                ctx,
                service,
                host_port,
                timeout=GUARD_TIMEOUT_S,
                path="/api/config",
                headers={"Authorization": f"Basic {token}"},
            )
            if auth_probe.reachable and auth_probe.status_code == 200:
                password_verified = True
            else:
                password_verified = False
                status = (
                    auth_probe.status_code
                    if auth_probe.status_code is not None
                    else auth_probe.error
                )
                if auth_probe.status_code == 401:
                    await ctx.log(
                        "server rejected the profile password (HTTP 401); "
                        "hint: launch.hint.password_mismatch",
                        level=LogLevel.WARNING,
                    )
                else:
                    await ctx.log(
                        f"server password check returned {status}",
                        level=LogLevel.WARNING,
                    )
        ctx.step(
            "guard",
            _title("guard"),
            StepStatus.SUCCEEDED,
            detail={
                "protected": protected,
                "passwordSet": password_set,
                "passwordVerified": password_verified,
            },
        )
    else:
        ctx.step("wait", _title("wait"), StepStatus.SKIPPED)
        ctx.step("guard", _title("guard"), StepStatus.SKIPPED)
    await checkpoint(ctx)

    # --- open -------------------------------------------------------------
    client_kind = str(profile.launch.open_client)
    if profile.sandbox.mode == "none":
        ctx.step("open", _title("open"), StepStatus.SKIPPED)
    elif profile.sandbox.mode == "terminal" or client_kind == "terminal":
        # Образ с OpenCode открывает интерфейс агента; иначе — сеанс агента
        # песочницы (для песочниц приложения с агентом shell это оболочка).
        session: TerminalSession = "opencode" if image.agent.kind == "opencode" else "agent"
        ctx.step("open", _title("open"), StepStatus.RUNNING)
        try:
            primary = profile.sandbox.workspaces.primary
            cwd = Path(primary) if primary else None
            window = await asyncio.to_thread(service.open_terminal, name, session, cwd=cwd)
        except TerminalError as error:
            ctx.step("open", _title("open"), StepStatus.FAILED)
            raise CodeError(
                ErrorBody(
                    code="launch.terminal_failed",
                    params={"name": name, "session": session},
                    technical=error.technical,
                    hints=["launch.hint.terminal_command"],
                )
            ) from error
        if window is None:
            await ctx.log(
                "terminal is not opened: sandbox CLI is unavailable in this mode",
                level=LogLevel.WARNING,
            )
            ctx.step(
                "open",
                _title("open"),
                StepStatus.SKIPPED,
                detail={"client": "terminal", "reason": "demo"},
            )
        else:
            await ctx.log(f"terminal opened in a new window ({window.kind})")
            ctx.step(
                "open",
                _title("open"),
                StepStatus.SUCCEEDED,
                detail={"client": "terminal", "kind": window.kind, "session": session},
            )
    else:
        if client_kind == "browser":
            ctx.step("open", _title("open"), StepStatus.RUNNING)
            target_url = address or ""
            await ctx.log(f"opening client at {target_url}")
            try:
                opened = await asyncio.to_thread(service.opener, target_url)
            except Exception:
                ctx.step("open", _title("open"), StepStatus.FAILED)
                raise
            if opened is False:
                await ctx.log(
                    "browser did not accept the address",
                    level=LogLevel.WARNING,
                )
            ctx.step(
                "open",
                _title("open"),
                StepStatus.SUCCEEDED,
                detail={"client": "browser"},
            )
        elif client_kind == "none":
            ctx.step(
                "open",
                _title("open"),
                StepStatus.SKIPPED,
                detail={"client": "none"},
            )
        elif client_kind in ("desktop_app", "desktopApp", "embedded"):
            ctx.step(
                "open",
                _title("open"),
                StepStatus.SKIPPED,
                detail={"client": client_kind, "supported": False},
            )
        else:
            ctx.step(
                "open",
                _title("open"),
                StepStatus.SKIPPED,
                detail={"client": client_kind, "supported": False},
            )
    await checkpoint(ctx)

    # --- done -------------------------------------------------------------
    done_detail: dict[str, JsonValue] = {
        "address": address,
        "sandbox": name,
        "protected": protected,
    }
    if registry_release is not None:
        done_detail["templateSource"] = "registry"
        done_detail["store"] = registry_release.store
        done_detail["cache"] = registry_release.cache
        done_detail["registryAvailable"] = registry_release.registry_available
    ctx.step(
        "done",
        _title("done"),
        StepStatus.SUCCEEDED,
        detail=done_detail,
    )
    await checkpoint(ctx)


async def run_switch_release(
    ctx: OperationContext, service: LaunchService, profile_id: str, version: str
) -> None:
    """Переключает профиль на новую версию выпуска (T-3.14.10, FR-REG-17).

    Шаг ``profile`` закрепляет версию в профиле существующим путём службы
    профилей. Шаг ``sandbox`` удаляет песочницу профиля (работающую или
    остановленную) тем же путём, что ``sandbox.remove`` — ``sbx rm --force`` и
    сверка отсутствия; песочницы нет — шаг пропускается. Запуск новой версии
    в операцию не входит: после успеха интерфейс подаёт ``profile.launch``,
    если песочница была.
    """
    await checkpoint(ctx)
    profile = service.profiles.require_profile(profile_id)
    client = service.require_client()
    name = profile.sandbox.name or profile.image or profile.id

    ctx.step("profile", _switch_title("profile"), StepStatus.RUNNING)
    try:
        await asyncio.to_thread(service.profiles.set_image_version, profile_id, version)
    except CodeError as error:
        await ctx.log(
            f"cannot pin profile {profile_id} to version {version}: {error.body.code}",
            level=LogLevel.ERROR,
        )
        ctx.step(
            "profile", _switch_title("profile"), StepStatus.FAILED, detail={"version": version}
        )
        raise
    await ctx.log(f"profile {profile_id} pinned to image version {version}")
    ctx.step(
        "profile",
        _switch_title("profile"),
        StepStatus.SUCCEEDED,
        detail={"id": profile_id, "version": version},
    )
    await checkpoint(ctx)

    try:
        summaries = await call_cli(ctx, client, client.list_sandboxes)
    except SbxError:
        ctx.step("sandbox", _switch_title("sandbox"), StepStatus.FAILED, detail={"sandbox": name})
        raise
    if not any(summary.name == name for summary in summaries):
        await ctx.log(f"sandbox {name} does not exist; nothing to remove")
        ctx.step(
            "sandbox",
            _switch_title("sandbox"),
            StepStatus.SKIPPED,
            detail={"sandbox": name, "reason": "absent"},
        )
        return
    ctx.step("sandbox", _switch_title("sandbox"), StepStatus.RUNNING)
    await ctx.log(f"removing sandbox {name} to recreate it on version {version}")
    try:
        await remove_sandbox_force(ctx, client, name)
    except SbxError:
        ctx.step("sandbox", _switch_title("sandbox"), StepStatus.FAILED, detail={"sandbox": name})
        raise
    except CodeError:
        ctx.step(
            "sandbox",
            _switch_title("sandbox"),
            StepStatus.FAILED,
            detail={"sandbox": name, "removed": False},
        )
        raise
    ctx.step(
        "sandbox",
        _switch_title("sandbox"),
        StepStatus.SUCCEEDED,
        detail={"sandbox": name, "removed": True},
    )
    await ctx.log(f"sandbox {name} removed; next launch recreates it on version {version}")
    await checkpoint(ctx)


__all__ = [
    "GUARD_TIMEOUT_S",
    "WAIT_LOG_EVERY_S",
    "WAIT_STEP_S",
    "WAIT_TIMEOUT_S",
    "image_tar_path",
    "run_launch",
    "run_switch_release",
    "template_for_image_present",
]
