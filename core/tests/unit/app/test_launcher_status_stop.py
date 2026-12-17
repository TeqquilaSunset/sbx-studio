"""Модульные тесты :func:`status` и :func:`stop` — на подделке ядра.

Подделка: ``tools/checks/fake_core.py`` в корне репозитория; она пишет
файлы ``run/`` и отдаёт маршруты контракта.
"""

from __future__ import annotations

import contextlib
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import psutil  # type: ignore[import-untyped]

from sbx_studio.app import launcher

REPO_ROOT = Path(__file__).resolve().parents[4]
FAKE_CORE = REPO_ROOT / "tools" / "checks" / "fake_core.py"
CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def _spawn_fake_core(tmp_path: Path) -> subprocess.Popen[bytes]:
    """Подделка ядра с пропуском запуска и своим каталогом данных."""
    env = {**os.environ, "SBX_STUDIO_BOOTSTRAP": "status-stop-test-bootstrap-000000"}
    return subprocess.Popen(
        [sys.executable, str(FAKE_CORE), "serve", "--port", "0", f"--data-dir={tmp_path}"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        env=env,
        creationflags=CREATE_NO_WINDOW,
    )


def _wait_running(tmp_path: Path, timeout: float = 10.0) -> launcher.InstanceInfo:
    """Ждёт готовности подделки: файл экземпляра написан и порт отвечает."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        instance = launcher.read_instance(tmp_path)
        if instance is not None and launcher.is_port_responding(instance.port):
            return instance
        time.sleep(0.1)
    raise AssertionError("fake core did not become ready in time")


def _wait_exited(pid: int, timeout: float = 10.0) -> None:
    """Ждёт исчезновения процесса: после ответа на остановку ядро закрывает слушатель
    и завершается ещё несколько миллисекунд — на медленном компьютере конвейера
    процесс успевает быть живым сразу после ``launcher.stop``."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if not launcher.is_process_alive(pid):
            return
        time.sleep(0.05)
    raise AssertionError(f"process {pid} did not exit in time")


def _kill(pid: int) -> None:
    """Убирает дерево процессов: трамплин venv порождает реальный Python потомком.

    Процесс может уйти в любой момент — его останавливает сам тест через
    ``launcher.stop``; psutil тогда поднимает NoSuchProcess и при создании
    объекта, и позже, при первом обращении к свойству. Убирать нечего.
    """
    try:
        process = psutil.Process(pid)
        children = process.children(recursive=True)
    except psutil.NoSuchProcess:
        return
    for target in [*children, process]:
        with contextlib.suppress(psutil.NoSuchProcess):
            target.kill()
    psutil.wait_procs([*children, process], timeout=5)


def _cleanup(tmp_path: Path, *extra_pids: int) -> None:
    for pid in extra_pids:
        _kill(pid)
    instance = launcher.read_instance(tmp_path)
    if instance is not None:
        _kill(instance.pid)


def test_status_stopped_when_data_dir_empty(tmp_path: Path) -> None:
    """Нет файлов run/ — экземпляр остановлен, демо выключено."""
    result = launcher.status(data_dir=tmp_path)
    assert result.running is False
    assert result.pid is None
    assert result.port is None
    assert result.version is None
    assert result.demo is False


def test_status_running_reports_port_version_demo(tmp_path: Path) -> None:
    """Работающий экземпляр: порт и версия из run/, демо из settings.json."""
    process = _spawn_fake_core(tmp_path)
    try:
        instance = _wait_running(tmp_path)
        (tmp_path / "settings.json").write_text(
            json.dumps({"version": 1, "demo": True}), encoding="utf-8"
        )
        result = launcher.status(data_dir=tmp_path)
        assert result.running is True
        assert result.pid == instance.pid
        assert result.port == instance.port
        assert result.version == "0.1.0.dev0"
        assert result.demo is True
    finally:
        _kill(process.pid)


def test_status_ignores_dead_process(tmp_path: Path) -> None:
    """Файл экземпляра есть, но процесс мёртв — статус остановлен."""
    run_dir = tmp_path / "run"
    run_dir.mkdir(parents=True)
    stale = {"pid": 999_999_999, "port": 1, "startedAt": "", "version": "0.1.0.dev0"}
    (run_dir / "instance.json").write_text(json.dumps(stale), encoding="utf-8")
    result = launcher.status(data_dir=tmp_path)
    assert result.running is False


def test_stop_stops_running_instance(tmp_path: Path) -> None:
    """Остановка работающего ядра: 202, процесс завершился до таймаута."""
    process = _spawn_fake_core(tmp_path)
    try:
        _wait_running(tmp_path)
        result = launcher.stop(data_dir=tmp_path)
        assert result.running_before is True
        assert result.exit_requested is True
        assert result.stopped is True
        _wait_exited(process.pid)
        # Повторная остановка: экземпляра больше нет, ошибки нет.
        again = launcher.stop(data_dir=tmp_path)
        assert again.running_before is False
        assert again.stopped is False
    finally:
        _kill(process.pid)


def test_stop_ignores_record_with_dead_port(tmp_path: Path) -> None:
    """Процесс жив, но порт никто не слушает: запись не наша, пропуск не уходит.

    До правки такая запись считалась живым экземпляром: stop ждал полный
    таймаут и возвращал running_before=True.
    """
    run_dir = tmp_path / "run"
    run_dir.mkdir(parents=True)
    alive = {"pid": os.getpid(), "port": 1, "startedAt": "", "version": "0.1.0.dev0"}
    (run_dir / "instance.json").write_text(json.dumps(alive), encoding="utf-8")
    (run_dir / "bootstrap.token").write_text("token\n", encoding="utf-8")
    result = launcher.stop(data_dir=tmp_path, stop_timeout_s=0.5)
    assert result.running_before is False
    assert result.exit_requested is False
    assert result.stopped is False
