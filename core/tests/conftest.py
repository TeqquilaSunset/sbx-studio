"""Общая конфигурация тестов ядра."""

from __future__ import annotations

import pytest

from sbx_studio.sandboxes import ports as sandbox_ports


@pytest.fixture(autouse=True)
def _no_real_port_probes(monkeypatch: pytest.MonkeyPatch) -> None:
    """Проверка занятости порта хоста не ходит в сеть: что занято, задают сами тесты.

    Иначе исход теста зависел бы от того, что слушает порты на машине
    разработчика (например, работающая песочница на 4096).
    """
    monkeypatch.setattr(sandbox_ports, "port_in_use", lambda *args, **kwargs: False)
