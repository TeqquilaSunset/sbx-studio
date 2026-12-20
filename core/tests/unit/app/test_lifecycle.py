"""Служба ядра: готовность, instance.json, одиночный экземпляр, остановка, родитель.

Проверяется настоящий запуск на свободном порту петлевого интерфейса (10.3.2).
"""

from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import threading
import time
import types
from collections.abc import Callable
from pathlib import Path
from typing import Any, ClassVar, cast

import httpx
import psutil  # type: ignore[import-untyped]  # заглушек типов нет в зависимостях
import pytest

from sbx_studio import __version__
from sbx_studio.app import lifecycle
from sbx_studio.app.config import BOOTSTRAP_ENV, AppConfig
from sbx_studio.app.launcher import request_ticket
from sbx_studio.app.lifecycle import EXIT_ALREADY_RUNNING, serve
from sbx_studio.store.settings import Settings, SettingsStore

BOOTSTRAP = "b" * 43
READY_TIMEOUT_SEC = 15.0


def _free_port() -> int:
    # Порт для проверки настройки server_port: занимает и тут же освобождает.
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    port = int(sock.getsockname()[1])
    sock.close()
    return port


def _wait_file(path: Path, timeout: float = READY_TIMEOUT_SEC) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if path.exists():
            return
        time.sleep(0.05)
    raise AssertionError(f"{path} did not appear in {timeout} seconds")


def _stop_core(port: int, bootstrap: str = BOOTSTRAP) -> None:
    # Остановка через точку /api/v1/system/exit: пропуск, билет, cookie, выход.
    headers = {"X-Sbx-Studio": "1", "X-Sbx-Studio-Bootstrap": bootstrap}
    with httpx.Client(base_url=f"http://127.0.0.1:{port}", timeout=5.0) as client:
        ticket = client.post("/api/v1/auth/tickets", headers=headers).json()["ticket"]
        session = client.post(
            "/api/v1/auth/session", json={"ticket": ticket}, headers={"X-Sbx-Studio": "1"}
        )
        assert session.status_code == 204
        exit_response = client.post("/api/v1/system/exit", headers=headers)
        assert exit_response.status_code == 202


def _run_serve(config: AppConfig, ready: dict[str, Any], ready_event: threading.Event) -> int:
    def emit(payload: dict[str, Any]) -> None:
        ready.update(payload)
        ready_event.set()

    return serve(config, emit_ready=emit)


def test_ready_line_instance_file_and_exit(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(BOOTSTRAP_ENV, BOOTSTRAP)
    config = AppConfig.create(data_dir=tmp_path)

    ready: dict[str, Any] = {}
    ready_event = threading.Event()
    result: dict[str, int] = {}
    thread = threading.Thread(
        daemon=True,
        target=lambda: result.update(code=_run_serve(config, ready, ready_event)),
        name="sbx-serve",
    )
    thread.start()
    try:
        assert ready_event.wait(READY_TIMEOUT_SEC), "ready line never appeared"

        # Строка готовности по 10.3.2: ровно перечисленные поля.
        assert ready["event"] == "ready"
        assert ready["version"] == __version__
        assert ready["pid"] == os.getpid()
        assert isinstance(ready["port"], int) and ready["port"] > 0
        assert isinstance(ready["ticket"], str) and len(ready["ticket"]) == 43
        assert ready["ticketTtlSec"] == 60
        assert ready["demo"] is False

        instance_file = tmp_path / "run" / "instance.json"
        _wait_file(instance_file)
        info = json.loads(instance_file.read_text(encoding="utf-8"))
        assert info["pid"] == os.getpid()
        assert info["port"] == ready["port"]
        assert info["version"] == __version__
        assert info["startedAt"].endswith("Z")

        # Порт слушается только на 127.0.0.1 (NFR-SEC-01).
        with socket.create_connection(("127.0.0.1", int(ready["port"])), timeout=2):
            pass
    finally:
        _stop_core(int(ready["port"]))
        thread.join(READY_TIMEOUT_SEC)

    assert not thread.is_alive()
    assert result["code"] == 0
    # Файл instance.json убран при выходе (10.3.2).
    assert not (tmp_path / "run" / "instance.json").exists()


def test_second_instance_rejected(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(BOOTSTRAP_ENV, BOOTSTRAP)
    config = AppConfig.create(data_dir=tmp_path)

    ready_event = threading.Event()
    ready: dict[str, Any] = {}
    result: dict[str, int] = {}
    thread = threading.Thread(
        daemon=True, target=lambda: result.update(code=_run_serve(config, ready, ready_event))
    )
    thread.start()
    try:
        assert ready_event.wait(READY_TIMEOUT_SEC)
        # Второй экземпляр с тем же каталогом данных отклоняется кодом «уже запущено».
        second_code = serve(AppConfig.create(data_dir=tmp_path), emit_ready=lambda payload: None)
        assert second_code == EXIT_ALREADY_RUNNING
    finally:
        _stop_core(int(ready["port"]))
        thread.join(READY_TIMEOUT_SEC)
    assert result["code"] == 0


def test_settings_port_applied_when_arg_is_zero(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(BOOTSTRAP_ENV, BOOTSTRAP)
    port = _free_port()
    # Настройка server_port применяется при следующем запуске (5.4, FR-APP-04).
    store = SettingsStore(tmp_path / "settings.json")
    store.replace(Settings(server_port=port))
    config = AppConfig.create(data_dir=tmp_path)
    assert config.port == 0

    ready_event = threading.Event()
    ready: dict[str, Any] = {}
    result: dict[str, int] = {}
    thread = threading.Thread(
        daemon=True, target=lambda: result.update(code=_run_serve(config, ready, ready_event))
    )
    thread.start()
    try:
        assert ready_event.wait(READY_TIMEOUT_SEC)
        assert ready["port"] == port
    finally:
        _stop_core(port)
        thread.join(READY_TIMEOUT_SEC)
    assert result["code"] == 0


def test_core_stops_when_parent_dies(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(BOOTSTRAP_ENV, BOOTSTRAP)
    # Родитель — настоящий процесс: его исчезновение останавливает ядро (10.3.4).
    parent = subprocess.Popen(
        [sys.executable, "-c", "import time; time.sleep(60)"],
    )
    config = AppConfig.create(data_dir=tmp_path, parent_pid=parent.pid)

    ready_event = threading.Event()
    ready: dict[str, Any] = {}
    result: dict[str, int] = {}
    thread = threading.Thread(
        daemon=True,
        target=lambda: result.update(code=serve(config, emit_ready=_capture(ready, ready_event))),
        kwargs={},
        name="sbx-serve-parent",
    )
    thread.start()
    try:
        assert ready_event.wait(READY_TIMEOUT_SEC)
        parent.terminate()
        parent.wait(5)
    finally:
        if parent.poll() is None:  # на случай ошибки теста до terminate
            parent.terminate()
        thread.join(READY_TIMEOUT_SEC)
    assert not thread.is_alive()
    assert result["code"] == 0
    assert not (tmp_path / "run" / "instance.json").exists()


def _capture(
    ready: dict[str, Any], ready_event: threading.Event
) -> Callable[[dict[str, Any]], None]:
    def emit(payload: dict[str, object]) -> None:
        ready.update(payload)
        ready_event.set()

    return emit


def test_demo_flag_reaches_ready_line(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(BOOTSTRAP_ENV, BOOTSTRAP)
    config = AppConfig.create(data_dir=tmp_path, demo=True)

    ready_event = threading.Event()
    ready: dict[str, Any] = {}
    result: dict[str, int] = {}
    thread = threading.Thread(
        daemon=True, target=lambda: result.update(code=_run_serve(config, ready, ready_event))
    )
    thread.start()
    try:
        assert ready_event.wait(READY_TIMEOUT_SEC)
        assert ready["demo"] is True
    finally:
        _stop_core(int(ready["port"]))
        thread.join(READY_TIMEOUT_SEC)
    assert result["code"] == 0


def test_bootstrap_file_created_when_env_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv(BOOTSTRAP_ENV, raising=False)
    config = AppConfig.create(data_dir=tmp_path)

    ready_event = threading.Event()
    ready: dict[str, Any] = {}
    result: dict[str, int] = {}
    thread = threading.Thread(
        daemon=True, target=lambda: result.update(code=_run_serve(config, ready, ready_event))
    )
    thread.start()
    token = ""
    try:
        assert ready_event.wait(READY_TIMEOUT_SEC)
        # Файл пропуска создан ядром и содержит 256 бит base64url.
        token_file = tmp_path / "run" / "bootstrap.token"
        token = token_file.read_text(encoding="ascii").strip()
        assert len(token) == 43
        # Повторный запуск с тем же каталогом использует прежний пропуск.
        config2 = AppConfig.create(data_dir=tmp_path)
        assert config2.bootstrap_source == "file"
    finally:
        _stop_core(int(ready["port"]), bootstrap=token)
        thread.join(READY_TIMEOUT_SEC)
    assert result["code"] == 0


def test_bootstrap_from_env_is_written_to_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Пропуск из переменной окружения попадает в `run/bootstrap.token` (10.3.3).

    Дефект из ревью: оболочка передаёт пропуск только переменной, файл не
    обновлялся — `stop` и повторное подключение читали устаревший пропуск.
    """
    # Устаревший пропуск прошлой сессии: ядро обязан перезаписать его значением
    # из переменной, чтобы файл и переменная совпадали.
    run_dir = tmp_path / "run"
    run_dir.mkdir(parents=True)
    (run_dir / "bootstrap.token").write_text("a" * 43 + "\n", encoding="ascii")
    monkeypatch.setenv(BOOTSTRAP_ENV, BOOTSTRAP)
    config = AppConfig.create(data_dir=tmp_path)

    ready_event = threading.Event()
    ready: dict[str, Any] = {}
    result: dict[str, int] = {}
    thread = threading.Thread(
        daemon=True, target=lambda: result.update(code=_run_serve(config, ready, ready_event))
    )
    thread.start()
    try:
        assert ready_event.wait(READY_TIMEOUT_SEC)
        token_file = tmp_path / "run" / "bootstrap.token"
        assert token_file.read_text(encoding="ascii").strip() == BOOTSTRAP
        # Пусковая команда подключается по файлу: билет выдаётся без 401.
        ticket = request_ticket(int(ready["port"]), BOOTSTRAP)
        assert len(ticket) == 43
    finally:
        _stop_core(int(ready["port"]), bootstrap=BOOTSTRAP)
        thread.join(READY_TIMEOUT_SEC)
    assert result["code"] == 0


# --- слежение за родителем при переиспользовании идентификатора (10.3.4) ---


class _FakeProcess:
    """Подмена psutil.Process: время создания процесса берётся из словаря."""

    create_times: ClassVar[dict[int, float]] = {}
    gone: ClassVar[set[int]] = set()

    def __init__(self, pid: int) -> None:
        if pid in self.gone:
            raise psutil.NoSuchProcess(pid)
        self._pid = pid

    def create_time(self) -> float:
        return self.create_times[self._pid]


def test_watch_parent_stops_when_pid_is_reused(monkeypatch: pytest.MonkeyPatch) -> None:
    """Переиспользованный PID (другое время создания) останавливает ядро.

    Дефект из ревью: слежение шло только по существованию идентификатора,
    при его переиспользовании ядро не остановилось бы никогда.
    """
    _FakeProcess.create_times = {777: 1000.0}
    _FakeProcess.gone = set()
    monkeypatch.setattr(psutil, "Process", _FakeProcess)
    server = cast(Any, types.SimpleNamespace(should_exit=False))
    stop = threading.Event()
    watcher = threading.Thread(
        target=lifecycle._watch_parent,
        args=(777, 0.02, server, stop),
        name="test-parent-watch",
        daemon=True,
    )
    watcher.start()
    time.sleep(0.1)
    assert server.should_exit is False

    # Идентификатор занят другим процессом: время создания изменилось.
    _FakeProcess.create_times[777] = 2000.0
    watcher.join(2.0)
    assert not watcher.is_alive()
    assert server.should_exit is True


def test_watch_parent_stops_when_process_is_gone(monkeypatch: pytest.MonkeyPatch) -> None:
    _FakeProcess.create_times = {888: 1000.0}
    _FakeProcess.gone = set()
    monkeypatch.setattr(psutil, "Process", _FakeProcess)
    server = cast(Any, types.SimpleNamespace(should_exit=False))
    stop = threading.Event()
    watcher = threading.Thread(
        target=lifecycle._watch_parent,
        args=(888, 0.02, server, stop),
        name="test-parent-watch-gone",
        daemon=True,
    )
    watcher.start()
    time.sleep(0.1)
    assert server.should_exit is False

    _FakeProcess.gone.add(888)
    watcher.join(2.0)
    assert not watcher.is_alive()
    assert server.should_exit is True
    stop.set()


def test_watch_parent_stops_immediately_for_dead_pid(monkeypatch: pytest.MonkeyPatch) -> None:
    """Родитель мёртв ещё при старте слежения — ядро останавливается сразу."""
    _FakeProcess.create_times = {}
    _FakeProcess.gone = {999}
    monkeypatch.setattr(psutil, "Process", _FakeProcess)
    server = cast(Any, types.SimpleNamespace(should_exit=False))
    stop = threading.Event()
    lifecycle._watch_parent(999, 0.02, server, stop)
    assert server.should_exit is True
