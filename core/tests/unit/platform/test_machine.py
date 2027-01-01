"""Возможности машины: процессоры и физическая память (T-3.14.13)."""

from __future__ import annotations

import os
import sys

import pytest

from sbx_studio.platform import machine


def test_cpu_count_is_not_negative() -> None:
    assert machine.cpu_count() >= 0


def test_posix_memory_bytes_formula() -> None:
    assert machine.posix_memory_bytes(4096, 1000) == 4_096_000
    assert machine.posix_memory_bytes(0, 1000) is None
    assert machine.posix_memory_bytes(4096, -1) is None


def test_total_memory_uses_sysconf_on_posix(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    values = {"SC_PAGE_SIZE": 4096, "SC_PHYS_PAGES": 4_000_000}
    monkeypatch.setattr(os, "sysconf", lambda name: values[name], raising=False)

    assert machine.total_memory_bytes() == 16_384_000_000


def test_total_memory_posix_failure_is_none(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "linux")

    def broken(name: str) -> int:
        raise ValueError(name)

    monkeypatch.setattr(os, "sysconf", broken, raising=False)

    assert machine.total_memory_bytes() is None


def test_total_memory_windows_branch_uses_status_ex(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(machine, "_windows_total_memory_bytes", lambda: 17_179_869_184)

    assert machine.total_memory_bytes() == 17_179_869_184

    monkeypatch.setattr(machine, "_windows_total_memory_bytes", lambda: None)
    assert machine.total_memory_bytes() is None


@pytest.mark.skipif(sys.platform != "win32", reason="проверяется только Windows")
def test_windows_memory_status_ex_reads_total_phys() -> None:
    total = machine._windows_total_memory_bytes()
    assert total is not None and total > 0


def test_total_memory_of_current_machine() -> None:
    value = machine.total_memory_bytes()
    assert value is None or value > 0
