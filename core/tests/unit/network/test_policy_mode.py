"""Режим глобальной политики: один разбор сообщения проверки для всех читателей."""

from __future__ import annotations

from sbx_studio.api.network_rules import global_policy_from_diagnose
from sbx_studio.diagnostics.policy_mode import policy_mode_from_message
from sbx_studio.sbx.models import DiagnoseCheck, DiagnoseReport


class _Health:
    """Заглушка службы здоровья: отчёт diagnose с одним сообщением проверки."""

    def __init__(self, message: str, *, status: str = "pass") -> None:
        self._report = DiagnoseReport(
            checks=[DiagnoseCheck(id="global-network-policy", status=status, message=message)]
        )

    def diagnose(self) -> DiagnoseReport:
        return self._report


def test_mode_from_initialized_message() -> None:
    assert policy_mode_from_message("initialized (deny-all)") == "deny-all"
    assert policy_mode_from_message("Global policy: initialized (BALANCED)") == "balanced"


def test_not_initialized_and_unknown() -> None:
    assert policy_mode_from_message("the global network policy is not initialized") == (
        "not_initialized"
    )
    assert policy_mode_from_message("allow-all policy") == "allow-all"
    assert policy_mode_from_message("") == "unknown"


def test_network_policy_view_uses_shared_reading() -> None:
    """Экран «Сеть» читает режим так же, как мастер: без политики — not_initialized."""
    view = global_policy_from_diagnose(_Health("initialized (deny-all)"))  # type: ignore[arg-type]
    assert view.mode == "deny-all"
    view = global_policy_from_diagnose(
        _Health("the global network policy is not initialized", status="warn")  # type: ignore[arg-type]
    )
    assert view.mode == "not_initialized"
    assert view.source == "diagnose"


def test_network_policy_view_unknown_for_foreign_text() -> None:
    view = global_policy_from_diagnose(_Health("something unrecognised"))  # type: ignore[arg-type]
    assert view.mode == "unknown"
