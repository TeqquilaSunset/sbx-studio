"""Модульные тесты :func:`open_or_start` — на подделке ядра (стандартная библиотека).

Подделка: ``tools/checks/fake_core.py`` в корне репозитория; тесты запускают
её тем же способом, каким пусковая команда запускает настоящее ядро.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

import psutil  # type: ignore[import-untyped]
import pytest

from sbx_studio.app import launcher
from sbx_studio.store.atomic import atomic_write_bytes as real_atomic_write

REPO_ROOT = Path(__file__).resolve().parents[4]
FAKE_CORE = REPO_ROOT / "tools" / "checks" / "fake_core.py"
READY_TIMEOUT_S = 15.0
CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def _spawn_fake_core(tmp_path: Path, bootstrap: str) -> subprocess.Popen[bytes]:
    """Подделка ядра с собственным каталогом данных (файлы run/ пишет сама)."""
    env = {**os.environ, "SBX_STUDIO_BOOTSTRAP": bootstrap}
    return subprocess.Popen(
        [sys.executable, str(FAKE_CORE), "serve", "--port", "0", f"--data-dir={tmp_path}"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        env=env,
        creationflags=CREATE_NO_WINDOW,
    )


def _wait_instance_file(tmp_path: Path, timeout: float = 10.0) -> launcher.InstanceInfo:
    """Ждёт, пока подделка запишет run/instance.json."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        instance = launcher.read_instance(tmp_path)
        if instance is not None and launcher.is_port_responding(instance.port):
            return instance
        time.sleep(0.1)
    raise AssertionError("fake core did not write run/instance.json in time")


def _kill(pid: int) -> None:
    """Убирает дерево процессов даже при падении теста — без сирот.

    Дерево: интерпретатор из venv (трамплин uv) порождает реальный процесс
    Python потомком, поэтому одного pid мало.
    """
    try:
        process = psutil.Process(pid)
    except psutil.NoSuchProcess:
        return
    children = process.children(recursive=True)
    for child in children:
        child.kill()
    process.kill()
    psutil.wait_procs([*children, process], timeout=5)


def _cleanup(tmp_path: Path, *extra_pids: int) -> None:
    for pid in extra_pids:
        _kill(pid)
    instance = launcher.read_instance(tmp_path)
    if instance is not None:
        _kill(instance.pid)


def _fake_core_command() -> list[str]:
    return [sys.executable, str(FAKE_CORE)]


def test_open_or_start_spawns_core_and_opens_browser(tmp_path: Path) -> None:
    """Запуск отсоединённого ядра: строка готовности, адрес, файлы run/."""
    opened: list[str] = []
    try:
        result = launcher.open_or_start(
            data_dir=tmp_path,
            opener=opened.append,
            core_command=_fake_core_command(),
            ready_timeout_s=READY_TIMEOUT_S,
        )
        assert result.started is True
        assert result.pid is not None
        assert re.fullmatch(r"http://127\.0\.0\.1:\d+/#t=[A-Za-z0-9_-]{43}", result.url)
        assert len(opened) == 1 and opened[0] == result.url

        # Файлы контракта: instance.json и bootstrap.token.
        instance = launcher.read_instance(tmp_path)
        assert instance is not None
        assert instance.port == result.port
        token = (tmp_path / "run" / "bootstrap.token").read_text(encoding="utf-8").strip()
        assert len(token) >= 32
        # Пропуск запуска не попадает в адрес: адрес несёт билет.
        assert token not in result.url

        # Отсоединённое ядро живёт после завершения пусковой команды: процесс
        # уже отвязан (DETACHED_PROCESS), повторный вызов подключится к нему.
        second: list[str] = []
        connected = launcher.open_or_start(
            data_dir=tmp_path,
            opener=second.append,
            core_command=_fake_core_command(),
            ready_timeout_s=READY_TIMEOUT_S,
        )
        assert connected.started is False
        assert connected.port == result.port
        assert len(second) == 1
    finally:
        _cleanup(tmp_path)


def test_open_or_start_connects_to_running_instance(tmp_path: Path) -> None:
    """Работающий экземпляр: новый билет, запуска не происходит."""
    bootstrap = "test-bootstrap-" + "a" * 32
    process = _spawn_fake_core(tmp_path, bootstrap)
    opened: list[str] = []
    try:
        instance = _wait_instance_file(tmp_path)
        (tmp_path / "run" / "bootstrap.token").write_text(bootstrap + "\n", encoding="utf-8")
        result = launcher.open_or_start(data_dir=tmp_path, opener=opened.append)
        assert result.started is False
        assert result.port == instance.port
        # pid берётся из run/instance.json, а не у потомка-обёртки интерпретатора.
        assert result.pid == instance.pid
        assert len(opened) == 1
        ticket = result.url.split("#t=", 1)[1]
        assert ticket != bootstrap
    finally:
        _kill(process.pid)


def test_open_or_start_repeated_call_does_not_start_second_server(tmp_path: Path) -> None:
    """Приёмочный критерий T-1.9.2: повторный вызов не создаёт второй сервер."""
    opened_first: list[str] = []
    opened_second: list[str] = []
    try:
        first = launcher.open_or_start(
            data_dir=tmp_path,
            opener=opened_first.append,
            core_command=_fake_core_command(),
            ready_timeout_s=READY_TIMEOUT_S,
        )
        second = launcher.open_or_start(
            data_dir=tmp_path,
            opener=opened_second.append,
            core_command=_fake_core_command(),
            ready_timeout_s=READY_TIMEOUT_S,
        )
        assert first.started is True
        assert second.started is False
        assert second.port == first.port
    finally:
        _cleanup(tmp_path)


def test_open_or_start_ignores_stale_instance_file(tmp_path: Path) -> None:
    """Устаревшая запись (процесс мёртв) не мешает запустить новый экземпляр."""
    stale = {"pid": 999_999_999, "port": 1, "startedAt": "", "version": "0.0.0"}
    (tmp_path / "run").mkdir(parents=True)
    (tmp_path / "run" / "instance.json").write_text(json.dumps(stale), encoding="utf-8")
    opened: list[str] = []
    try:
        result = launcher.open_or_start(
            data_dir=tmp_path,
            opener=opened.append,
            core_command=_fake_core_command(),
            ready_timeout_s=READY_TIMEOUT_S,
        )
        assert result.started is True
        assert result.port != 1
    finally:
        _cleanup(tmp_path)


def test_open_or_start_raises_when_core_never_ready(tmp_path: Path) -> None:
    """Падающее ядро до готовности — LauncherError с хвостом журнала."""
    env_marker = os.environ.get("SBX_FAKE_CORE_CRASH")
    os.environ["SBX_FAKE_CORE_CRASH"] = "before-ready"
    try:
        with pytest.raises(launcher.LauncherError, match="core exited"):
            launcher.open_or_start(
                data_dir=tmp_path,
                opener=lambda url: None,
                core_command=_fake_core_command(),
                ready_timeout_s=READY_TIMEOUT_S,
            )
    finally:
        if env_marker is None:
            os.environ.pop("SBX_FAKE_CORE_CRASH", None)
        else:
            os.environ["SBX_FAKE_CORE_CRASH"] = env_marker


def test_open_or_start_kills_core_when_never_ready(tmp_path: Path) -> None:
    """Ядро, не сообщившее готовность, завершается: пусковая команда не оставляет сирот."""
    with pytest.raises(launcher.LauncherError, match="did not report ready"):
        launcher.open_or_start(
            data_dir=tmp_path,
            opener=lambda url: None,
            core_command=[sys.executable, "-c", "import time; time.sleep(60)"],
            ready_timeout_s=1.0,
        )
    time.sleep(0.3)
    sleepers = [
        proc.info["pid"]
        for proc in psutil.process_iter(["pid", "cmdline"])
        if proc.info["cmdline"] and "time.sleep(60)" in " ".join(proc.info["cmdline"])
    ]
    assert sleepers == []


def test_default_core_command_runs_cli_module_in_development() -> None:
    """В обычном окружении ядро запускается модулем cli."""
    assert launcher._default_core_command() == [sys.executable, "-m", "sbx_studio.cli"]


def test_default_core_command_without_module_in_frozen_build(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """В заморозке `sys.executable` — сам sbx-studio-core.exe: `-m` даёт код 2.

    Дефект из ревью: команда `[exe, -m, sbx_studio.cli, serve, ...]` попадала
    в argparse замороженной точки входа. serve дописывает _spawn_core_detached.
    """
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    assert launcher._default_core_command() == [sys.executable]


def test_open_or_start_writes_bootstrap_token_atomically(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Пропуск запуска пишется через atomic_write_bytes, как у ядра (NFR-REL-02)."""
    written: list[Path] = []

    def spy(path: Path, data: bytes) -> None:
        written.append(path)
        real_atomic_write(path, data)

    monkeypatch.setattr(launcher, "atomic_write_bytes", spy)
    opened: list[str] = []
    try:
        launcher.open_or_start(
            data_dir=tmp_path,
            opener=opened.append,
            core_command=_fake_core_command(),
            ready_timeout_s=READY_TIMEOUT_S,
        )
    finally:
        _cleanup(tmp_path)
    token_writes = [path for path in written if path.name == "bootstrap.token"]
    assert token_writes == [tmp_path / "run" / "bootstrap.token"]
    token = (tmp_path / "run" / "bootstrap.token").read_text(encoding="ascii").strip()
    assert len(token) >= 32
