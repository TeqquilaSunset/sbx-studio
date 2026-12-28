"""Журнал демона и диагностический архив: Authorization: Basic не покидает ядро (P2-22, P3)."""

from __future__ import annotations

import sys
import zipfile
from pathlib import Path
from typing import Any, cast

from fastapi import FastAPI
from fastapi.testclient import TestClient

from sbx_studio.api.diagnostics import build_diagnostics_router
from sbx_studio.diagnostics.archive import ArchiveEntryId, ArchiveService
from sbx_studio.diagnostics.daemon_logs import TOPIC_DAEMON_LOG, DaemonLogWatcher
from sbx_studio.diagnostics.health import HealthDeps, HealthService
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.platform.processes import ProcessRunner
from sbx_studio.sbx.client import SbxApi, SbxClient
from sbx_studio.shared.scrubber import MASK, SecretScrubber
from sbx_studio.store.settings import SettingsStore

BASIC_TOKEN = "dXNlcjpwYXNzd29yZA=="
SECRET_LINE = f"Authorization: Basic {BASIC_TOKEN}"


class _SecretLogsClient:
    """Подмена клиента: в журнале демона есть строка с паролем в Basic."""

    def daemon_logs(self, limit: int = 100, *, on_output: Any = None) -> list[str]:
        del limit, on_output
        return [SECRET_LINE, "plain line"]


def _health(tmp_path: Path, client: SbxApi, scrubber: SecretScrubber) -> HealthService:
    settings = SettingsStore(tmp_path / "settings.json")
    return HealthService(
        HealthDeps(
            library=LibraryService(settings),
            data_dir=tmp_path,
            client=client,
        ),
        scrubber=scrubber,
    )


def test_daemon_logs_http_answer_hides_basic_token(tmp_path: Path) -> None:
    service = _health(tmp_path, cast(SbxApi, _SecretLogsClient()), SecretScrubber())
    app = FastAPI()
    app.include_router(build_diagnostics_router(service), prefix="/api/v1")

    response = TestClient(app).get("/api/v1/system/daemon-logs")

    assert response.status_code == 200
    assert BASIC_TOKEN not in response.text
    assert f"Authorization: Basic {MASK}" in response.text


def test_daemon_log_events_hide_basic_token() -> None:
    received: list[tuple[str, Any]] = []
    watcher = DaemonLogWatcher(
        cast(SbxApi, _SecretLogsClient()),
        subscriber_count=lambda _topic: 0,
        publish=lambda kind, data: received.append((kind, data)),
        scrubber=SecretScrubber(),
    )

    watcher._on_output("stdout", SECRET_LINE)

    assert received == [
        (TOPIC_DAEMON_LOG, {"lines": [{"n": 1, "text": f"Authorization: Basic {MASK}"}]})
    ]
    assert BASIC_TOKEN not in str(received)


async def test_diagnostics_archive_hides_basic_token_from_daemon_log(tmp_path: Path) -> None:
    script = tmp_path / "fake_sbx.py"
    script.write_text(
        "import sys\n"
        "if sys.argv[1:3] == ['daemon', 'logs']:\n"
        f"    print('Authorization: Basic {BASIC_TOKEN}')\n"
        "    print('daemon line')\n"
        "    raise SystemExit(0)\n"
        "raise SystemExit(2)\n",
        encoding="utf-8",
    )
    scrubber = SecretScrubber()
    client = SbxClient(
        runner=ProcessRunner(scrubber=scrubber),
        executable=[sys.executable, str(script)],
    )
    path = await _export_daemon_log(tmp_path, client, scrubber)
    with zipfile.ZipFile(path) as archive:
        text = archive.read("daemon.log").decode("utf-8")
    assert BASIC_TOKEN not in text
    assert f"Authorization: Basic {MASK}" in text


async def test_diagnostics_archive_hides_basic_token_with_stub_client(tmp_path: Path) -> None:
    """Архив включает сокрытие заголовка и без фильтра в клиенте (подмена службы)."""
    scrubber = SecretScrubber()
    path = await _export_daemon_log(
        tmp_path,
        cast(SbxApi, _SecretLogsClient()),
        scrubber,
    )
    with zipfile.ZipFile(path) as archive:
        text = archive.read("daemon.log").decode("utf-8")
    assert BASIC_TOKEN not in text
    assert f"Authorization: Basic {MASK}" in text


async def _export_daemon_log(tmp_path: Path, client: SbxApi, scrubber: SecretScrubber) -> Path:
    data_dir = tmp_path / "data"
    data_dir.mkdir(exist_ok=True)
    destination = tmp_path / "downloads"
    destination.mkdir(exist_ok=True)
    engine = OperationEngine(
        EventBus(),
        OperationLogs(data_dir),
        OperationHistory(data_dir),
        scrubber,
    )
    service = ArchiveService(
        client=client,
        engine=engine,
        health=_health(tmp_path, client, scrubber),
        data_dir=data_dir,
        app_version="0.1.0.dev0",
        scrubber=scrubber,
        downloads=lambda: destination,
        writable=lambda _path: True,
    )
    operation = service.submit(str(destination), [ArchiveEntryId.DAEMON_LOG])
    done = await engine.wait_terminal(operation.id, timeout=10.0)
    assert done.status.value == "succeeded"
    return Path(str(done.steps[-1].detail["path"]))
