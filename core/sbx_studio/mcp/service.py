"""MCP-серверы: модели, коды и заглушки служб (FR-MCP-01…06; T-3.7.6, T-3.7.7).

MCP-сервер — источник инструментов по протоколу MCP, подключаемый к песочнице
через шлюз ``sbx``. Регистрация хранится на хосте (``sbx mcp add``), подключение
к песочнице — ``sbx mcp load``/``unload``, авторизация OAuth — ``sbx mcp auth``.

Форма JSON ``mcp ls --json``, ``mcp inspect --json`` и ``mcp auth status --json``
живьём не записана: на машине разработки вход в Docker был утрачен к моменту
пакета. Разбор ответов толерантный — по нескольким возможным именам полей; после
входа записи снимаются и разбор сверяется (10.59).
"""

from __future__ import annotations

import asyncio
from typing import Any, Literal, Protocol, cast

from pydantic import Field, JsonValue

from sbx_studio.mcp.oauth import DemoMcpOauthSource, McpOauthSource
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.models import Operation
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.mcp_oauth import mcp_auth_args
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized

#: Вид регистрации: адрес (конечная точка, реестр, манифест, DHI-образ) или команда хоста.
McpTransport = Literal["url", "command"]
TRANSPORTS: tuple[str, ...] = ("url", "command")

#: Состояние авторизации OAuth.
McpAuthStatus = Literal["authorized", "unauthorized", "expired", "not_required", "unknown"]
AUTH_STATUSES: tuple[str, ...] = (
    "authorized",
    "unauthorized",
    "expired",
    "not_required",
    "unknown",
)

#: Имя сервера: буквы, цифры, точки, дефисы и подчёркивания; ``none`` зарезервировано.
NAME_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$"
RESERVED_NAME = "none"

# --- операции ---
#: Шаги операций ``mcp.add``/``remove``/``load``/``unload``/``auth_remove``.
STEPS: tuple[str, ...] = ("check", "command", "verify")
STEP_TITLES: dict[str, str] = {
    "check": "step.mcp.check",
    "command": "step.mcp.command",
    "verify": "step.mcp.verify",
}
#: Шаги операции ``mcp.auth`` (OAuth в псевдотерминале).
AUTH_STEPS: tuple[str, ...] = ("start", "wait", "verify")
AUTH_STEP_TITLES: dict[str, str] = {
    "start": "step.mcp_auth.start",
    "wait": "step.mcp_auth.wait",
    "verify": "step.mcp_auth.verify",
}
ADD_TITLE_CODE = "op.mcp.add"
REMOVE_TITLE_CODE = "op.mcp.remove"
LOAD_TITLE_CODE = "op.mcp.load"
UNLOAD_TITLE_CODE = "op.mcp.unload"
AUTH_TITLE_CODE = "op.mcp.auth"
AUTH_REMOVE_TITLE_CODE = "op.mcp.auth_remove"

# --- коды ошибок ---
NAME_INVALID_CODE = "mcp.name_invalid"
TARGET_REQUIRED_CODE = "mcp.target_required"
TARGET_AMBIGUOUS_CODE = "mcp.target_ambiguous"
DIR_WITHOUT_COMMAND_CODE = "mcp.dir_without_command"
NOT_FOUND_CODE = "mcp.not_found"
UNPARSABLE_CODE = "mcp.unparsable"
LIST_UNAVAILABLE_CODE = "mcp.list_unavailable"
INSPECT_FAILED_CODE = "mcp.inspect_failed"
ADD_FAILED_CODE = "mcp.add_failed"
REMOVE_FAILED_CODE = "mcp.remove_failed"
LOAD_FAILED_CODE = "mcp.load_failed"
UNLOAD_FAILED_CODE = "mcp.unload_failed"
SANDBOX_NOT_RUNNING_CODE = "mcp.sandbox_not_running"
AUTH_STATUS_UNAVAILABLE_CODE = "mcp.auth_status_unavailable"
AUTH_FAILED_CODE = "mcp.auth_failed"
AUTH_REMOVE_FAILED_CODE = "mcp.auth_remove_failed"
AUTH_RUNNING_CODE = "mcp.auth_running"

#: Коды проверки запроса (400); нет сервера — 404; песочница не работает и уже
#: идёт авторизация — 409; остальные — 503.
VALIDATION_CODES = frozenset(
    {NAME_INVALID_CODE, TARGET_REQUIRED_CODE, TARGET_AMBIGUOUS_CODE, DIR_WITHOUT_COMMAND_CODE}
)
NOT_FOUND_CODES = frozenset({NOT_FOUND_CODE})
CONFLICT_CODES = frozenset({SANDBOX_NOT_RUNNING_CODE, AUTH_RUNNING_CODE})


class McpHeaderView(CamelModel):
    """Заголовок удалённого сервера: имя и шаблон значения — без значения секрета."""

    name: str
    value: str
    secret_set: bool | None = None


class McpServerView(CamelModel):
    """MCP-сервер в списке (FR-MCP-01): имя, вид, адрес или команда, авторизация."""

    name: str
    transport: McpTransport
    endpoint: str
    url: str | None = None
    command: str | None = None
    args: list[str] = Field(default_factory=list)
    working_dir: str | None = None
    requires_oauth: bool = False
    auth_status: McpAuthStatus = "unknown"
    usable: bool | None = None
    next_step: str | None = None
    headers: list[McpHeaderView] = Field(default_factory=list)
    sandbox_identity_headers: bool = False
    sandbox: str | None = None
    source: str | None = None


class McpServerDetailView(McpServerView):
    """Карточка сервера (FR-MCP-06, ``sbx mcp inspect``): параметры регистрации и OAuth."""

    description: str | None = None
    local: bool = False
    oauth_authorization_server: str | None = None
    client_id: str | None = None
    scopes: list[str] = Field(default_factory=list)
    resource: str | None = None


class McpServerBody(CamelModel):
    """Тело POST /mcp/servers: регистрация по адресу или по команде (FR-MCP-02).

    Ровно одно из ``url`` и ``command``; ``workingDir`` — только с ``command``.
    Приложение всегда регистрирует с ``--skip-auth``: авторизация — отдельное
    действие (FR-MCP-03), чтобы регистрация не ждала браузера.
    """

    name: str = Field(pattern=NAME_PATTERN)
    url: str | None = Field(default=None, max_length=2048)
    command: str | None = Field(default=None, max_length=512)
    args: list[str] = Field(default_factory=list, max_length=64)
    working_dir: str | None = Field(default=None, max_length=1024)
    headers: list[str] = Field(default_factory=list, max_length=32)
    sandbox_identity_headers: bool = False
    local: bool = False
    client_id: str | None = Field(default=None, max_length=256)
    oauth_authorization_server: str | None = Field(default=None, max_length=2048)
    scopes: list[str] = Field(default_factory=list, max_length=32)
    resource: str | None = Field(default=None, max_length=2048)
    skip_ssrf_check: bool = False


class McpSandboxBody(CamelModel):
    """Тело POST /mcp/servers/{name}/load и /unload: к какой песочнице."""

    sandbox: str = Field(min_length=1, max_length=120)


class McpAuthStatusView(CamelModel):
    """Состояние авторизации OAuth (FR-MCP-03, ``sbx mcp auth status``)."""

    status: McpAuthStatus
    scopes_granted: list[str] = Field(default_factory=list)
    scopes_requested: list[str] = Field(default_factory=list)
    scopes_supported: list[str] = Field(default_factory=list)
    next_step: str | None = None


class McpAuthBody(CamelModel):
    """Тело POST /mcp/servers/{name}/auth: области доступа для этой авторизации."""

    scopes: list[str] = Field(default_factory=list, max_length=32)
    no_scope: bool = False


class McpControl(Protocol):
    """Стык службы MCP-серверов."""

    def list(self) -> list[McpServerView]:
        """Список регистраций (``mcp ls --json``)."""

    def detail(self, name: str, sandbox: str | None = None) -> McpServerDetailView:
        """Карточка сервера (``mcp inspect NAME --json``)."""

    def submit_add(self, body: McpServerBody) -> Operation:
        """Операция ``mcp.add`` (``mcp add NAME … --skip-auth``)."""

    def submit_remove(self, name: str) -> Operation:
        """Операция ``mcp.remove`` (``mcp rm NAME --force``: регистрация и авторизация)."""

    def submit_load(self, name: str, sandbox: str) -> Operation:
        """Операция ``mcp.load`` (``mcp load NAME --sandbox SANDBOX``)."""

    def submit_unload(self, name: str, sandbox: str) -> Operation:
        """Операция ``mcp.unload`` (``mcp unload NAME --sandbox SANDBOX``)."""


class McpOAuthControl(Protocol):
    """Стык службы авторизации OAuth."""

    def status(self, name: str) -> McpAuthStatusView:
        """Состояние без запуска OAuth (``mcp auth status NAME --json``)."""

    async def submit_auth(self, name: str, scopes: list[str], no_scope: bool) -> Operation:
        """Операция ``mcp.auth``: авторизация или переавторизация в псевдотерминале."""

    def submit_remove(self, name: str) -> Operation:
        """Операция ``mcp.auth_remove`` (``mcp auth rm NAME --force``)."""


class McpService:
    """Служба MCP-серверов: список, карточка и подача операций ``mcp.*``."""

    def __init__(self, *, client: SbxApi | None, engine: OperationEngine) -> None:
        self._client = client
        self._engine = engine

    def require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client

    def list(self) -> list[McpServerView]:
        """Список регистраций (``mcp ls --json``) по форме ``McpServerView``."""
        client = self.require_client()
        try:
            records = client.mcp_list()
        except SbxError as error:
            if error.body.code == UNPARSABLE_CODE:
                raise
            raise _cli_failed(error, LIST_UNAVAILABLE_CODE, "mcp ls") from error
        return [_server_view(record) for record in records]

    def detail(self, name: str, sandbox: str | None = None) -> McpServerDetailView:
        """Карточка сервера (``mcp inspect --json``); нет — ``mcp.not_found``."""
        client = self.require_client()
        try:
            record = client.mcp_inspect(name, sandbox=sandbox)
        except SbxError as error:
            raise _cli_failed(error, INSPECT_FAILED_CODE, "mcp inspect") from error
        if record is None:
            raise CodeError(
                ErrorBody(
                    code=NOT_FOUND_CODE,
                    params={"name": name},
                    technical=f"MCP server {name} is not registered",
                )
            )
        return _detail_view(record)

    def submit_add(self, body: McpServerBody) -> Operation:
        """Подать операцию ``mcp.add``: регистрация по адресу или команде."""
        from sbx_studio.mcp.operations import run_add

        validate_body(body)
        self.require_client()
        return self._engine.submit(
            lambda ctx: run_add(ctx, self, body),
            type="mcp.add",
            title=Localized(code=ADD_TITLE_CODE, params={"name": body.name}),
            object=body.name,
            cancellable=True,
        )

    def submit_remove(self, name: str) -> Operation:
        """Подать операцию ``mcp.remove``: регистрация и сохранённая авторизация."""
        from sbx_studio.mcp.operations import run_remove

        self.require_client()
        return self._engine.submit(
            lambda ctx: run_remove(ctx, self, name),
            type="mcp.remove",
            title=Localized(code=REMOVE_TITLE_CODE, params={"name": name}),
            object=name,
            cancellable=True,
        )

    def submit_load(self, name: str, sandbox: str) -> Operation:
        """Подать операцию ``mcp.load``: подключить сервер к шлюзу песочницы."""
        from sbx_studio.mcp.operations import run_load

        self.require_client()
        return self._engine.submit(
            lambda ctx: run_load(ctx, self, name, sandbox),
            type="mcp.load",
            title=Localized(code=LOAD_TITLE_CODE, params={"name": name, "sandbox": sandbox}),
            object=sandbox,
            cancellable=True,
        )

    def submit_unload(self, name: str, sandbox: str) -> Operation:
        """Подать операцию ``mcp.unload``: отключить сервер от работающей песочницы."""
        from sbx_studio.mcp.operations import run_unload

        self.require_client()
        return self._engine.submit(
            lambda ctx: run_unload(ctx, self, name, sandbox),
            type="mcp.unload",
            title=Localized(code=UNLOAD_TITLE_CODE, params={"name": name, "sandbox": sandbox}),
            object=sandbox,
            cancellable=True,
        )


class McpOAuthService:
    """Служба авторизации OAuth MCP-серверов: состояние, вход, удаление (T-3.7.7)."""

    def __init__(
        self,
        *,
        client: SbxApi | None,
        engine: OperationEngine,
        oauth_source: McpOauthSource | None = None,
    ) -> None:
        self._client = client
        self._engine = engine
        self._oauth_source = oauth_source
        # Одна авторизация на имя: повторная подача, пока операция идёт, — 409.
        self._active: set[str] = set()

    @property
    def oauth_source(self) -> McpOauthSource | None:
        return self._oauth_source

    def set_oauth_source(self, source: McpOauthSource | None) -> None:
        """Заменяет источник сеансов авторизации (сборка и тесты)."""
        self._oauth_source = source

    def require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client

    def status(self, name: str) -> McpAuthStatusView:
        """Состояние авторизации без запуска OAuth (``mcp auth status NAME --json``)."""
        from sbx_studio.mcp.oauth_operations import auth_status_view

        client = self.require_client()
        try:
            payload = client.mcp_auth_status(name)
        except SbxError as error:
            raise CodeError(
                ErrorBody(
                    code=AUTH_STATUS_UNAVAILABLE_CODE,
                    params={"exitCode": error.exit_code},
                    output=error.body.output,
                    technical=f"mcp auth status for {name} failed: {error.body.technical}",
                )
            ) from error
        if payload is None:
            raise CodeError(
                ErrorBody(
                    code=NOT_FOUND_CODE,
                    params={"name": name},
                    technical=f"mcp server {name} is not registered",
                )
            )
        return auth_status_view(payload)

    async def submit_auth(self, name: str, scopes: list[str], no_scope: bool) -> Operation:
        """Операция ``mcp.auth``: OAuth или переавторизация в псевдотерминале."""
        from sbx_studio.mcp.oauth_operations import require_registered_server, run_mcp_auth

        client = self.require_client()
        # Список серверов читается командой CLI — в потоке: цикл событий не блокируется.
        await asyncio.to_thread(require_registered_server, client, name)
        if name in self._active:
            raise CodeError(
                ErrorBody(
                    code=AUTH_RUNNING_CODE,
                    params={"name": name},
                    technical=f"mcp authorization for {name} is already running",
                )
            )
        if isinstance(self._oauth_source, DemoMcpOauthSource):
            args = mcp_auth_args(name, scopes, no_scope)
            raise SbxError(
                "sbx.demo_no_record",
                {"args": cast(JsonValue, list(args))},
                f"fake sbx: mcp auth for {name} is unavailable in demo",
            )
        scope_list = list(scopes)
        self._active.add(name)

        async def handler(ctx: OperationContext) -> None:
            try:
                await run_mcp_auth(ctx, self, name=name, scopes=scope_list, no_scope=no_scope)
            finally:
                self._active.discard(name)

        try:
            return self._engine.submit(
                handler,
                type="mcp.auth",
                title=Localized(code=AUTH_TITLE_CODE, params={"name": name}),
                object=name,
                cancellable=True,
            )
        except BaseException:
            self._active.discard(name)
            raise

    def submit_remove(self, name: str) -> Operation:
        """Операция ``mcp.auth_remove``: ``sbx mcp auth rm NAME --force``."""
        from sbx_studio.mcp.oauth_operations import run_mcp_remove

        self.require_client()

        async def handler(ctx: OperationContext) -> None:
            await run_mcp_remove(ctx, self, name=name)

        return self._engine.submit(
            handler,
            type="mcp.auth_remove",
            title=Localized(code=AUTH_REMOVE_TITLE_CODE, params={"name": name}),
            object=name,
            cancellable=True,
        )


def validate_body(body: McpServerBody) -> None:
    """Проверка тела регистрации до подачи операции (400)."""
    name = body.name
    if name.lower() == RESERVED_NAME:
        raise CodeError(
            ErrorBody(
                code=NAME_INVALID_CODE,
                params={"name": name},
                technical=f"MCP server name {name!r} is reserved",
            )
        )
    has_url = bool(body.url)
    has_command = bool(body.command)
    if not has_url and not has_command:
        raise CodeError(
            ErrorBody(
                code=TARGET_REQUIRED_CODE,
                technical="MCP server registration needs url or command",
            )
        )
    if has_url and has_command:
        raise CodeError(
            ErrorBody(
                code=TARGET_AMBIGUOUS_CODE,
                technical="MCP server registration has both url and command",
            )
        )
    if body.working_dir and not has_command:
        raise CodeError(
            ErrorBody(
                code=DIR_WITHOUT_COMMAND_CODE,
                technical="workingDir requires command for an MCP server registration",
            )
        )


def _cli_failed(error: SbxError, code: str, what: str) -> CodeError:
    """Сбой вызова CLI — ошибка службы (503) с кодом выхода."""
    exit_code = (
        error.exit_code if error.exit_code is not None else error.body.params.get("exitCode")
    )
    return CodeError(
        ErrorBody(
            code=code,
            params={"exitCode": exit_code},
            technical=error.body.technical or f"{what}: {error.body.code}",
            details=list(error.body.details),
            hints=list(error.body.hints),
            output=error.body.output,
        )
    )


def _optional(value: object) -> str | None:
    if isinstance(value, str) and value != "":
        return value
    return None


def _strings(value: object) -> list[str]:
    if isinstance(value, list):
        return [item for item in value if isinstance(item, str)]
    if isinstance(value, str):
        return [part.strip() for part in value.split(",") if part.strip()]
    return []


def _headers(raw: object) -> list[McpHeaderView]:
    headers: list[McpHeaderView] = []
    if isinstance(raw, list):
        for item in raw:
            if not isinstance(item, dict):
                continue
            name = item.get("name")
            if not isinstance(name, str) or not name:
                continue
            value = item.get("value")
            secret_set = item.get("secret_set")
            headers.append(
                McpHeaderView(
                    name=name,
                    value=value if isinstance(value, str) else "",
                    secret_set=secret_set if isinstance(secret_set, bool) else None,
                )
            )
    elif isinstance(raw, dict):
        for name, value in raw.items():
            if isinstance(name, str) and name:
                headers.append(
                    McpHeaderView(name=name, value=value if isinstance(value, str) else "")
                )
    return headers


def _server_view(data: dict[str, Any]) -> McpServerView:
    url = _optional(data.get("url"))
    command = _optional(data.get("command"))
    args = _strings(data.get("args"))
    transport_raw = data.get("transport")
    transport: McpTransport
    if transport_raw == "command":
        transport = "command"
    elif transport_raw == "url":
        transport = "url"
    else:
        transport = "url" if url else "command"
    endpoint = url or " ".join(part for part in [command or "", *args] if part)
    auth_raw = data.get("auth_status")
    auth_status = cast(
        McpAuthStatus,
        auth_raw if isinstance(auth_raw, str) and auth_raw in AUTH_STATUSES else "unknown",
    )
    usable_raw = data.get("usable")
    return McpServerView(
        name=str(data.get("name") or ""),
        transport=transport,
        endpoint=endpoint,
        url=url,
        command=command,
        args=args,
        working_dir=_optional(data.get("working_dir")),
        requires_oauth=bool(data.get("requires_oauth")),
        auth_status=auth_status,
        usable=usable_raw if isinstance(usable_raw, bool) else None,
        next_step=_optional(data.get("next_step")),
        headers=_headers(data.get("headers")),
        sandbox_identity_headers=bool(data.get("sandbox_identity_headers")),
        sandbox=_optional(data.get("sandbox")),
        source=_optional(data.get("source")),
    )


def _detail_view(data: dict[str, Any]) -> McpServerDetailView:
    base = _server_view(data)
    return McpServerDetailView(
        **base.model_dump(),
        description=_optional(data.get("description")),
        local=bool(data.get("local")),
        oauth_authorization_server=_optional(data.get("oauth_authorization_server")),
        client_id=_optional(data.get("client_id")),
        scopes=_strings(data.get("scopes")),
        resource=_optional(data.get("resource")),
    )


def _pending(task: str) -> CodeError:
    """Заглушка скелета контракта: реализация приходит задачей пакета."""
    return CodeError(ErrorBody(code="system.no_sbx", technical=f"{task} is not implemented yet"))


__all__ = [
    "ADD_FAILED_CODE",
    "ADD_TITLE_CODE",
    "AUTH_FAILED_CODE",
    "AUTH_REMOVE_FAILED_CODE",
    "AUTH_REMOVE_TITLE_CODE",
    "AUTH_RUNNING_CODE",
    "AUTH_STATUSES",
    "AUTH_STATUS_UNAVAILABLE_CODE",
    "AUTH_STEPS",
    "AUTH_STEP_TITLES",
    "AUTH_TITLE_CODE",
    "CONFLICT_CODES",
    "DIR_WITHOUT_COMMAND_CODE",
    "INSPECT_FAILED_CODE",
    "LIST_UNAVAILABLE_CODE",
    "LOAD_FAILED_CODE",
    "LOAD_TITLE_CODE",
    "NAME_INVALID_CODE",
    "NAME_PATTERN",
    "NOT_FOUND_CODE",
    "NOT_FOUND_CODES",
    "REMOVE_FAILED_CODE",
    "REMOVE_TITLE_CODE",
    "RESERVED_NAME",
    "STEPS",
    "STEP_TITLES",
    "TARGET_AMBIGUOUS_CODE",
    "TARGET_REQUIRED_CODE",
    "TRANSPORTS",
    "UNLOAD_FAILED_CODE",
    "UNLOAD_TITLE_CODE",
    "UNPARSABLE_CODE",
    "VALIDATION_CODES",
    "McpAuthBody",
    "McpAuthStatus",
    "McpAuthStatusView",
    "McpControl",
    "McpOAuthControl",
    "McpOAuthService",
    "McpSandboxBody",
    "McpServerBody",
    "McpServerDetailView",
    "McpServerView",
    "McpService",
    "McpTransport",
    "validate_body",
]
