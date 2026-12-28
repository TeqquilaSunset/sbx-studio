"""Операции ключей: ``secret.set``, ``secret.remove``, ``secret.import`` и ``secret.oauth``.

``secret.set``: проверка хостов и имени переменной, запись через стандартный
ввод, сверка списка. Источник значения (FR-SEC-07) разрешается на подаче
(``environment.secret_sources.resolve_source``): ``value`` и ``env`` дают
значение в памяти — оно регистрируется в фильтре сокрытия до первой строки
журнала, в объект операции и её параметры не входит и живёт только в
одноразовом носителе обработчика до конца операции; ``command`` и ``ref`` идут
аргументами CLI. Сервисный ключ и OAuth — обработчики
``environment.service_secrets``, импорт — ``environment.secret_import``.

``secret.remove``: поиск ключа в списке, интерактивный выбор в псевдотерминале
(``environment.secret_removal``), проверка повторным списком. Вывод терминала в
журнал не пишется: в меню бывают заглушки других ключей.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import re
import threading
from collections.abc import Callable, Mapping, Sequence

from sbx_studio.environment.secret_import import run_import_env, run_import_file
from sbx_studio.environment.secret_oauth import OauthSource
from sbx_studio.environment.secret_removal import (
    SecretRemovalCancelled,
    SecretRemoveSource,
    remove_failed_error,
    remove_secret_interactive,
)
from sbx_studio.environment.secret_sources import (
    IMPORT_ENV_TITLE_CODE,
    IMPORT_TITLE_CODE,
    OAUTH_TITLE_CODE,
    OAUTH_UNSUPPORTED_CODE,
    EnvCandidate,
    ImportPreview,
    check_import_size,
    env_candidates,
    preview_import_file,
    require_import_entries,
    resolve_source,
)
from sbx_studio.environment.service_secrets import run_service_oauth, run_service_set, service_title
from sbx_studio.library.validate import ENV_NAME_PATTERN, check_host_entry
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.models import LogLevel, Operation, StepStatus
from sbx_studio.pipeline.runtime import call_cli, checkpoint
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.secrets import (
    CustomSecretSpec,
    ServiceSecretSpec,
    scope_matches,
    service_is_stored,
)
from sbx_studio.sbx.models import CustomSecretInfo
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.sbx.service_catalog import SERVICE_NAMES, find_service
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized, Params

_STEP_TITLES: dict[str, str] = {
    "check": "step.secret.check",
    "set": "step.secret.set",
    "remove": "step.secret.remove",
    "verify": "step.secret.verify",
}


def _step_title(step_id: str) -> Localized:
    return Localized(code=_STEP_TITLES[step_id])


class _SecretValue:
    """Одноразовый носитель значения: обработчик забирает его, поле очищается."""

    __slots__ = ("_value",)

    def __init__(self, value: str | None) -> None:
        self._value = value

    def take(self) -> str | None:
        value = self._value
        self._value = None
        return value

    def clear(self) -> None:
        self._value = None


class SecretService:
    """Подача операций ключей; без клиента ``sbx`` операции не выполняются."""

    def __init__(
        self,
        *,
        client: SbxApi | None,
        engine: OperationEngine,
        removal_source: SecretRemoveSource | None = None,
        oauth_source: OauthSource | None = None,
        environ: Mapping[str, str] | None = None,
        provider_envs: Callable[[], Mapping[str, Sequence[str]]] | None = None,
    ) -> None:
        self._client = client
        self._engine = engine
        self._removal_source = removal_source
        self._oauth_source = oauth_source
        # Окружение процесса ядра (FR-SEC-08): в службу инъецируется для тестов.
        self._environ: Mapping[str, str] = os.environ if environ is None else environ
        # Индекс «переменная → провайдеры библиотеки» берётся на каждый запрос:
        # состав библиотеки меняется во время работы ядра.
        self._provider_envs = provider_envs

    @property
    def removal_source(self) -> SecretRemoveSource | None:
        return self._removal_source

    @property
    def oauth_source(self) -> OauthSource | None:
        return self._oauth_source

    @property
    def environ(self) -> Mapping[str, str]:
        """Окружение процесса ядра; значения наружу не отдаются."""
        return self._environ

    def set_removal_source(self, source: SecretRemoveSource | None) -> None:
        self._removal_source = source

    def set_oauth_source(self, source: OauthSource | None) -> None:
        """Заменяет источник сеансов OAuth (сборка и тесты)."""
        self._oauth_source = source

    def require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client

    # --- обнаружение ключей в окружении хоста (FR-SEC-08) -------------------

    def _stored_service_names(self) -> set[str] | None:
        """Сервисы с записанным ключом; клиента нет или список недоступен — ``None``."""
        if self._client is None:
            return None
        try:
            listing = self._client.list_secrets()
        except SbxError:
            # Демон недоступен или демо-отказ: записан ли ключ — неизвестно.
            return None
        return {item.name for item in listing.secrets if item.type == "service"}

    def env_candidates(self) -> list[EnvCandidate]:
        """Переменные окружения процесса ядра с именами из каталога сервисов.

        ``stored`` — записан ли ключ сервиса по списку ``sbx secret ls``;
        без клиента — ``None``. Значения переменных не возвращаются.
        """
        return env_candidates(
            environ=self._environ,
            provider_envs=self._provider_envs() if self._provider_envs is not None else None,
            stored_services=self._stored_service_names(),
        )

    def services_catalog(self) -> list[tuple[str, bool, bool, bool | None]]:
        """Каталог встроенных сервисов для маршрута ``GET /secrets/services``.

        Возвращает ``(name, oauth, checkable, stored)`` в порядке справки;
        без клиента ``stored`` — ``None``.
        """
        stored_services = self._stored_service_names()
        result: list[tuple[str, bool, bool, bool | None]] = []
        for name in SERVICE_NAMES:
            spec = find_service(name)
            stored = None if stored_services is None else name in stored_services
            result.append(
                (
                    name,
                    spec.oauth if spec else False,
                    spec.probe_url is not None if spec else False,
                    stored,
                )
            )
        return result

    def submit_set(
        self,
        *,
        hosts: Sequence[str],
        env: str,
        value: str | None = None,
        headers: Sequence[str] = (),
        sandbox: str | None = None,
        placeholder: str | None = None,
        source: str = "value",
        source_name: str | None = None,
        source_command: str | None = None,
        source_ref: str | None = None,
        source_refresh: str | None = None,
    ) -> Operation:
        """Подаёт ``secret.set``; источник разрешается на подаче (400 до операции)."""
        resolved = resolve_source(
            source=source,
            value=value,
            source_name=source_name,
            source_command=source_command,
            source_ref=source_ref,
            source_refresh=source_refresh,
            environ=self._environ,
        )
        spec = CustomSecretSpec(
            hosts=tuple(hosts),
            env=env,
            headers=tuple(headers),
            sandbox=sandbox,
            placeholder=placeholder,
            command=resolved.command,
            ref=resolved.ref,
            refresh=resolved.refresh,
        )
        secret = _SecretValue(resolved.value)

        async def handler(ctx: OperationContext) -> None:
            value = secret.take()
            try:
                await _run_set(ctx, self, spec, value)
            finally:
                value = None
                secret.clear()

        return self._engine.submit(
            handler,
            type="secret.set",
            title=Localized(code="op.secret.set", params={"env": env}),
            object=env,
            cancellable=True,
        )

    async def submit_service_set(
        self,
        *,
        service: str,
        sandbox: str | None = None,
        force: bool = False,
        value: str | None = None,
        source: str = "value",
        source_name: str | None = None,
        source_command: str | None = None,
        source_ref: str | None = None,
        source_refresh: str | None = None,
    ) -> Operation:
        """Подаёт запись сервисного ключа; 400/409 — до операции (10.54)."""
        if find_service(service) is None:
            raise CodeError(
                ErrorBody(
                    code="secret.service_unknown",
                    params={"service": service},
                    technical=f"service {service} is not a built-in sbx service",
                )
            )
        resolved = resolve_source(
            source=source,
            value=value,
            source_name=source_name,
            source_command=source_command,
            source_ref=source_ref,
            source_refresh=source_refresh,
            environ=self._environ,
        )
        client = self.require_client()
        if not force:
            # Уже записанный ключ без разрешения на замену — конфликт до вызова CLI.
            listing = await asyncio.to_thread(client.list_secrets, sandbox)
            if service_is_stored(listing, service, sandbox):
                raise CodeError(
                    ErrorBody(
                        code="secret.service_exists",
                        params={"service": service},
                        technical=f"service key for {service} is already stored",
                    )
                )
        spec = ServiceSecretSpec(
            service=service,
            sandbox=sandbox,
            force=force,
            command=resolved.command,
            ref=resolved.ref,
            refresh=resolved.refresh,
        )
        secret = _SecretValue(resolved.value)

        async def handler(ctx: OperationContext) -> None:
            value = secret.take()
            try:
                await run_service_set(ctx, self, spec=spec, value=value or None)
            finally:
                value = None
                secret.clear()

        return self._engine.submit(
            handler,
            type="secret.set",
            title=service_title(service),
            object=service,
            cancellable=True,
        )

    def submit_oauth(self, *, service: str) -> Operation:
        """Подаёт OAuth (только ``openai``, глобальная область) операцией ``secret.oauth``."""
        spec = find_service(service)
        if spec is None:
            raise CodeError(
                ErrorBody(
                    code="secret.service_unknown",
                    params={"service": service},
                    technical=f"service {service} is not a built-in sbx service",
                )
            )
        if not spec.oauth:
            raise CodeError(
                ErrorBody(
                    code=OAUTH_UNSUPPORTED_CODE,
                    params={"service": service},
                    technical=f"service {service} does not support OAuth sign-in",
                )
            )
        self.require_client()

        async def handler(ctx: OperationContext) -> None:
            await run_service_oauth(ctx, self, name=service)

        return self._engine.submit(
            handler,
            type="secret.oauth",
            title=Localized(code=OAUTH_TITLE_CODE, params={"service": service}),
            object=service,
            cancellable=True,
        )

    async def preview_import(self, content: str) -> ImportPreview:
        """Предпросмотр импорта без значений: разбор файла и статусы по списку."""
        check_import_size(content)
        require_import_entries(content)
        client = self.require_client()
        listing = await asyncio.to_thread(client.list_secrets, None)
        return preview_import_file(content, listing)

    async def submit_import_env(
        self,
        *,
        items: Sequence[tuple[str, str]],
        force: bool = False,
    ) -> Operation:
        """Подаёт импорт выбранных переменных окружения операцией ``secret.import``."""
        self.require_client()
        if not items:
            raise CodeError(
                ErrorBody(code="secret.import_nothing", technical="no env items selected")
            )
        for service_name, env_name in items:
            if find_service(service_name) is None:
                raise CodeError(
                    ErrorBody(
                        code="secret.service_unknown",
                        params={"service": service_name},
                        technical=f"service {service_name} is not a built-in sbx service",
                    )
                )
            if env_name not in self._environ:
                raise CodeError(
                    ErrorBody(
                        code="secret.source_unavailable",
                        params={"name": env_name},
                        technical=f"environment variable {env_name!r} is not set",
                    )
                )
        if not force:
            client = self.require_client()
            listing = await asyncio.to_thread(client.list_secrets, None)
            for service_name, _env_name in items:
                if service_is_stored(listing, service_name, None):
                    raise CodeError(
                        ErrorBody(
                            code="secret.service_exists",
                            params={"service": service_name},
                            technical=f"service key for {service_name} is already stored",
                        )
                    )
        selected = tuple(items)

        async def handler(ctx: OperationContext) -> None:
            await run_import_env(ctx, self, items=selected, force=force)

        return self._engine.submit(
            handler,
            type="secret.import",
            title=Localized(code=IMPORT_ENV_TITLE_CODE, params={"count": len(selected)}),
            cancellable=True,
        )

    async def submit_import_file(
        self,
        *,
        content: str,
        entries: Sequence[int],
        stop_on_error: bool = False,
    ) -> Operation:
        """Подаёт пакетную настройку из файла операцией ``secret.import``."""
        self.require_client()
        check_import_size(content)
        parsed = require_import_entries(content)
        indexes = {entry.index for entry in parsed}
        selected = tuple(dict.fromkeys(index for index in entries if index in indexes))
        if not selected:
            raise CodeError(
                ErrorBody(
                    code="secret.import_nothing",
                    technical="none of the selected entries is in the file",
                )
            )
        payload = _SecretValue(content)

        async def handler(ctx: OperationContext) -> None:
            body = payload.take()
            try:
                await run_import_file(
                    ctx,
                    self,
                    content=body or "",
                    entries=selected,
                    stop_on_error=stop_on_error,
                )
            finally:
                body = None
                payload.clear()

        return self._engine.submit(
            handler,
            type="secret.import",
            title=Localized(code=IMPORT_TITLE_CODE, params={"count": len(selected)}),
            cancellable=True,
        )

    def submit_remove(
        self,
        *,
        env: str | None = None,
        placeholder: str | None = None,
        sandbox: str | None = None,
    ) -> Operation:
        """Подаёт ``secret.remove``: ключ ищется по переменной и/или заглушке."""
        title_params: Params = (
            {"env": env} if env is not None else {"placeholder": placeholder or ""}
        )

        async def handler(ctx: OperationContext) -> None:
            await _run_remove(ctx, self, env=env, placeholder=placeholder, sandbox=sandbox)

        return self._engine.submit(
            handler,
            type="secret.remove",
            title=Localized(code="op.secret.remove", params=title_params),
            object=env or placeholder,
            cancellable=True,
        )


def _validate_spec(spec: CustomSecretSpec) -> tuple[str, str] | None:
    """Проверка хостов и имени переменной: (поле, техтекст) или None."""
    if not spec.hosts:
        return "hosts", "at least one host is required"
    for host in spec.hosts:
        if "/" in host:
            return "hosts", f"host {host!r} must be a domain, IP or wildcard pattern"
        rule = check_host_entry(host)
        if rule is not None:
            return "hosts", f"host {host!r} is invalid: {rule[0]}"
    if re.fullmatch(ENV_NAME_PATTERN, spec.env) is None:
        return "env", f"env name {spec.env!r} is invalid"
    return None


def _placeholder_matches(item_placeholder: str, requested: str | None) -> bool:
    """Шаблон ``{rand}`` CLI заполняет сам: сверяем префикс и суффикс."""
    if not requested:
        return True
    if "{rand}" in requested:
        prefix, suffix = requested.split("{rand}", 1)
        return item_placeholder.startswith(prefix) and item_placeholder.endswith(suffix)
    return item_placeholder == requested


def _matches_spec(item: CustomSecretInfo, spec: CustomSecretSpec) -> bool:
    if item.env != spec.env or not scope_matches(item.scope, spec.sandbox):
        return False
    if not _placeholder_matches(item.placeholder, spec.placeholder):
        return False
    targets = set(item.targets)
    return all(host in targets for host in spec.hosts)


def _matches_target(
    item: CustomSecretInfo,
    *,
    env: str | None,
    placeholder: str | None,
    sandbox: str | None,
) -> bool:
    if not scope_matches(item.scope, sandbox):
        return False
    if env is not None and item.env != env:
        return False
    return not (placeholder is not None and item.placeholder != placeholder)


def _target_params(env: str | None, placeholder: str | None) -> Params:
    params: Params = {}
    if env is not None:
        params["env"] = env
    if placeholder is not None:
        params["placeholder"] = placeholder
    return params


def _same_secret(left: CustomSecretInfo, right: CustomSecretInfo) -> bool:
    return (
        left.scope == right.scope
        and left.env == right.env
        and left.placeholder == right.placeholder
    )


async def _run_set(
    ctx: OperationContext, service: SecretService, spec: CustomSecretSpec, value: str | None
) -> None:
    client = service.require_client()
    # Значение регистрируется до любых записей в журнал (NFR-SEC-07); у
    # источников --command/--ref значения нет и скрывать нечего.
    if value is not None:
        ctx.secret(value)

    await checkpoint(ctx)
    ctx.step("check", _step_title("check"), StepStatus.RUNNING)
    problem = _validate_spec(spec)
    if problem is not None:
        field, technical = problem
        await ctx.log(f"custom secret spec is invalid: {technical}", level=LogLevel.ERROR)
        ctx.step("check", _step_title("check"), StepStatus.FAILED, detail={"field": field})
        raise CodeError(
            ErrorBody(
                code="secret.invalid_spec",
                params={"field": field},
                technical=technical,
            )
        )
    ctx.step(
        "check",
        _step_title("check"),
        StepStatus.SUCCEEDED,
        detail={"hosts": len(spec.hosts)},
    )

    await checkpoint(ctx)
    ctx.step("set", _step_title("set"), StepStatus.RUNNING)
    await ctx.log(f"writing custom secret for {spec.env} to {len(spec.hosts)} host(s)")
    try:
        items = await call_cli(ctx, client, client.set_custom_secret, spec, value)
    except SbxError:
        ctx.step("set", _step_title("set"), StepStatus.FAILED)
        raise
    ctx.step("set", _step_title("set"), StepStatus.SUCCEEDED)

    await checkpoint(ctx)
    ctx.step("verify", _step_title("verify"), StepStatus.RUNNING)
    if not any(_matches_spec(item, spec) for item in items):
        await ctx.log(
            f"custom secret for {spec.env} was not found after writing", level=LogLevel.ERROR
        )
        ctx.step("verify", _step_title("verify"), StepStatus.FAILED, detail={"verified": False})
        raise CodeError(
            ErrorBody(
                code="secret.set_failed",
                params={"env": spec.env},
                technical=f"custom secret for {spec.env} is missing from sbx secret ls",
            )
        )
    await ctx.log(f"verified: custom secret for {spec.env} is stored")
    ctx.step("verify", _step_title("verify"), StepStatus.SUCCEEDED, detail={"verified": True})


async def _call_interactive(
    ctx: OperationContext,
    source: SecretRemoveSource,
    *,
    sandbox: str | None,
    placeholder: str | None,
    env: str | None,
    hosts: Sequence[str],
) -> None:
    """Интерактивное удаление в потоке; отмена операции — Ctrl+C и закрытие сеанса."""
    abort = threading.Event()
    task = asyncio.ensure_future(
        asyncio.to_thread(
            remove_secret_interactive,
            source,
            sandbox=sandbox,
            placeholder=placeholder,
            env=env,
            hosts=hosts,
            cancel=abort,
        )
    )
    waiter = asyncio.ensure_future(ctx.cancel.wait())
    try:
        done, _ = await asyncio.wait({task, waiter}, return_when=asyncio.FIRST_COMPLETED)
        if task in done:
            try:
                task.result()
            except SecretRemovalCancelled as error:
                if ctx.cancel.is_set():
                    raise asyncio.CancelledError from error
                raise
            if ctx.cancel.is_set():
                raise asyncio.CancelledError
            return
        abort.set()
        try:
            await task
        except SecretRemovalCancelled:
            pass
        except SbxError:
            if not ctx.cancel.is_set():
                raise
        raise asyncio.CancelledError
    finally:
        waiter.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await waiter
        if not task.done():
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task


async def _run_remove(
    ctx: OperationContext,
    service: SecretService,
    *,
    env: str | None,
    placeholder: str | None,
    sandbox: str | None,
) -> None:
    client = service.require_client()
    await checkpoint(ctx)
    ctx.step("check", _step_title("check"), StepStatus.RUNNING)
    if env is None and placeholder is None:
        await ctx.log("secret removal needs env or placeholder", level=LogLevel.ERROR)
        ctx.step("check", _step_title("check"), StepStatus.FAILED, detail={"field": "env"})
        raise CodeError(
            ErrorBody(
                code="secret.invalid_spec",
                params={"field": "env"},
                technical="secret removal target needs env or placeholder",
            )
        )
    try:
        listing = await call_cli(ctx, client, client.list_secrets, sandbox)
    except SbxError:
        ctx.step("check", _step_title("check"), StepStatus.FAILED)
        raise
    target = next(
        (
            item
            for item in listing.custom_secrets
            if _matches_target(item, env=env, placeholder=placeholder, sandbox=sandbox)
        ),
        None,
    )
    if target is None:
        await ctx.log("secret to remove was not found in the list", level=LogLevel.ERROR)
        ctx.step("check", _step_title("check"), StepStatus.FAILED, detail={"found": False})
        raise CodeError(
            ErrorBody(
                code="secret.not_found",
                params=_target_params(env, placeholder),
                technical="custom secret was not found in sbx secret ls",
            )
        )
    ctx.step("check", _step_title("check"), StepStatus.SUCCEEDED, detail={"found": True})

    await checkpoint(ctx)
    ctx.step("remove", _step_title("remove"), StepStatus.RUNNING)
    source = service.removal_source
    if source is None:
        await ctx.log("interactive secret removal is not available", level=LogLevel.ERROR)
        ctx.step("remove", _step_title("remove"), StepStatus.FAILED)
        raise CodeError(
            ErrorBody(
                code="secret.remove_unsupported",
                hints=["secret.hint.manual_remove"],
                technical="no pty source is configured for interactive secret removal",
            )
        )
    try:
        await _call_interactive(
            ctx,
            source,
            sandbox=sandbox,
            placeholder=target.placeholder,
            env=target.env,
            hosts=target.targets,
        )
    except CodeError as error:
        ctx.step(
            "remove",
            _step_title("remove"),
            StepStatus.FAILED,
            detail={"reason": str(error.body.params.get("reason", ""))},
        )
        raise
    ctx.step("remove", _step_title("remove"), StepStatus.SUCCEEDED)

    await checkpoint(ctx)
    ctx.step("verify", _step_title("verify"), StepStatus.RUNNING)
    try:
        fresh = await call_cli(ctx, client, client.list_secrets, sandbox)
    except SbxError:
        ctx.step("verify", _step_title("verify"), StepStatus.FAILED)
        raise
    if any(_same_secret(item, target) for item in fresh.custom_secrets):
        await ctx.log("secret is still present after removal", level=LogLevel.ERROR)
        ctx.step("verify", _step_title("verify"), StepStatus.FAILED, detail={"removed": False})
        raise remove_failed_error(
            "verify", "custom secret is still present in sbx secret ls after removal"
        )
    await ctx.log(f"verified: custom secret for {target.env} is removed")
    ctx.step("verify", _step_title("verify"), StepStatus.SUCCEEDED, detail={"removed": True})


__all__ = ["SecretService"]
