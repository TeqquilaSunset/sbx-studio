"""Проверка virtualization без данных diagnose и собственный вызов гипервизора."""

from __future__ import annotations

import ctypes
import sys
from pathlib import Path
from typing import cast

from sbx_studio.diagnostics.health import HealthDeps, _Compute, check_virtualization
from sbx_studio.library.service import LibraryService
from sbx_studio.platform import virtualization
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import DiagnoseCheck, DiagnoseReport, DiagnoseSummary
from sbx_studio.store.settings import SettingsStore


def _ctx(
    tmp_path: Path,
    *,
    hypervisor: object | None,
    report: DiagnoseReport | None = None,
) -> _Compute:
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)

    class _Client:
        def diagnose(self) -> DiagnoseReport:
            assert report is not None
            return report

    deps = HealthDeps(
        library=library,
        data_dir=tmp_path,
        client=cast(SbxApi, _Client()) if report is not None else None,
        hypervisor=hypervisor,  # type: ignore[arg-type]
        disk_usage=lambda _path: (10, 1, 8),
        which=lambda _name: None,
    )
    return _Compute(deps, network=False)


def test_virtualization_without_diagnose_uses_hypervisor_source(tmp_path: Path) -> None:
    ok = check_virtualization(_ctx(tmp_path, hypervisor=lambda: True))
    assert ok.status == "ok"
    assert ok.detail.code == "health.detail.virtualization_ok"

    bad = check_virtualization(_ctx(tmp_path, hypervisor=lambda: False))
    assert bad.status == "fail"
    assert bad.action is not None
    assert bad.action.code == "health.action.enable_virtualization"

    unknown = check_virtualization(_ctx(tmp_path, hypervisor=lambda: None))
    assert unknown.status == "unknown"


def test_diagnose_data_still_wins_over_hypervisor_source(tmp_path: Path) -> None:
    report = DiagnoseReport(
        checks=[DiagnoseCheck(id="virtualization", status="fail", message="unsupported")],
        summary=DiagnoseSummary(),
    )
    result = check_virtualization(_ctx(tmp_path, hypervisor=lambda: True, report=report))
    assert result.status == "fail"
    assert result.diagnose_id == "virtualization"


def test_hypervisor_disabled_without_source(tmp_path: Path) -> None:
    result = check_virtualization(_ctx(tmp_path, hypervisor=None))
    assert result.status == "unknown"
    assert result.detail.code == "health.check.no_sbx"


def test_hypervisor_non_windows_is_none(monkeypatch: object) -> None:
    monkeypatch.setattr(sys, "platform", "linux")  # type: ignore[attr-defined]
    assert virtualization.hypervisor_present() is None


def test_hypervisor_uses_windows_helper(monkeypatch: object) -> None:
    monkeypatch.setattr(sys, "platform", "win32")  # type: ignore[attr-defined]
    monkeypatch.setattr(virtualization, "_windows_hypervisor_present", lambda: True)  # type: ignore[attr-defined]
    assert virtualization.hypervisor_present() is True
    monkeypatch.setattr(virtualization, "_windows_hypervisor_present", lambda: None)  # type: ignore[attr-defined]
    assert virtualization.hypervisor_present() is None


def test_hypervisor_missing_dll_is_none(monkeypatch: object) -> None:
    def _missing(*_args: object, **_kwargs: object) -> object:
        raise OSError("WinHvPlatform.dll not found")

    monkeypatch.setattr(ctypes, "WinDLL", _missing, raising=False)  # type: ignore[attr-defined]
    assert virtualization._windows_hypervisor_present() is None
