"""«Что если», подробности правила и профили управления (FR-NET-04, 09, 11, 12).

T-3.2.2 «Что если»: ``sbx policy check network|http --json [--sandbox ИМЯ] ЦЕЛЬ`` —
оценка тем же авторизатором демона, что применяет правила к песочнице; ответ
показывает результат, причину и идентификатор сработавшего правила (ссылка на
карточку правила). Проверка ничего не выполняет и состояния не меняет. CLI
выходит с кодом 1 при отказе — это результат, а не сбой; цель проверяется до
вызова: для ``http`` это адрес http(s), для ``network`` — имя хоста,
``host:port``, адрес или адрес URL (хост и порт вычленяются из URL).

T-3.2.3 Подробности правила: ``sbx policy inspect <идентификатор> --json`` — полный
набор полей правила, включая команду удаления для изменяемых и причину
«только чтение» для остальных; расширенные правила (``resource_type: http`` —
метод, путь, параметры) видны и удаляются (FR-NET-12, часть 0.2). Источник
правила — тот же вывод, что у списка правил (``network.rules.rule_source``).

T-3.2.5 Профили управления: ``sbx policy profile ls --json`` — профили удалённого
управления с пометкой источника; без удалённого управления список пуст. Форма
элемента живьём не записана — разбор толерантный, сверяется на стенде.
"""

from __future__ import annotations

import re
from typing import Literal, Protocol
from urllib.parse import urlsplit

from pydantic import Field

from sbx_studio.network.rules import IMMUTABLE_NOTE_CODE, rule_source
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import (
    PolicyCheckAnswer,
    PolicyInspectAnswer,
    PolicyRule,
)
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody

CheckKind = Literal["network", "http"]
CHECK_KINDS: tuple[str, ...] = ("network", "http")

CHECK_INVALID_CODE = "network.check_invalid"
CHECK_FAILED_CODE = "network.check_failed"
INSPECT_FAILED_CODE = "network.inspect_failed"
RULE_NOT_FOUND_CODE = "network.rule_not_found"
PROFILES_UNAVAILABLE_CODE = "network.profiles_unavailable"

#: Коды проверки запроса (400); правило не найдено — 404 (``network.rule_not_found``).
INSPECT_VALIDATION_CODES = frozenset({CHECK_INVALID_CODE})
INSPECT_NOT_FOUND_CODES = frozenset({RULE_NOT_FOUND_CODE})

#: Метод по умолчанию для проверки ``http`` (справка CLI: --method, GET по умолчанию).
DEFAULT_HTTP_METHOD = "GET"

#: Порты по умолчанию для схем http(s); прочим схемам нужен явный порт.
_DEFAULT_PORTS = {"http": 80, "https": 443}

#: Цель-URL: ``схема://``; прочее — имя хоста, ``host:port`` или адрес.
_URL_PREFIX = re.compile(r"^[a-zA-Z][a-zA-Z0-9+.-]*://")

#: Имя метода: буквы (CLI сам отвергнет неизвестный метод).
_METHOD_PATTERN = re.compile(r"^[A-Za-z]+$")

#: Причины отказа разбора цели (параметр ``reason`` кода ``network.check_invalid``).
REASON_EMPTY = "empty"
REASON_SCHEME = "scheme"
REASON_HOST = "host"
REASON_PORT = "port"
REASON_CHARS = "chars"
REASON_METHOD = "method"


class PolicyCheckBody(CamelModel):
    """Тело POST /network/check: что и в контексте какой песочницы проверить.

    ``target`` — имя хоста, ``host:port``, адрес или адрес URL; для ``http``
    обязателен URL, ``method`` по умолчанию ``GET``.
    """

    kind: CheckKind = "network"
    target: str = Field(min_length=1, max_length=2048)
    sandbox: str | None = Field(default=None, max_length=120)
    method: str | None = Field(default=None, max_length=16)
    protocol: Literal["tcp", "udp"] | None = None


class PolicyCheckView(CamelModel):
    """Результат проверки «что если»: разрешено ли, по какому правилу и почему."""

    kind: CheckKind
    allowed: bool
    action: str | None = None
    context: str | None = None
    deny_kind: str | None = None
    reason: str | None = None
    rule_id: str | None = None
    resource_type: str | None = None
    resource_value: str | None = None
    target: str
    method: str | None = None
    governance_active: bool | None = None


class RuleDetailView(CamelModel):
    """Подробности правила: все поля ``policy inspect`` и вывод источника как у списка."""

    id: str
    name: str | None = None
    policy_id: str | None = None
    policy_name: str | None = None
    scope: str | None = None
    applies_to: str | None = None
    resource_type: str | None = None
    decision: str | None = None
    resources: list[str] = Field(default_factory=list)
    origin: str | None = None
    layer: str | None = None
    status: str | None = None
    editable: bool = False
    sandbox_id: str | None = None
    source: str | None = None
    created_via: str | None = None
    actions: list[str] = Field(default_factory=list)
    remove_command: str | None = None
    note: str | None = None
    http_method: str | None = None
    http_path: str | None = None
    http_query: list[str] = Field(default_factory=list)


class ProfilePolicyView(CamelModel):
    """Политика в составе профиля управления с пометкой источника."""

    name: str
    origin: str | None = None
    layer: str | None = None
    decision: str | None = None
    resource_type: str | None = None


class PolicyProfileView(CamelModel):
    """Профиль управления: имя, выбран ли, можно ли менять, входящие политики."""

    name: str
    selected: bool = False
    editable: bool = False
    policies: list[ProfilePolicyView] = Field(default_factory=list)


class PolicyProfilesView(CamelModel):
    """Профили управления (FR-NET-11); без удалённого управления список пуст."""

    profiles: list[PolicyProfileView] = Field(default_factory=list)
    rules_unavailable: bool = False


class NetworkInspectControl(Protocol):
    """Стык службы проверки, подробностей и профилей."""

    def check(self, request: PolicyCheckBody) -> PolicyCheckView:
        """«Что если» (``policy check network|http --json``)."""

    def rule_detail(self, rule_id: str) -> RuleDetailView:
        """Подробности правила (``policy inspect --json``)."""

    def profiles(self) -> PolicyProfilesView:
        """Профили управления (``policy profile ls --json``)."""


class NetworkInspectService:
    """Служба проверки, подробностей и профилей; без клиента ``sbx`` — 503."""

    def __init__(self, *, client: SbxApi | None) -> None:
        self._client = client

    def check(self, request: PolicyCheckBody) -> PolicyCheckView:
        api = self._require_client()
        try:
            if request.kind == "http":
                target = _http_target(request.target)
                method = _http_method(request.method)
                protocol = None
            else:
                target = _network_target(request.target)
                method = request.method
                # TCP — умолчание CLI: флаг уходит только для UDP, чтобы аргументы
                # совпадали с записями чтений (демо отвечает по записям).
                protocol = request.protocol if request.protocol == "udp" else None
            try:
                answer = api.policy_check(
                    request.kind, target, sandbox=request.sandbox, method=method, protocol=protocol
                )
            except SbxError as error:
                raise _cli_failed(error, CHECK_FAILED_CODE, "policy check") from error
        except _InvalidTarget as invalid:
            # Цель проверяется до вызова CLI: тело запроса неверно (400).
            raise check_invalid(invalid.reason) from invalid
        return _check_view(request.kind, target, method, answer)

    def rule_detail(self, rule_id: str) -> RuleDetailView:
        api = self._require_client()
        try:
            answer = api.policy_inspect(rule_id)
        except SbxError as error:
            raise _cli_failed(error, INSPECT_FAILED_CODE, "policy inspect") from error
        rule = _selected_rule(answer, rule_id)
        if answer is None or rule is None:
            # CLI не нашёл ни правила, ни политики (код 1) или правило
            # не совпало с селектором — для карточки это «не найдено» (404).
            raise CodeError(
                ErrorBody(
                    code=RULE_NOT_FOUND_CODE,
                    params={"ruleId": rule_id},
                    technical=f"policy inspect: no rule {rule_id}",
                )
            )
        editable = bool(rule.editable)
        return RuleDetailView(
            id=rule.id or rule_id,
            name=rule.name or None,
            policy_id=rule.policy_id or None,
            policy_name=_policy_name(answer) or None,
            scope=rule.scope or None,
            applies_to=rule.applies_to or None,
            resource_type=rule.resource_type or None,
            decision=rule.decision or None,
            resources=list(rule.resources),
            origin=rule.origin or None,
            layer=rule.layer or None,
            status=rule.status or None,
            editable=editable,
            sandbox_id=rule.sandbox_id,
            # Источник — тот же вывод, что у списка правил песочницы.
            source=rule_source(rule),
            created_via=_created_via(rule),
            actions=list(rule.actions),
            remove_command=rule.remove_command,
            note=None if editable else IMMUTABLE_NOTE_CODE,
            http_method=rule.http_method,
            http_path=rule.http_path,
            http_query=list(rule.http_query),
        )

    def profiles(self) -> PolicyProfilesView:
        api = self._require_client()
        try:
            payload = api.policy_profiles()
        except SbxError as error:
            raise _cli_failed(error, PROFILES_UNAVAILABLE_CODE, "policy profile ls") from error
        return PolicyProfilesView(
            profiles=[
                PolicyProfileView(
                    name=profile.name,
                    selected=profile.selected,
                    editable=profile.editable,
                    policies=[
                        ProfilePolicyView(
                            name=entry.name,
                            origin=entry.origin or None,
                            layer=entry.layer or None,
                            decision=entry.decision or None,
                            resource_type=entry.resource_type or None,
                        )
                        for entry in profile.policies
                        if entry.name
                    ],
                )
                for profile in payload.profiles
                if profile.name
            ],
            rules_unavailable=payload.rules_unavailable,
        )

    def _require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client


# --- проверка цели -----------------------------------------------------------


class _InvalidTarget(Exception):
    """Цель не разбирается: причина — короткая метка для параметра ``reason``."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def check_invalid(reason: str) -> CodeError:
    """Ошибка проверки запроса: цель не разобрана (400)."""
    return CodeError(
        ErrorBody(
            code=CHECK_INVALID_CODE,
            params={"reason": reason},
            technical=f"check target is not parsable: {reason}",
        )
    )


def _http_target(raw: str) -> str:
    """Цель проверки ``http``: абсолютный адрес http(s), как его требует CLI."""
    target = raw.strip()
    if not target:
        raise _InvalidTarget(REASON_EMPTY)
    if not _URL_PREFIX.match(target):
        raise _InvalidTarget(REASON_SCHEME)
    _split_url(target)  # проверяет схему, хост и порт; сама цель уходит в CLI
    return target


def _http_method(raw: str | None) -> str | None:
    """Метод проверки ``http``: буквы; без явного метода флаг не передаётся.

    ``GET`` по умолчанию ставит сам CLI (и записывает метод в ответ), поэтому
    ``--method`` уходит в команду только при явном выборе: аргументы совпадают
    с записями демо-режима.
    """
    if raw is None:
        return None
    method = raw.strip().upper()
    if not _METHOD_PATTERN.match(method):
        raise _InvalidTarget(REASON_METHOD)
    return method or None


def _network_target(raw: str) -> str:
    """Цель проверки ``network``: имя хоста, ``host:port``, адрес или адрес URL.

    URL разрешён (справка CLI 0.57.0): хост и порт вычленяются — http(s) берёт
    порт по умолчанию, прочим схемам нужен явный порт; в CLI уходит форма
    ``host:port``.
    """
    target = raw.strip()
    if not target:
        raise _InvalidTarget(REASON_EMPTY)
    if _URL_PREFIX.match(target):
        return _host_from_url(target)
    _plain_target(target)
    return target


def _plain_target(target: str) -> None:
    """Проверка формы без схемы: хост, ``host:port``, адрес; порт — число."""
    forbidden = "/?#@\\"
    if any(char.isspace() for char in target) or any(char in forbidden for char in target):
        raise _InvalidTarget(REASON_CHARS)
    host, separator, port = target.rpartition(":")
    if separator and ":" not in host:
        # Форма ``host:port``; несколько двоеточий — адрес IPv6 без скобок.
        if not port.isdigit() or not 1 <= int(port) <= 65535:
            raise _InvalidTarget(REASON_PORT)
        if not host:
            raise _InvalidTarget(REASON_HOST)


def _url_parts(target: str) -> tuple[str, str, int | None]:
    """Схема, хост и порт URL; ошибка разбора — ``_InvalidTarget``."""
    parts = urlsplit(target)
    if not parts.hostname:
        raise _InvalidTarget(REASON_HOST)
    try:
        port = parts.port
    except ValueError as exc:
        raise _InvalidTarget(REASON_PORT) from exc
    return parts.scheme.lower(), parts.hostname, port


def _split_url(target: str) -> tuple[str, int | None]:
    """Хост и порт URL проверки ``http``; схема обязана быть http(s)."""
    scheme, hostname, port = _url_parts(target)
    if scheme not in _DEFAULT_PORTS:
        raise _InvalidTarget(REASON_SCHEME)
    return hostname, port


def _host_from_url(target: str) -> str:
    """Хост и порт из URL проверки ``network`` (справка CLI 0.57.0).

    HTTP(S)-URL используют порты по умолчанию; прочим схемам нужен явный
    порт — его отсутствие и есть причина отказа. URL даёт только хост и порт:
    проверяется доступ по сети, а не метод и путь.
    """
    scheme, hostname, port = _url_parts(target)
    if port is None:
        if scheme not in _DEFAULT_PORTS:
            raise _InvalidTarget(REASON_PORT)
        port = _DEFAULT_PORTS[scheme]
    if ":" in hostname:
        hostname = f"[{hostname}]"
    return f"{hostname}:{port}"


# --- маппинг ответа CLI ------------------------------------------------------


def _cli_failed(error: SbxError, code: str, what: str) -> CodeError:
    """Сбой вызова CLI — ошибка службы (503); причина и действие из справочника."""
    return CodeError(
        ErrorBody(
            code=code,
            params={"exitCode": error.exit_code},
            technical=error.body.technical or f"{what}: {error.body.code}",
            details=list(error.body.details),
            hints=list(error.body.hints),
            output=error.body.output,
        )
    )


def _selected_rule(answer: PolicyInspectAnswer | None, rule_id: str) -> PolicyRule | None:
    """Правило из ``rules[]`` ответа ``policy inspect`` по идентификатору."""
    if answer is None:
        return None
    return next((rule for rule in answer.rules if rule.id == rule_id), None)


def _policy_name(answer: PolicyInspectAnswer) -> str:
    """Имя политики ответа: у CLI имя и идентификатор совпадают."""
    return answer.policy_name or answer.policy_id


def _created_via(rule: PolicyRule) -> str | None:
    """``provenance.created_via`` правила; у неизменяемых по умолчанию его нет."""
    value = rule.provenance.get("created_via")
    return value if isinstance(value, str) else None


def _check_view(
    kind: CheckKind, requested: str, method: str | None, answer: PolicyCheckAnswer
) -> PolicyCheckView:
    """Ответ CLI — вид проверки; цель и метод — как у настоящего ответа."""
    fallback = method or (DEFAULT_HTTP_METHOD if kind == "http" else None)
    return PolicyCheckView(
        kind=kind,
        allowed=answer.allowed,
        action=answer.action or None,
        context=answer.context or None,
        deny_kind=answer.deny_kind,
        reason=answer.reason or None,
        rule_id=answer.rule,
        resource_type=answer.resource_type or None,
        resource_value=answer.resource_value or None,
        target=answer.target or requested,
        method=answer.method or fallback,
        governance_active=answer.governance_active,
    )


__all__ = [
    "CHECK_FAILED_CODE",
    "CHECK_INVALID_CODE",
    "CHECK_KINDS",
    "DEFAULT_HTTP_METHOD",
    "INSPECT_FAILED_CODE",
    "INSPECT_NOT_FOUND_CODES",
    "INSPECT_VALIDATION_CODES",
    "PROFILES_UNAVAILABLE_CODE",
    "RULE_NOT_FOUND_CODE",
    "CheckKind",
    "NetworkInspectControl",
    "NetworkInspectService",
    "PolicyCheckBody",
    "PolicyCheckView",
    "PolicyProfileView",
    "PolicyProfilesView",
    "ProfilePolicyView",
    "RuleDetailView",
]
