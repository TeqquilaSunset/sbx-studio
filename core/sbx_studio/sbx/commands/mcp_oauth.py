"""Команды OAuth MCP-серверов: состояние и удаление сохранённой авторизации (T-3.7.7).

Примесь настоящего клиента (``McpOAuthCommands``) работает через ``_run`` и
``ensure_ok`` хоста (``SbxClient``); примесь подделки (``McpOAuthFake``) отвечает
синтетическими демо-статусами и отказывает в удалении (``sbx.demo_no_record``).

Запуск авторизации ``sbx mcp auth NAME`` — интерактивный вход в псевдотерминале:
это не обычный вызов клиента, а сеанс источника ``mcp.oauth.SbxMcpOauthSource``.
Здесь только чтение состояния и удаление сохранённых учётных данных.

Форма JSON ``mcp auth status NAME --json`` живьём не записана: на машине
разработки зарегистрированных MCP-серверов нет. Разбор толерантный — по
нескольким возможным именам полей; ключи с токенами не копируются.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING, Any, ClassVar, Protocol, cast

from pydantic import JsonValue

from sbx_studio.platform.processes import TIMEOUT_NORMAL_S, OutputCallback
from sbx_studio.sbx.commands._results import ensure_ok
from sbx_studio.sbx.parsers import SbxError, parse_json, raw_fragment

if TYPE_CHECKING:
    from sbx_studio.platform.processes import ProcessResult

#: Кандидаты имён полей статуса авторизации (snake_case и альтернативы).
_STATUS_KEYS: tuple[str, ...] = ("status", "auth_status", "state", "authorized")
_GRANTED_KEYS: tuple[str, ...] = ("scopes_granted", "granted_scopes", "granted")
_REQUESTED_KEYS: tuple[str, ...] = ("scopes_requested", "requested_scopes", "requested")
_SUPPORTED_KEYS: tuple[str, ...] = ("scopes_supported", "supported_scopes")
_NEXT_STEP_KEYS: tuple[str, ...] = ("next_step", "nextStep", "hint")

_AUTHORIZED_VALUES = frozenset({"authorized", "authenticated", "ok", "valid"})
_UNAUTHORIZED_VALUES = frozenset({"unauthorized", "not authorized", "missing", "none", "required"})
_NOT_REQUIRED_VALUES = frozenset({"not_required", "not required", "n/a"})


# --- сборка аргументов (общая для клиента и подделки) ------------------------


def mcp_auth_args(name: str, scopes: Sequence[str] = (), no_scope: bool = False) -> list[str]:
    """Аргументы ``sbx mcp auth``: имя, области и отказ от областей ``--no-scope``."""
    args = ["mcp", "auth", name]
    for scope in scopes:
        args += ["--scope", scope]
    if no_scope:
        args.append("--no-scope")
    return args


def mcp_auth_status_args(name: str) -> list[str]:
    return ["mcp", "auth", "status", name, "--format", "json"]


def mcp_auth_remove_args(name: str) -> list[str]:
    return ["mcp", "auth", "rm", name, "--force"]


# --- толерантный разбор состояния ---------------------------------------------


def _normalize_status(value: object) -> str | None:
    """Значение поля статуса — к ``authorized``/``unauthorized``/``expired``/…; иначе ``None``."""
    if isinstance(value, bool):
        return "authorized" if value else "unauthorized"
    if not isinstance(value, str):
        return None
    text = " ".join(value.strip().lower().split())
    if not text:
        return None
    if text in _AUTHORIZED_VALUES:
        return "authorized"
    if text in _UNAUTHORIZED_VALUES:
        return "unauthorized"
    if text == "expired":
        return "expired"
    if text in _NOT_REQUIRED_VALUES:
        return "not_required"
    return "unknown"


def _parse_status(data: Mapping[str, Any]) -> str:
    """Статус по первому узнанному полю-кандидату; непонятные значения — ``unknown``."""
    for key in _STATUS_KEYS:
        normalized = _normalize_status(data.get(key))
        if normalized in ("authorized", "unauthorized", "expired", "not_required"):
            return normalized
    return "unknown"


def _scope_list(value: object) -> list[str]:
    """Области из массива строк или строки, разделённой запятыми и пробелами."""
    if isinstance(value, str):
        return [part for part in value.replace(",", " ").split() if part]
    if isinstance(value, (list, tuple)):
        return [item.strip() for item in value if isinstance(item, str) and item.strip()]
    return []


def _scopes_of(data: Mapping[str, Any], keys: tuple[str, ...]) -> list[str]:
    for key in keys:
        if key not in data:
            continue
        scopes = _scope_list(data.get(key))
        if scopes:
            return scopes
    return []


def _next_step(data: Mapping[str, Any]) -> str | None:
    for key in _NEXT_STEP_KEYS:
        value = data.get(key)
        if isinstance(value, str) and value.strip():
            return value
    return None


def parse_mcp_auth_status(text: str) -> dict[str, Any] | None:
    """Толерантный разбор ответа ``sbx mcp auth status NAME --format json``.

    Пустой вывод или пустой массив — ``None``: записей о сервере нет. Массив с
    элементом сводится к первому объекту. Результат — поля представления
    ``McpAuthStatusView``: ``status``, три набора областей и ``next_step``;
    ключи с токенами (``token``, ``access_token``, ``refresh_token``, ``secret``)
    не копируются — словарь собирается заново.
    """
    if not text.strip():
        return None
    payload = parse_json(text, what="mcp auth status", raw=text)
    if isinstance(payload, list):
        if not payload:
            return None
        payload = payload[0]
    if payload is None:
        return None
    if not isinstance(payload, Mapping):
        raise SbxError(
            "sbx.parse_failed",
            {"expected": "object", "got": type(payload).__name__, "what": "mcp auth status"},
            f"mcp auth status: expected a JSON object, got {type(payload).__name__}",
            raw=raw_fragment(text),
        )
    data: Mapping[str, Any] = payload
    return {
        "status": _parse_status(data),
        "scopes_granted": _scopes_of(data, _GRANTED_KEYS),
        "scopes_requested": _scopes_of(data, _REQUESTED_KEYS),
        "scopes_supported": _scopes_of(data, _SUPPORTED_KEYS),
        "next_step": _next_step(data),
    }


# --- общий протокол и примеси ------------------------------------------------


class McpOAuthApi(Protocol):
    """Команды авторизации MCP-серверов: их реализуют ``SbxClient`` и ``FakeSbx``."""

    def mcp_auth_status(
        self, name: str, *, on_output: OutputCallback | None = None
    ) -> dict[str, Any] | None: ...

    def mcp_auth_remove(self, name: str, *, on_output: OutputCallback | None = None) -> str: ...


class McpOAuthCommands:
    """Примесь настоящего клиента: состояние и удаление авторизации на ``_run``."""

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

    def mcp_auth_status(
        self, name: str, *, on_output: OutputCallback | None = None
    ) -> dict[str, Any] | None:
        args = mcp_auth_status_args(name)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "mcp auth status")
        return parse_mcp_auth_status(result.stdout)

    def mcp_auth_remove(self, name: str, *, on_output: OutputCallback | None = None) -> str:
        # Текстовая команда без машинного флага: итог — по коду выхода, текст
        # целиком отдаётся обработчику операции для журнала.
        del on_output
        args = mcp_auth_remove_args(name)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S)
        ensure_ok(result, args, "mcp auth rm")
        return "\n".join(part for part in (result.stdout, result.stderr) if part)


class McpOAuthFake:
    """Примесь подделки: статусы демо-серверов, удаление в демо недоступно."""

    #: Синтетические статусы демо-регистраций (список ведёт ``McpFake``).
    _DEMO_AUTH_STATUSES: ClassVar[dict[str, str]] = {
        "demo-remote": "unauthorized",
        "demo-fetch": "not_required",
        "demo-local": "not_required",
    }

    def mcp_auth_status(
        self, name: str, *, on_output: OutputCallback | None = None
    ) -> dict[str, Any] | None:
        del on_output
        status = self._DEMO_AUTH_STATUSES.get(name)
        return None if status is None else {"status": status}

    def mcp_auth_remove(self, name: str, *, on_output: OutputCallback | None = None) -> str:
        del on_output
        args = mcp_auth_remove_args(name)
        raise SbxError(
            "sbx.demo_no_record",
            {"args": cast(JsonValue, list(args))},
            f"fake sbx: removing mcp auth is unavailable in demo: {args}",
        )


__all__ = [
    "McpOAuthApi",
    "McpOAuthCommands",
    "McpOAuthFake",
    "mcp_auth_args",
    "mcp_auth_remove_args",
    "mcp_auth_status_args",
    "parse_mcp_auth_status",
]
