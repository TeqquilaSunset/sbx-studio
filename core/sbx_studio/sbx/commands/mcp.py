"""Команды MCP-серверов: ``mcp ls/inspect/add/rm/load/unload`` и OAuth (FR-MCP-01…06).

Примесь настоящего клиента (``McpCommands``) работает через ``_run`` хоста
(``SbxClient``); примесь подделки (``McpFake``) отвечает синтетическими
демо-регистрациями и честно отказывает в меняющих командах
(``sbx.demo_no_record``).

Форма JSON ``mcp ls --json`` и ``mcp inspect NAME --json`` живьём не записана:
на машине разработки зарегистрированных серверов нет, а регистрация меняет
состояние ``sbx``. Разбор толерантный — по нескольким возможным именам полей
(snake_case и camelCase); непонятный ответ даёт ``mcp.unparsable``, а не
падение. ``mcp inspect`` с кодом выхода 1 и текстом «not found» — сервер не
найден (``None``); прочие ненулевые коды — ошибка вызова.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING, Any, Protocol, cast

from pydantic import JsonValue

from sbx_studio.platform.processes import TIMEOUT_NORMAL_S, OutputCallback, ProcessResult
from sbx_studio.sbx.commands._results import ensure_ok, stderr_only
from sbx_studio.sbx.parsers import (
    SbxError,
    combine_fragments,
    parse_json,
    raw_fragment,
)
from sbx_studio.shared.scrubber import SecretScrubber

if TYPE_CHECKING:
    from sbx_studio.mcp.service import McpServerBody

#: Статический фильтр аргументов отказа демо-режима: заголовки скрываются всегда.
_ARG_SCRUBBER = SecretScrubber()

#: Кандидаты значений транспорта для удалённого адреса и локальной команды.
_URL_TRANSPORTS = frozenset({"url", "http", "https", "sse", "streamable-http"})
_COMMAND_TRANSPORTS = frozenset({"command", "stdio"})

#: Приведение значений статуса авторизации к набору модели.
_AUTH_STATUS_ALIASES: dict[str, str] = {
    "authorized": "authorized",
    "authorised": "authorized",
    "authenticated": "authorized",
    "ok": "authorized",
    "valid": "authorized",
    "active": "authorized",
    "connected": "authorized",
    "granted": "authorized",
    "unauthorized": "unauthorized",
    "unauthorised": "unauthorized",
    "unauthenticated": "unauthorized",
    "not_authorized": "unauthorized",
    "not_authenticated": "unauthorized",
    "needs_auth": "unauthorized",
    "needs_authorization": "unauthorized",
    "requires_auth": "unauthorized",
    "requires_authorization": "unauthorized",
    "auth_required": "unauthorized",
    "authorization_required": "unauthorized",
    "required": "unauthorized",
    "missing": "unauthorized",
    "login_required": "unauthorized",
    "expired": "expired",
    "token_expired": "expired",
    "auth_expired": "expired",
    "authorization_expired": "expired",
    "not_required": "not_required",
    "notrequired": "not_required",
    "no_auth": "not_required",
    "no_oauth": "not_required",
    "oauth_not_required": "not_required",
    "disabled": "not_required",
    "not_needed": "not_required",
    "not_applicable": "not_required",
    "none_required": "not_required",
    "unknown": "unknown",
}
_AUTH_STATUS_RE = re.compile(r"[\s-]+")

# --- сборка аргументов (общая для клиента и подделки) -----------------------


def mcp_list_args() -> list[str]:
    return ["mcp", "ls", "--json"]


def mcp_inspect_args(name: str, sandbox: str | None = None) -> list[str]:
    args = ["mcp", "inspect", name, "--json"]
    if sandbox:
        args += ["--sandbox", sandbox]
    return args


def mcp_add_args(body: McpServerBody) -> list[str]:
    """Аргументы ``mcp add``: ровно один адрес или команда, ``--skip-auth`` последним."""
    args = ["mcp", "add", body.name]
    if body.url:
        args += ["--url", body.url]
    elif body.command:
        args += ["--command", body.command]
    for item in body.args:
        args += ["--args", item]
    if body.working_dir:
        args += ["--dir", body.working_dir]
    for header in body.headers:
        args += ["--header", header]
    if body.sandbox_identity_headers:
        args.append("--sandbox-identity-headers")
    if body.local:
        args.append("--local")
    if body.client_id:
        args += ["--client-id", body.client_id]
    if body.oauth_authorization_server:
        args += ["--oauth-authorization-server", body.oauth_authorization_server]
    for scope in body.scopes:
        args += ["--scope", scope]
    if body.resource:
        args += ["--resource", body.resource]
    if body.skip_ssrf_check:
        args.append("--skip-ssrf-check")
    args.append("--skip-auth")
    return args


def mcp_remove_args(name: str) -> list[str]:
    return ["mcp", "rm", name, "--force"]


def mcp_load_args(name: str, sandbox: str) -> list[str]:
    return ["mcp", "load", name, "--sandbox", sandbox]


def mcp_unload_args(name: str, sandbox: str) -> list[str]:
    return ["mcp", "unload", name, "--sandbox", sandbox]


def mcp_auth_status_args(name: str) -> list[str]:
    return ["mcp", "auth", "status", name, "--format", "json"]


def mcp_auth_status_all_args() -> list[str]:
    return ["mcp", "auth", "status", "--all", "--format", "json"]


def mcp_auth_remove_args(name: str) -> list[str]:
    return ["mcp", "auth", "rm", name, "--force"]


# --- толерантный разбор ответов ----------------------------------------------


def _first_str(data: Mapping[str, Any], keys: Sequence[str]) -> str:
    """Первое непустое строковое значение из ключей-кандидатов."""
    for key in keys:
        value = data.get(key)
        if isinstance(value, str):
            text = value.strip()
            if text:
                return text
    return ""


def _first_bool(data: Mapping[str, Any], keys: Sequence[str]) -> bool | None:
    """Первое булево значение (или строка true/false) из ключей-кандидатов."""
    for key in keys:
        value = data.get(key)
        if isinstance(value, bool):
            return value
        if isinstance(value, str):
            lowered = value.strip().lower()
            if lowered in {"true", "yes", "1"}:
                return True
            if lowered in {"false", "no", "0"}:
                return False
    return None


def _string_list(value: Any) -> list[str]:
    """Строка с запятыми или массив — список строк."""
    if isinstance(value, str):
        return [part.strip() for part in value.split(",") if part.strip()]
    if isinstance(value, list):
        result: list[str] = []
        for item in value:
            if isinstance(item, str):
                result.append(item)
            elif isinstance(item, int | float) and not isinstance(item, bool):
                result.append(str(item))
        return result
    return []


def _first_sequence(data: Mapping[str, Any], keys: Sequence[str]) -> list[str]:
    for key in keys:
        if key not in data:
            continue
        value = data[key]
        if isinstance(value, str | list):
            return _string_list(value)
    return []


def _optional_str(data: Mapping[str, Any], keys: Sequence[str]) -> str | None:
    text = _first_str(data, keys)
    return text or None


def _extract_requires_oauth(data: Mapping[str, Any]) -> bool:
    for key in ("requires_oauth", "requiresOauth", "needs_auth", "needsAuth", "oauth"):
        if key not in data:
            continue
        value = data[key]
        if isinstance(value, bool):
            return value
        if isinstance(value, str):
            lowered = value.strip().lower()
            if lowered in {"true", "yes", "1", "required"}:
                return True
            if lowered in {"false", "no", "0", "none", ""}:
                return False
        if isinstance(value, dict):
            inner = _first_bool(
                value,
                ("requires", "required", "enabled", "needs_auth", "requires_oauth"),
            )
            if inner is not None:
                return inner
            return True
    return False


def _normalize_auth_status(raw: str) -> str | None:
    normalized = _AUTH_STATUS_RE.sub("_", raw.strip().lower())
    return _AUTH_STATUS_ALIASES.get(normalized)


def _nested_auth_status(data: Mapping[str, Any]) -> str | None:
    for key in ("auth_status", "authStatus", "status"):
        value = data.get(key)
        if isinstance(value, str) and value.strip():
            mapped = _normalize_auth_status(value)
            if mapped is not None:
                return mapped
    for key in ("authorized", "authenticated", "is_authorized", "isAuthorized"):
        value = data.get(key)
        if isinstance(value, bool):
            return "authorized" if value else "unauthorized"
    return None


def _extract_auth_status(data: Mapping[str, Any], requires_oauth: bool) -> str:
    for key in ("auth_status", "authStatus", "status", "auth"):
        if key not in data:
            continue
        value = data[key]
        if isinstance(value, str) and value.strip():
            mapped = _normalize_auth_status(value)
            if mapped is not None:
                return mapped
        elif isinstance(value, bool):
            return "authorized" if value else "unauthorized"
        elif isinstance(value, dict):
            nested = _nested_auth_status(value)
            if nested is not None:
                return nested
    if requires_oauth:
        return "unauthorized"
    return "not_required"


def _extract_transport(data: Mapping[str, Any], url: str, command: str) -> str:
    raw = _first_str(data, ("transport", "type", "kind")).lower().replace("_", "-")
    if raw in _URL_TRANSPORTS:
        return "url"
    if raw in _COMMAND_TRANSPORTS:
        return "command"
    if url:
        return "url"
    if command:
        return "command"
    return "url"


def _parse_headers(value: Any) -> list[dict[str, Any]]:
    """Заголовки: массив ``{name, value}`` или объект имя → шаблон."""
    headers: list[dict[str, Any]] = []
    if isinstance(value, list):
        for entry in value:
            if not isinstance(entry, dict):
                continue
            name = _first_str(entry, ("name", "key"))
            if not name:
                continue
            header: dict[str, Any] = {
                "name": name,
                "value": _first_str(entry, ("value", "template", "header")),
            }
            secret_set = _first_bool(
                entry,
                ("secret_set", "secretSet", "has_secret", "placeholder_set", "stored"),
            )
            if secret_set is not None:
                header["secret_set"] = secret_set
            headers.append(header)
    elif isinstance(value, dict):
        for raw_name, raw_value in value.items():
            if not isinstance(raw_name, str) or not raw_name.strip():
                continue
            header = {"name": raw_name.strip(), "value": ""}
            if isinstance(raw_value, str):
                header["value"] = raw_value
            elif isinstance(raw_value, dict):
                header["value"] = _first_str(raw_value, ("value", "template"))
                secret_set = _first_bool(
                    raw_value,
                    ("secret_set", "secretSet", "has_secret", "stored"),
                )
                if secret_set is not None:
                    header["secret_set"] = secret_set
            headers.append(header)
    return headers


def _extract_sandbox(data: Mapping[str, Any]) -> str | None:
    for key in ("sandbox", "owner", "owner_sandbox", "ownerSandbox"):
        if key not in data:
            continue
        value = data[key]
        if isinstance(value, str) and value.strip():
            return value.strip()
        if isinstance(value, dict):
            name = _first_str(value, ("name", "sandbox", "id"))
            if name:
                return name
    return None


def _extract_source(data: Mapping[str, Any]) -> str | None:
    for key in ("gateway", "source", "gateway_name", "gatewayName"):
        if key not in data:
            continue
        value = data[key]
        if isinstance(value, str) and value.strip():
            return value.strip()
        if isinstance(value, dict):
            name = _first_str(value, ("name", "type"))
            if name:
                return name
    return None


def parse_mcp_server(item: object) -> dict[str, Any] | None:
    """Один элемент ``mcp ls --json`` или ``mcp inspect --json`` — словарь с именами полей.

    Не словарь или без имени — ``None``. Секретные ключи верхнего уровня
    (``secret``, ``token``, ``access_token``, ``value``) не копируются: наружу
    уходят только известные поля, значения заголовков — шаблоны.
    """
    if not isinstance(item, dict):
        return None
    name = _first_str(item, ("name",))
    if not name:
        return None
    url = _first_str(item, ("url", "endpoint"))
    command = _first_str(item, ("command",))
    args = _first_sequence(item, ("args", "arguments"))
    transport = _extract_transport(item, url, command)
    requires_oauth = _extract_requires_oauth(item)
    parsed: dict[str, Any] = {
        "name": name,
        "transport": transport,
        "url": url or None,
        "command": command or None,
        "args": args,
        "working_dir": _optional_str(item, ("dir", "working_dir", "workingDir", "cwd")),
        "requires_oauth": requires_oauth,
        "auth_status": _extract_auth_status(item, requires_oauth),
        "usable": _first_bool(item, ("usable", "ready", "available", "healthy")),
        "next_step": _optional_str(item, ("next_step", "nextStep", "hint")),
        "headers": _parse_headers(
            _first_present(
                item,
                (
                    "headers",
                    "header_templates",
                    "headerTemplates",
                    "custom_headers",
                    "customHeaders",
                ),
            )
        ),
        "sandbox_identity_headers": bool(
            _first_bool(item, ("sandbox_identity_headers", "sandboxIdentityHeaders"))
        ),
        "sandbox": _extract_sandbox(item),
        "source": _extract_source(item),
    }
    if any(key in item for key in ("description", "desc")):
        parsed["description"] = _optional_str(item, ("description", "desc"))
    if "local" in item:
        parsed["local"] = bool(_first_bool(item, ("local",)))
    if any(
        key in item
        for key in (
            "oauth_authorization_server",
            "oauthAuthorizationServer",
            "authorization_server",
            "authorizationServer",
        )
    ):
        parsed["oauth_authorization_server"] = _optional_str(
            item,
            (
                "oauth_authorization_server",
                "oauthAuthorizationServer",
                "authorization_server",
                "authorizationServer",
            ),
        )
    if any(key in item for key in ("client_id", "clientId")):
        parsed["client_id"] = _optional_str(item, ("client_id", "clientId"))
    if any(key in item for key in ("scopes", "scope", "oauth_scopes", "oauthScopes")):
        parsed["scopes"] = _first_sequence(item, ("scopes", "scope", "oauth_scopes", "oauthScopes"))
    if any(key in item for key in ("resource", "resource_uri", "resourceUri")):
        parsed["resource"] = _optional_str(item, ("resource", "resource_uri", "resourceUri"))
    return parsed


def _first_present(data: Mapping[str, Any], keys: Sequence[str]) -> Any:
    for key in keys:
        if key in data:
            return data[key]
    return None


def _unparsable(what: str, technical: str, raw: str) -> SbxError:
    return SbxError(
        "mcp.unparsable",
        {"what": what},
        technical,
        raw=raw_fragment(raw),
    )


def _parse_mcp_json(text: str, *, what: str) -> Any:
    try:
        return parse_json(text, what=what, raw=text)
    except SbxError as error:
        if error.body.code != "sbx.parse_failed":
            raise
        raise _unparsable(
            what,
            error.body.technical or f"{what}: response is not valid JSON",
            text,
        ) from error


def parse_mcp_servers(text: str) -> list[dict[str, Any]]:
    """Разбор ``mcp ls --json``: массив или объект с ``servers``/``mcp_servers``/``items``."""
    if not text.strip():
        return []
    payload = _parse_mcp_json(text, what="mcp ls")
    if payload is None:
        return []
    items: Any
    if isinstance(payload, list):
        items = payload
    elif isinstance(payload, dict):
        items = None
        found = False
        for key in ("servers", "mcp_servers", "mcpServers", "items"):
            if key in payload:
                found = True
                items = payload[key]
                break
        if not found:
            raise _unparsable(
                "mcp ls",
                "mcp ls: expected an array or an object with servers/mcp_servers/items",
                text,
            )
        if items is None:
            items = []
    else:
        raise _unparsable(
            "mcp ls",
            f"mcp ls: expected a JSON array, got {type(payload).__name__}",
            text,
        )
    if not isinstance(items, list):
        raise _unparsable(
            "mcp ls",
            f"mcp ls: expected an array of servers, got {type(items).__name__}",
            text,
        )
    servers: list[dict[str, Any]] = []
    for item in items:
        parsed = parse_mcp_server(item)
        if parsed is not None:
            servers.append(parsed)
    if items and not servers:
        raise _unparsable(
            "mcp ls",
            f"mcp ls: none of {len(items)} item(s) could be parsed as an MCP server",
            text,
        )
    return servers


def parse_mcp_auth_status(text: str) -> dict[str, Any] | None:
    """Разбор ``mcp auth status --format json`` в словарь с областями и статусом.

    Пустой ответ или ``null`` — ``None``; форма элемента живьём не записана,
    поэтому поля читаются по вариантам имён.
    """
    if not text.strip():
        return None
    payload = _parse_mcp_json(text, what="mcp auth status")
    if payload is None:
        return None
    if isinstance(payload, list):
        if not payload:
            return None
        dicts = [item for item in payload if isinstance(item, dict)]
        if not dicts:
            raise _unparsable(
                "mcp auth status",
                "mcp auth status: expected an object inside the array",
                text,
            )
        payload = dicts[0]
    if not isinstance(payload, dict):
        raise _unparsable(
            "mcp auth status",
            f"mcp auth status: expected a JSON object, got {type(payload).__name__}",
            text,
        )
    status = _nested_auth_status(payload)
    if status is None:
        # oath-объект верхнего уровня: статус внутри auth/oauth.
        for key in ("auth", "oauth"):
            value = payload.get(key)
            if isinstance(value, dict):
                status = _nested_auth_status(value)
                if status is not None:
                    break
    if status is None:
        status = "unknown"
    scopes_value = payload.get("scopes")
    scopes_dict = scopes_value if isinstance(scopes_value, dict) else {}

    def _scopes(direct: Sequence[str], nested: Sequence[str]) -> list[str]:
        result = _first_sequence(payload, direct)
        if result:
            return result
        if scopes_dict:
            result = _first_sequence(scopes_dict, nested)
            if result:
                return result
        if "scopes" in payload and not isinstance(scopes_value, dict):
            return _string_list(scopes_value)
        return []

    return {
        "status": status,
        "scopes_granted": _scopes(
            ("scopes_granted", "scopesGranted", "granted_scopes", "grantedScopes", "granted"),
            ("granted", "granted_scopes", "scopes"),
        ),
        "scopes_requested": _scopes(
            (
                "scopes_requested",
                "scopesRequested",
                "requested_scopes",
                "requestedScopes",
                "requested",
            ),
            ("requested", "requested_scopes", "scopes"),
        ),
        "scopes_supported": _scopes(
            (
                "scopes_supported",
                "scopesSupported",
                "supported_scopes",
                "supportedScopes",
                "supported",
            ),
            ("supported", "supported_scopes", "scopes"),
        ),
        "next_step": _optional_str(payload, ("next_step", "nextStep", "hint")),
    }


def _parse_inspect_text(text: str) -> dict[str, Any]:
    payload = _parse_mcp_json(text, what="mcp inspect")
    if isinstance(payload, dict) and isinstance(payload.get("server"), dict):
        payload = payload["server"]
    if not isinstance(payload, dict):
        raise _unparsable(
            "mcp inspect",
            f"mcp inspect: expected a JSON object, got {type(payload).__name__}",
            text,
        )
    server = parse_mcp_server(payload)
    if server is None:
        raise _unparsable("mcp inspect", "mcp inspect: server has no name", text)
    return server


# --- общий протокол и примеси ------------------------------------------------


class McpApi(Protocol):
    """Команды MCP-серверов: их реализуют ``SbxClient`` и ``FakeSbx``."""

    def mcp_list(self, *, on_output: OutputCallback | None = None) -> list[dict[str, Any]]: ...

    def mcp_inspect(
        self,
        name: str,
        *,
        sandbox: str | None = None,
        on_output: OutputCallback | None = None,
    ) -> dict[str, Any] | None: ...

    def mcp_add(self, args: Sequence[str], *, on_output: OutputCallback | None = None) -> str: ...

    def mcp_remove(self, name: str, *, on_output: OutputCallback | None = None) -> str: ...

    def mcp_load(
        self, name: str, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> str: ...

    def mcp_unload(
        self, name: str, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> str: ...

    def mcp_auth_status(
        self, name: str, *, on_output: OutputCallback | None = None
    ) -> dict[str, Any] | None: ...

    def mcp_auth_remove(self, name: str, *, on_output: OutputCallback | None = None) -> str: ...


class McpCommands:
    """Примесь настоящего клиента: команды MCP-серверов на ``_run`` хоста."""

    if TYPE_CHECKING:
        # Атрибуты хоста (SbxClient): объявлены только для проверки типов.
        def _run(
            self,
            args: Sequence[str],
            *,
            stdin: bytes | None = None,
            timeout: float | None = TIMEOUT_NORMAL_S,
            on_output: OutputCallback | None = None,
        ) -> ProcessResult: ...

    def mcp_list(self, *, on_output: OutputCallback | None = None) -> list[dict[str, Any]]:
        args = mcp_list_args()
        result = self._run(
            args,
            timeout=TIMEOUT_NORMAL_S,
            on_output=stderr_only(on_output),
        )
        ensure_ok(result, args, "mcp ls")
        return parse_mcp_servers(result.stdout)

    def mcp_inspect(
        self,
        name: str,
        *,
        sandbox: str | None = None,
        on_output: OutputCallback | None = None,
    ) -> dict[str, Any] | None:
        args = mcp_inspect_args(name, sandbox)
        result = self._run(
            args,
            timeout=TIMEOUT_NORMAL_S,
            on_output=stderr_only(on_output),
        )
        if (
            not result.cancelled
            and not result.timed_out
            and result.exit_code == 1
            and "not found" in result.stderr.lower()
        ):
            return None
        ensure_ok(result, args, "mcp inspect")
        return _parse_inspect_text(result.stdout)

    def mcp_add(self, args: Sequence[str], *, on_output: OutputCallback | None = None) -> str:
        args_list = list(args)
        result = self._run(args_list, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args_list, "mcp add")
        return combine_fragments(result.stdout, result.stderr)

    def mcp_remove(self, name: str, *, on_output: OutputCallback | None = None) -> str:
        args = mcp_remove_args(name)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "mcp rm")
        return combine_fragments(result.stdout, result.stderr)

    def mcp_load(self, name: str, sandbox: str, *, on_output: OutputCallback | None = None) -> str:
        args = mcp_load_args(name, sandbox)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "mcp load")
        return combine_fragments(result.stdout, result.stderr)

    def mcp_unload(
        self, name: str, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> str:
        args = mcp_unload_args(name, sandbox)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "mcp unload")
        return combine_fragments(result.stdout, result.stderr)

    def mcp_auth_status(
        self, name: str, *, on_output: OutputCallback | None = None
    ) -> dict[str, Any] | None:
        args = mcp_auth_status_args(name)
        result = self._run(
            args,
            timeout=TIMEOUT_NORMAL_S,
            on_output=stderr_only(on_output),
        )
        ensure_ok(result, args, "mcp auth status")
        return parse_mcp_auth_status(result.stdout)

    def mcp_auth_remove(self, name: str, *, on_output: OutputCallback | None = None) -> str:
        args = mcp_auth_remove_args(name)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "mcp auth rm")
        return combine_fragments(result.stdout, result.stderr)


# --- демо-подделка -----------------------------------------------------------

#: Синтетические демо-регистрации из контракта пакета (не в записях fixtures).
_DEMO_SERVERS: dict[str, dict[str, Any]] = {
    "demo-remote": {
        "name": "demo-remote",
        "transport": "url",
        "url": "https://mcp.example.test/mcp",
        "command": None,
        "args": [],
        "working_dir": None,
        "requires_oauth": True,
        "auth_status": "unauthorized",
        # Без авторизации сервер недоступен сейчас — как и «следующий шаг».
        "usable": False,
        "next_step": "sbx mcp auth demo-remote",
        "headers": [],
        "sandbox_identity_headers": False,
        "sandbox": None,
        "source": None,
    },
    "demo-fetch": {
        "name": "demo-fetch",
        "transport": "url",
        "url": "https://registry.modelcontextprotocol.io/v0/servers/fetch-mcp/versions/latest",
        "command": None,
        "args": [],
        "working_dir": None,
        "requires_oauth": False,
        "auth_status": "not_required",
        "usable": True,
        "next_step": None,
        "headers": [],
        "sandbox_identity_headers": False,
        "sandbox": None,
        "source": None,
    },
    "demo-local": {
        "name": "demo-local",
        "transport": "command",
        "url": None,
        "command": "npx",
        "args": ["@modelcontextprotocol/server-filesystem"],
        "working_dir": None,
        "requires_oauth": False,
        "auth_status": "not_required",
        "usable": None,
        "next_step": None,
        "headers": [],
        "sandbox_identity_headers": False,
        "sandbox": None,
        "source": None,
    },
}

#: Параметры регистрации карточки для демо-серверов.
_DEMO_DETAILS: dict[str, dict[str, Any]] = {
    "demo-remote": {
        "description": "Remote MCP endpoint with OAuth",
        "local": False,
        "oauth_authorization_server": None,
        "client_id": None,
        "scopes": [],
        "resource": None,
    },
    "demo-fetch": {
        "description": "MCP registry server",
        "local": False,
        "oauth_authorization_server": None,
        "client_id": None,
        "scopes": [],
        "resource": None,
    },
    "demo-local": {
        "description": "Local filesystem MCP server",
        "local": False,
        "oauth_authorization_server": None,
        "client_id": None,
        "scopes": [],
        "resource": None,
    },
}


def _copy_demo_server(server: Mapping[str, Any]) -> dict[str, Any]:
    return {
        **server,
        "args": list(server["args"]),
        "headers": [dict(header) for header in server["headers"]],
    }


class McpFake:
    """Примесь подделки: три демо-регистрации; меняющие команды недоступны."""

    def _demo_servers(self) -> list[dict[str, Any]]:
        return [_copy_demo_server(server) for server in _DEMO_SERVERS.values()]

    def _reject(self, args: Sequence[str], what: str) -> SbxError:
        hidden = _ARG_SCRUBBER.hide_args(args)
        return SbxError(
            "sbx.demo_no_record",
            {"args": cast(JsonValue, hidden)},
            f"fake sbx: {what} is unavailable in demo: {hidden}",
        )

    def mcp_list(self, *, on_output: OutputCallback | None = None) -> list[dict[str, Any]]:
        del on_output
        return self._demo_servers()

    def mcp_inspect(
        self,
        name: str,
        *,
        sandbox: str | None = None,
        on_output: OutputCallback | None = None,
    ) -> dict[str, Any] | None:
        del sandbox, on_output
        server = _DEMO_SERVERS.get(name)
        if server is None:
            return None
        details = _DEMO_DETAILS.get(name, {})
        return {**_copy_demo_server(server), **details, "scopes": list(details.get("scopes", []))}

    def mcp_add(self, args: Sequence[str], *, on_output: OutputCallback | None = None) -> str:
        del on_output
        raise self._reject(args, "registering MCP servers")

    def mcp_remove(self, name: str, *, on_output: OutputCallback | None = None) -> str:
        del on_output
        raise self._reject(mcp_remove_args(name), "removing MCP servers")

    def mcp_load(self, name: str, sandbox: str, *, on_output: OutputCallback | None = None) -> str:
        del on_output
        raise self._reject(mcp_load_args(name, sandbox), "loading MCP servers")

    def mcp_unload(
        self, name: str, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> str:
        del on_output
        raise self._reject(mcp_unload_args(name, sandbox), "unloading MCP servers")

    def mcp_auth_status(
        self, name: str, *, on_output: OutputCallback | None = None
    ) -> dict[str, Any] | None:
        del on_output
        if name not in _DEMO_SERVERS:
            return None
        status = "unauthorized" if name == "demo-remote" else "not_required"
        return {
            "status": status,
            "scopes_granted": [],
            "scopes_requested": [],
            "scopes_supported": [],
            "next_step": None,
        }

    def mcp_auth_remove(self, name: str, *, on_output: OutputCallback | None = None) -> str:
        del on_output
        raise self._reject(mcp_auth_remove_args(name), "removing MCP authorization")


__all__ = [
    "McpApi",
    "McpCommands",
    "McpFake",
    "mcp_add_args",
    "mcp_auth_remove_args",
    "mcp_auth_status_all_args",
    "mcp_auth_status_args",
    "mcp_inspect_args",
    "mcp_list_args",
    "mcp_load_args",
    "mcp_remove_args",
    "mcp_unload_args",
    "parse_mcp_auth_status",
    "parse_mcp_server",
    "parse_mcp_servers",
]
