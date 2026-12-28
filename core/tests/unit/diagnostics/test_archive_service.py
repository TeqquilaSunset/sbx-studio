"""Служба диагностического архива (T-3.6.7): план, проверка папки, сборка и сокрытие."""

from __future__ import annotations

import datetime
import json
import zipfile
from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio.diagnostics.archive import ArchiveEntryId, ArchiveService
from sbx_studio.diagnostics.health import HealthDeps, HealthService
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.diagnostics import DaemonStatus, SettingEntry
from sbx_studio.sbx.models import (
    ClientVersion,
    DiagnoseCheck,
    DiagnoseReport,
    DiagnoseSummary,
    ServerVersion,
    VersionInfo,
)
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

NOW = datetime.datetime(2026, 12, 19, 7, 0, 0, tzinfo=datetime.UTC)
HOME = "C:\\Users\\tester"


class _StubClient:
    """Заглушка SbxApi для архива: версии, diagnose, настройки и хвост журнала."""

    def __init__(self, *, running: bool = True) -> None:
        self.running = running

    def version(self, *, on_output: Any = None) -> VersionInfo:
        state = "running" if self.running else "stopped"
        return VersionInfo(
            client=ClientVersion(version="v0.57.0"),
            server=ServerVersion(state=state, version="v0.57.0"),
        )

    def daemon_status(self, *, on_output: Any = None) -> DaemonStatus:
        return DaemonStatus(raw="Status: running", state="running")

    def daemon_logs(self, limit: int = 100, *, on_output: Any = None) -> list[str]:
        return [f"daemon log line {number}" for number in range(1, min(limit, 50) + 1)]

    def diagnose(self, *, on_output: Any = None) -> DiagnoseReport:
        return DiagnoseReport(
            checks=[
                DiagnoseCheck(
                    id="daemon",
                    name="Daemon",
                    status="pass",
                    message="ok",
                    detail="",
                    hint="",
                )
            ],
            summary=DiagnoseSummary(**{"pass": 1, "warn": 0, "fail": 0, "skip": 0}),
        )

    def settings_list(self, *, on_output: Any = None) -> list[SettingEntry]:
        return [
            SettingEntry(key="proxy", value=f"http://vale:pw@host:3128/{HOME}", source="override"),
            SettingEntry(key="telemetry.disabled", value=True, source="default"),
        ]

    def cancel_active(self) -> int:
        return 0


def _harness(
    tmp_path: Path,
    client: _StubClient | None,
    *,
    monkeypatch: Any = None,
    downloads: Path | None = None,
    writable: Any = None,
    zip_writer: Any = None,
) -> tuple[ArchiveService, OperationEngine, Path]:
    if monkeypatch is not None:
        # Персона из окружения фиксирована: правила сокрытия читают переменные среды.
        monkeypatch.setenv("USERPROFILE", HOME)
        monkeypatch.setenv("USERNAME", "tester")
        monkeypatch.setenv("COMPUTERNAME", "TESTMACHINE")
        monkeypatch.setenv("USERDOMAIN", "TESTMACHINE")
    data_dir = tmp_path / "data"
    (data_dir / "logs").mkdir(parents=True, exist_ok=True)
    settings_payload = {"libraryPath": HOME + "\\lib", "demo": False}
    (data_dir / "settings.json").write_text(
        json.dumps(settings_payload, indent=2) + "\n", encoding="utf-8"
    )
    (data_dir / "logs" / "app.log").write_text(
        f"app log started at {HOME} for user tester\n", encoding="utf-8"
    )
    scrubber = SecretScrubber()
    engine = OperationEngine(
        EventBus(),
        OperationLogs(data_dir),
        OperationHistory(data_dir),
        scrubber,
    )
    settings = SettingsStore(data_dir / "settings.json")
    health = HealthService(
        HealthDeps(
            library=LibraryService(settings),
            data_dir=data_dir,
            client=cast(SbxApi | None, client),
            disk_usage=lambda _path: (100, 10, 50 * 1024**3),
            which=lambda _name: None,
        )
    )
    destination = downloads if downloads is not None else tmp_path / "downloads"
    destination.mkdir(parents=True, exist_ok=True)
    service = ArchiveService(
        client=cast(SbxApi | None, client),
        engine=engine,
        health=health,
        data_dir=data_dir,
        app_version="0.1.0.dev0",
        scrubber=scrubber,
        clock=lambda: NOW,
        downloads=lambda: destination,
        writable=writable if writable is not None else (lambda _path: True),
        zip_writer=zip_writer,
    )
    return service, engine, destination


async def _terminal(engine: OperationEngine, operation: Any) -> Any:
    return await engine.wait_terminal(operation.id, timeout=10.0)


# --- план ---------------------------------------------------------------------


def test_plan_with_running_daemon(tmp_path: Path) -> None:
    service, _engine, destination = _harness(tmp_path, _StubClient())
    plan = service.plan()
    by_id = {entry.id.value: entry for entry in plan.entries}
    assert set(by_id) == {
        "app_log",
        "app_settings",
        "doctor",
        "daemon_log",
        "diagnose",
        "sbx_settings",
        "environment",
    }
    for entry_id in ("app_log", "app_settings", "daemon_log", "diagnose", "sbx_settings"):
        assert by_id[entry_id].available is True, entry_id
    assert by_id["app_log"].size_bytes is not None and by_id["app_log"].size_bytes > 0
    assert plan.default_destination == str(destination)


def test_plan_without_client(tmp_path: Path) -> None:
    service, _engine, _destination = _harness(tmp_path, None)
    plan = service.plan()
    by_id = {entry.id.value: entry for entry in plan.entries}
    assert by_id["daemon_log"].available is False
    assert by_id["daemon_log"].reason == "system.no_sbx"
    assert by_id["diagnose"].reason == "system.no_sbx"
    assert by_id["sbx_settings"].reason == "system.no_sbx"
    assert by_id["environment"].available is True


def test_plan_with_stopped_daemon(tmp_path: Path) -> None:
    service, _engine, _destination = _harness(tmp_path, _StubClient(running=False))
    plan = service.plan()
    by_id = {entry.id.value: entry for entry in plan.entries}
    assert by_id["daemon_log"].available is False
    assert by_id["daemon_log"].reason == "daemon.not_running"


# --- проверка папки назначения ------------------------------------------------


@pytest.mark.parametrize(
    ("destination", "reason"),
    [
        ("relative/path", "not_absolute"),
        ("Z:\\definitely-missing-dir", "not_dir"),
        ("\\\\.\\pipe\\no", "not_dir"),
    ],
)
def test_submit_invalid_destination(tmp_path: Path, destination: str, reason: str) -> None:
    service, _engine, _downloads = _harness(tmp_path, _StubClient())
    with pytest.raises(CodeError) as exc:
        service.submit(destination, [ArchiveEntryId.ENVIRONMENT])
    assert exc.value.body.code == "archive.destination_invalid"
    assert exc.value.body.params.get("reason") == reason


def test_submit_unwritable_destination(tmp_path: Path) -> None:
    service, _engine, _downloads = _harness(tmp_path, _StubClient(), writable=lambda _p: False)
    with pytest.raises(CodeError) as exc:
        service.submit(str(tmp_path), [ArchiveEntryId.ENVIRONMENT])
    assert exc.value.body.params.get("reason") == "not_writable"


# --- сборка архива ------------------------------------------------------------


async def test_export_collects_redacts_and_writes(tmp_path: Path, monkeypatch: Any) -> None:
    service, engine, destination = _harness(tmp_path, _StubClient(), monkeypatch=monkeypatch)
    entries = [
        ArchiveEntryId.APP_LOG,
        ArchiveEntryId.APP_SETTINGS,
        ArchiveEntryId.DOCTOR,
        ArchiveEntryId.DAEMON_LOG,
        ArchiveEntryId.DIAGNOSE,
        ArchiveEntryId.SBX_SETTINGS,
        ArchiveEntryId.ENVIRONMENT,
    ]
    operation = service.submit(str(destination), entries)
    assert operation.type == "system.diagnostics_export"
    assert operation.title.code == "op.system.diagnostics_export"
    done = await _terminal(engine, operation)

    assert done.status.value == "succeeded"
    assert [step.id for step in done.steps] == ["collect", "redact", "write"]
    write = done.steps[2]
    path = Path(str(write.detail["path"]))
    assert path.parent == destination
    assert write.detail["sizeBytes"] == path.stat().st_size
    assert write.detail["files"] >= 8  # app.log, doctor, diagnosex2, settingsx2, manifest…
    assert path.name.startswith("sbx-studio-diagnostics-") and path.name.endswith(".zip")

    with zipfile.ZipFile(path) as archive:
        names = set(archive.namelist())
        expected = {
            "manifest.json",
            "app.log",
            "doctor.json",
            "diagnose.json",
            "diagnose.txt",
            "environment.json",
            "daemon.log",
            "sbx-settings.json",
        }
        assert expected <= names
        app_log = archive.read("app.log").decode("utf-8")
        sbx_settings = archive.read("sbx-settings.json").decode("utf-8")
        environment = archive.read("environment.json").decode("utf-8")
        manifest = archive.read("manifest.json").decode("utf-8")
    # Персональные данные не остались ни в одной части.
    assert HOME not in app_log
    assert HOME not in sbx_settings
    assert "tester" not in manifest.lower()
    assert "TESTMACHINE" not in environment
    assert "0.1.0.dev0" in environment
    # Шаг сокрытия показал счётчики замен.
    redact = done.steps[1]
    assert isinstance(redact.detail, dict)


async def test_export_masks_home_and_credentials(tmp_path: Path, monkeypatch: Any) -> None:
    service, engine, destination = _harness(tmp_path, _StubClient(), monkeypatch=monkeypatch)
    done = await _terminal(
        engine,
        service.submit(
            str(destination), [ArchiveEntryId.APP_SETTINGS, ArchiveEntryId.SBX_SETTINGS]
        ),
    )
    assert done.status.value == "succeeded"
    write = done.steps[2]
    path = Path(str(write.detail["path"]))
    with zipfile.ZipFile(path) as archive:
        settings_text = archive.read("app-settings.json").decode("utf-8")
        sbx_text = archive.read("sbx-settings.json").decode("utf-8")
    assert HOME not in settings_text
    assert "%USERPROFILE%" in settings_text
    # Пароль в адресе настройки proxy заменён маской, имя пользователя осталось.
    assert "••••••" in sbx_text
    assert "vale:" in sbx_text
    assert "pw@host" not in sbx_text
    # Шаг redact отчитался о заменах.
    detail = done.steps[1].detail
    assert int(detail.get("home", 0)) >= 1
    assert int(detail.get("credentials", 0)) >= 1


async def test_export_skips_unavailable_entries(tmp_path: Path) -> None:
    """Часть недоступна (нет клиента sbx) — пропускается, остальное собирается."""
    service, engine, destination = _harness(tmp_path, None)
    done = await _terminal(
        engine,
        service.submit(str(destination), [ArchiveEntryId.ENVIRONMENT, ArchiveEntryId.DIAGNOSE]),
    )
    assert done.status.value == "succeeded"
    write = done.steps[2]
    path = Path(str(write.detail["path"]))
    with zipfile.ZipFile(path) as archive:
        names = set(archive.namelist())
    assert "environment.json" in names
    assert "diagnose.json" not in names


async def test_export_unique_name_suffix(tmp_path: Path) -> None:
    """Существующее имя не перезаписывается: второй архив получает суффикс."""
    service, engine, destination = _harness(tmp_path, _StubClient())
    first = await _terminal(engine, service.submit(str(destination), [ArchiveEntryId.ENVIRONMENT]))
    second = await _terminal(engine, service.submit(str(destination), [ArchiveEntryId.ENVIRONMENT]))
    assert first.status.value == "succeeded" and second.status.value == "succeeded"
    name1 = Path(str(first.steps[2].detail["path"])).name
    name2 = Path(str(second.steps[2].detail["path"])).name
    assert name1 != name2
    assert name1.startswith("sbx-studio-diagnostics-20261219-070000")
    assert name2.startswith("sbx-studio-diagnostics-20261219-070000-1")


async def test_export_failure_removes_partial_file(tmp_path: Path) -> None:
    """Сбой записи: код archive.failed, недописанный файл не остаётся."""

    def broken_zip(path: Path, files: dict[str, str]) -> None:
        del files
        path.write_bytes(b"partial")
        raise OSError("disk full")

    service, engine, destination = _harness(tmp_path, _StubClient(), zip_writer=broken_zip)
    done = await _terminal(engine, service.submit(str(destination), [ArchiveEntryId.ENVIRONMENT]))
    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "archive.failed"
    assert done.error.params.get("reason") == "OSError"
    assert list(destination.iterdir()) == []


async def test_export_unhandled_failure_leaves_no_zip_or_temp(tmp_path: Path) -> None:
    """Необработанное исключение посреди записи: целевого и временного файла нет."""

    def crashing_zip(path: Path, files: dict[str, str]) -> None:
        del files
        path.write_bytes(b"partial")
        raise RuntimeError("unexpected write failure")

    service, engine, destination = _harness(tmp_path, _StubClient(), zip_writer=crashing_zip)
    done = await _terminal(engine, service.submit(str(destination), [ArchiveEntryId.ENVIRONMENT]))

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "op.failed"
    assert list(destination.iterdir()) == []


async def test_export_empty_result_fails(tmp_path: Path) -> None:
    """Все части недоступны: операция падает archive.failed."""
    data_dir = tmp_path / "data"
    service, engine, destination = _harness(tmp_path, None)
    # Файлы приложения не создавались: каталог данных пуст.
    (data_dir / "settings.json").unlink(missing_ok=True)
    (data_dir / "logs" / "app.log").unlink(missing_ok=True)
    done = await _terminal(engine, service.submit(str(destination), [ArchiveEntryId.APP_LOG]))
    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "archive.failed"
    assert done.error.params.get("reason") == "nothing_to_collect"
