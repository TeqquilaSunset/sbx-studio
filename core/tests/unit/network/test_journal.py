"""Журнал отсечённых: окно, встроенный и пользовательский шум, hiddenCount."""

from __future__ import annotations

from sbx_studio.network.journal import (
    blocked_log,
    filter_policy_log,
    is_agent_noise,
    is_user_hidden,
)
from sbx_studio.sbx.models import PolicyLog, PolicyLogEntry


def entry(host: str, count: int, sandbox: str = "dotnet10") -> PolicyLogEntry:
    return PolicyLogEntry(
        sandbox_id=sandbox,
        host=host,
        proxy_type="https",
        rule="",
        reason="default-deny",
        count=count,
        first_seen="2026-12-16T10:00:00Z",
        last_seen="2026-12-16T10:05:00Z",
    )


def test_builtin_noise_detection() -> None:
    assert is_agent_noise("0.0.0.0") is True
    assert is_agent_noise("0.0.0.0:4096") is True
    assert is_agent_noise("0.0.0.1:4096") is False
    assert is_agent_noise("127.0.0.1:4096") is False


def test_user_hidden_with_and_without_port() -> None:
    assert is_user_hidden("api.example.com:443", ["api.example.com"]) is True
    assert is_user_hidden("api.example.com:443", ["api.example.com:443"]) is True
    assert is_user_hidden("api.example.com:443", ["API.EXAMPLE.COM"]) is True
    assert is_user_hidden("other.example.com:443", ["api.example.com"]) is False
    assert is_user_hidden("api.example.com.evil:443", ["api.example.com"]) is False


def test_noise_hidden_by_default_and_counted() -> None:
    log = PolicyLog(
        allowed=[entry("api.opencode.ai:443", 5)],
        blocked=[
            entry("example.com:443", 37),
            entry("0.0.0.0:4096", 9000),
            entry("0.0.0.0", 11),
            entry("noisy.example.com:443", 2),
        ],
    )

    view = filter_policy_log(log, ["noisy.example.com"])

    assert [item.host for item in view.blocked] == ["example.com:443"]
    assert [item.host for item in view.allowed] == ["api.opencode.ai:443"]
    assert view.hidden_count == 9000 + 11 + 2
    assert view.blocked[0].sandbox_id == "dotnet10"
    assert view.blocked[0].first_seen == "2026-12-16T10:00:00Z"


def test_show_hidden_returns_entries_and_keeps_count() -> None:
    log = PolicyLog(
        allowed=[],
        blocked=[entry("example.com:443", 1), entry("0.0.0.0:4096", 7)],
    )
    view = filter_policy_log(log, [], show_hidden=True)
    assert [item.host for item in view.blocked] == ["example.com:443", "0.0.0.0:4096"]
    assert view.hidden_count == 7


class _Client:
    def __init__(self, log: PolicyLog) -> None:
        self.log = log
        self.calls: list[tuple[str | None, int]] = []

    def policy_log_for(self, sandbox: str | None, limit: int) -> PolicyLog:
        self.calls.append((sandbox, limit))
        return self.log


def test_blocked_log_uses_sandbox_and_limit_window() -> None:
    client = _Client(PolicyLog(blocked=[entry("example.com:443", 2)]))
    view = blocked_log(client, "dotnet10", 50, ["quiet.example"])  # type: ignore[arg-type]
    assert client.calls == [("dotnet10", 50)]
    assert [item.host for item in view.blocked] == ["example.com:443"]
    assert view.hidden_count == 0
