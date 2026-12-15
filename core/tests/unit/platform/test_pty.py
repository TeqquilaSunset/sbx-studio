"""Псевдотерминал (10.5.5): сессия cmd.exe — вывод, ввод с CR, размер, закрытие.

Реальные сессии запускаются только на Windows (pywinpty — зависимость
sys_platform == 'win32'); сценарии повторяют методику проверки CH-03.
"""

from __future__ import annotations

import os
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path

import psutil  # type: ignore[import-untyped]  # заглушек типов нет в зависимостях
import pytest

from sbx_studio.platform.pty import PtySession, cmd_session
from sbx_studio.shared.problems import CodeError

WAIT_TIMEOUT_S = 15.0
POLL_INTERVAL_S = 0.05


class Transcript:
    """Копит вывод сессии; ожидание подстроки с тайм-аутом (методика CH-03)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._parts: list[str] = []

    def append(self, chunk: str) -> None:
        with self._lock:
            self._parts.append(chunk)

    def text(self) -> str:
        with self._lock:
            return "".join(self._parts)

    def wait_for(self, needle: str, timeout: float = WAIT_TIMEOUT_S) -> bool:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if needle in self.text():
                return True
            time.sleep(POLL_INTERVAL_S)
        return False


def wait_until(predicate: Callable[[], bool], timeout: float = WAIT_TIMEOUT_S) -> bool:
    """Ждёт выполнения предиката; используется для завершения процессов."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(POLL_INTERVAL_S)
    return False


def test_cmd_session_echoes_input_and_runs_utf8(tmp_path: Path) -> None:
    """Сессия cmd.exe: вывод приходит, ввод с CR выполняется, chcp 65001 на месте."""
    transcript = Transcript()
    exited: list[int | None] = []

    session = cmd_session(cwd=str(tmp_path), on_output=transcript.append, on_exit=exited.append)

    try:
        # chcp 65001 пишется сразу после старта (ввод буферизуется cmd.exe — CH-03);
        # команда >nul, поэтому страницу запрашиваем отдельной командой.
        session.write("chcp\r")
        assert transcript.wait_for("65001")
        # Ввод команды — строкой, завершённой CR (10.5.5: одиночный \n не выполняет).
        session.write("echo PTY_MARK_1\r")
        assert transcript.wait_for("PTY_MARK_1")
        assert exited == []  # сессия ещё открыта: вывод не теряется и процесс жив
    finally:
        session.close()
    assert not session.is_alive()


def test_cmd_session_resize(tmp_path: Path) -> None:
    """После resize программа видит новый размер (методика CH-03, mode con)."""
    transcript = Transcript()
    session = cmd_session(cwd=str(tmp_path), on_output=transcript.append)
    try:
        session.write("chcp\r")
        assert transcript.wait_for("65001")
        session.resize(42, 132)
        session.write("mode con\r")
        assert transcript.wait_for("132")
    finally:
        session.close()


def test_exit_code_reported() -> None:
    """Завершившийся процесс даёт код выхода наблюдателю on_exit."""
    transcript = Transcript()
    exited: list[int | None] = []

    session = PtySession(
        [sys.executable, "-c", "print('PTY_BYE')"],
        on_output=transcript.append,
        on_exit=exited.append,
    )
    session.write("")  # пустой ввод безопасен
    assert wait_until(lambda: bool(exited)), "on_exit not called"
    assert exited[0] == 0
    assert session.exit_code() == 0
    assert transcript.wait_for("PTY_BYE")
    session.close()


def test_close_leaves_no_orphans(tmp_path: Path) -> None:
    """После close процесс сессии исчез из системы, поток чтения остановлен."""
    transcript = Transcript()
    session = cmd_session(cwd=str(tmp_path), on_output=transcript.append)
    try:
        session.write("chcp\r")
        assert transcript.wait_for("65001")
        pid = session.pid
    finally:
        session.close()

    assert wait_until(lambda: not psutil.pid_exists(pid)), f"orphan pid {pid} survived"
    names = {thread.name for thread in threading.enumerate()}
    assert "pty-reader" not in names
    assert "pty-exit-watch" not in names
    # Повторное закрытие безопасно.
    session.close()


def test_close_after_exit_is_safe() -> None:
    """Закрытие уже завершившейся сессии не бросает исключений и не теряет код."""
    exited: list[int | None] = []
    session = PtySession([sys.executable, "-c", "raise SystemExit(3)"], on_exit=exited.append)
    assert wait_until(lambda: bool(exited))
    assert session.exit_code() == 3
    session.close()
    assert session.exit_code() == 3


def test_long_cwd_rejected_with_code(tmp_path: Path) -> None:
    """Каталог длиннее 260 символов — кодированная ошибка, не падение spawn (CH-03)."""
    base = Path(tmp_path) / "long"
    # Строим путь ровно длиннее 260 символов вложенными сегментами.
    cwd = str(base)
    while len(cwd) <= 260:
        cwd = os.path.join(cwd, "segment-of-sixteen")
    os.makedirs(cwd, exist_ok=True)
    assert len(cwd) > 260
    assert len(str(Path(cwd))) > 260

    with pytest.raises(CodeError) as excinfo:
        cmd_session(cwd=cwd)
    assert excinfo.value.body.code == "pty.path_too_long"
    assert excinfo.value.body.params["limit"] == 260


def test_real_spawn_on_windows_smoke(tmp_path: Path) -> None:
    """Дым: сессия с кириллицей в cwd стартует и выполняет команду (CH-03, сценарий 4)."""
    if sys.platform != "win32":
        pytest.skip("pywinpty is Windows-only")
    ru_dir = tmp_path / "Проверка путей и пробелов"
    ru_dir.mkdir()
    transcript = Transcript()
    # Широкий экран: путь pytest длинный, узкий терминал переносит приглашение
    # посреди слова (CH-03, подводный камень 4) и проверка не видит подстроку.
    session = cmd_session(cwd=str(ru_dir), on_output=transcript.append, cols=220)
    try:
        session.write("echo %CD%\r")
        assert transcript.wait_for("Проверка путей и пробелов")
    finally:
        session.close()
