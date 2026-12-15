"""Журнал отсечённых обращений и фильтр шума (FR-NET-05, FR-NET-06).

Записи — те же, что ``sbx policy log [ПЕСОЧНИЦА] --json --limit N`` для того же
окна. Шум скрывается по умолчанию: встроенный — обращения сервера агента к
адресу своей привязки (``0.0.0.0`` и ``0.0.0.0:<порт>``, 7.5 № 7), и
пользовательский — список ``hiddenHosts`` из настроек приложения. Скрытые
записи не показываются, пока не включён показ; ``hiddenCount`` — сколько
обращений скрыто (сумма ``count`` скрытых записей, как «скрыто шума» на SC-13).
"""

from __future__ import annotations

from collections.abc import Sequence

from sbx_studio.sbx.commands.policies import PoliciesApi
from sbx_studio.sbx.models import PolicyLog, PolicyLogEntry
from sbx_studio.shared.models import CamelModel

#: Адрес привязки сервера агента, обращения к которому — встроенный шум.
AGENT_BIND_HOST = "0.0.0.0"


class LogEntry(CamelModel):
    """Запись журнала в форме API (поля адаптера — camelCase)."""

    sandbox_id: str
    host: str
    proxy_type: str
    rule: str
    reason: str
    count: int
    first_seen: str
    last_seen: str


class PolicyLogView(CamelModel):
    """Журнал для экрана: разрешённые и отсечённые записи, число скрытых обращений."""

    allowed: list[LogEntry]
    blocked: list[LogEntry]
    hidden_count: int


def is_agent_noise(host: str) -> bool:
    """Обращение к адресу привязки агента: ``0.0.0.0`` или ``0.0.0.0:<порт>``."""
    return host == AGENT_BIND_HOST or host.startswith(f"{AGENT_BIND_HOST}:")


def is_user_hidden(host: str, hidden: Sequence[str]) -> bool:
    """Хост в пользовательском списке скрытых (без порта скрывает все порты)."""
    normalized = host.strip().lower()
    for item in hidden:
        key = item.strip().lower()
        if key and (normalized == key or normalized.startswith(f"{key}:")):
            return True
    return False


def is_hidden(host: str, hidden: Sequence[str]) -> bool:
    """Шум по умолчанию плюс пользовательский список скрытых хостов."""
    return is_agent_noise(host) or is_user_hidden(host, hidden)


def _entry_view(entry: PolicyLogEntry) -> LogEntry:
    return LogEntry(
        sandbox_id=entry.sandbox_id,
        host=entry.host,
        proxy_type=entry.proxy_type,
        rule=entry.rule,
        reason=entry.reason,
        count=entry.count,
        first_seen=entry.first_seen,
        last_seen=entry.last_seen,
    )


def filter_policy_log(
    log: PolicyLog,
    hidden: Sequence[str],
    *,
    show_hidden: bool = False,
) -> PolicyLogView:
    """Скрывает шум; ``hidden_count`` считает обращения скрытых записей."""
    hidden_count = 0

    def keep(entries: list[PolicyLogEntry]) -> list[LogEntry]:
        nonlocal hidden_count
        kept: list[LogEntry] = []
        for entry in entries:
            if is_hidden(entry.host, hidden):
                hidden_count += max(entry.count, 0)
                if show_hidden:
                    kept.append(_entry_view(entry))
            else:
                kept.append(_entry_view(entry))
        return kept

    allowed = keep(log.allowed)
    blocked = keep(log.blocked)
    return PolicyLogView(allowed=allowed, blocked=blocked, hidden_count=hidden_count)


def blocked_log(
    client: PoliciesApi,
    sandbox: str | None,
    limit: int,
    hidden: Sequence[str],
    *,
    show_hidden: bool = False,
) -> PolicyLogView:
    """Журнал отсечённых для песочницы (или всех) за окно из ``limit`` записей."""
    log = client.policy_log_for(sandbox, limit)
    return filter_policy_log(log, hidden, show_hidden=show_hidden)


__all__ = [
    "AGENT_BIND_HOST",
    "LogEntry",
    "PolicyLogView",
    "blocked_log",
    "filter_policy_log",
    "is_agent_noise",
    "is_hidden",
    "is_user_hidden",
]
