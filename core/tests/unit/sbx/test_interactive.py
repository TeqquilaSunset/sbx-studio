"""Интерактивный вход (FR-ONB-04): демо-транскрипт, распознавание ссылки, окружение.

Настоящий ``sbx`` из PATH не запускается: окружение проверяется пробой с
``sys.executable`` в псевдотерминале, демо — проигрыванием записи.
"""

from __future__ import annotations

import os
import sys
import threading
import time
from pathlib import Path

from sbx_studio.sbx.interactive import (
    AnsiStripper,
    DemoPtySource,
    SbxLoginSource,
    find_login_url,
    load_login_transcript,
)

WAIT_TIMEOUT_S = 15.0
POLL_INTERVAL_S = 0.05

FAST_SCALE = 0.001


class Transcript:
    """Копит вывод сессии с ожиданием подстроки (методика CH-03)."""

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


# --- распознавание ссылки ----------------------------------------------------


def test_find_login_url_first_link() -> None:
    """Первая ссылка https://… в выводе возвращается."""
    text = "  preamble\r\n  https://login.docker.com/activate?user_code=XXXX-XXXX\r\n  next"
    assert find_login_url(text) == "https://login.docker.com/activate?user_code=XXXX-XXXX"


def test_find_login_url_ignores_ansi_noise() -> None:
    """VT-последовательности вокруг ссылки не мешают."""
    text = "\x1b[0m\x1b[0K\r\n  https://login.docker.com/activate?user_code=XXXX-XXXX\x1b[0K\r\n"
    assert find_login_url(text) == "https://login.docker.com/activate?user_code=XXXX-XXXX"


def test_find_login_url_wrapped_line() -> None:
    """Ссылка, разорванная переносом строки терминала, всё равно находится (CH-03)."""
    text = "  https://login.docker.com/activate?user_code=XXXX-XX\r\nXX\r\n  code line"
    assert find_login_url(text) == "https://login.docker.com/activate?user_code=XXXX-XXXX"


def test_find_login_url_absent() -> None:
    assert find_login_url("no links here\r\nWaiting for authentication...") is None


# --- потоковый очиститель ----------------------------------------------------


def test_ansi_stripper_joins_chunk_boundaries() -> None:
    """Последовательность, разорванная границей куска, не оставляет мусора (CH-03)."""
    stripper = AnsiStripper()
    first = stripper.feed("hello \x1b[0")
    second = stripper.feed("Kworld \x1b]0;title\x07!")
    assert first + second == "hello world !"


def test_ansi_stripper_plain_text() -> None:
    stripper = AnsiStripper()
    assert stripper.feed("plain\r\ntext") == "plain\r\ntext"


# --- источник настоящего CLI: аргументы и окружение --------------------------


def test_sbx_login_source_args() -> None:
    assert SbxLoginSource().login_args() == ["sbx", "login"]
    assert SbxLoginSource(executable=["x", "y"]).login_args() == ["x", "y", "login"]


def test_sbx_login_source_env(tmp_path: Path) -> None:
    """Окружение как у SbxClient: SBX_NO_TELEMETRY, NO_COLOR, без SBX_STUDIO_* (TD-04)."""
    transcript = Transcript()
    exited: list[int | None] = []
    probe = (
        "import os;"
        "print('TEL=%s' % os.environ.get('SBX_NO_TELEMETRY'), flush=True);"
        "print('COLOR=%s' % os.environ.get('NO_COLOR'), flush=True);"
        "print('EXTRA=%s' % os.environ.get('PTY_PROBE_EXTRA'), flush=True);"
        "print('STUDIO=%s' % os.environ.get('SBX_STUDIO_LEAK', 'absent'), flush=True)"
    )
    monkey_env = {"PTY_PROBE_EXTRA": "value"}
    os.environ["SBX_STUDIO_LEAK"] = "leak"
    try:
        source = SbxLoginSource(executable=[sys.executable, "-c", probe], env_extra=monkey_env)
        handle = source.open(transcript.append, exited.append)
        try:
            assert transcript.wait_for("STUDIO=absent")
            assert transcript.wait_for("TEL=1")
            assert transcript.wait_for("COLOR=1")
            assert transcript.wait_for("EXTRA=value")
        finally:
            handle.close()
    finally:
        os.environ.pop("SBX_STUDIO_LEAK", None)


# --- демо-режим: проигрывание записи -----------------------------------------


def test_demo_source_plays_transcript_and_exits() -> None:
    """Строки записи уходят подписчику с задержками, в конце — код выхода."""
    document = {
        "exitCode": 0,
        "lines": [
            {"delayMs": 5, "text": "line one"},
            {"delayMs": 5, "text": "line two"},
        ],
    }
    transcript = Transcript()
    exited: list[int | None] = []
    source = DemoPtySource(transcript=document, delay_scale=FAST_SCALE)
    handle = source.open(transcript.append, exited.append)
    assert transcript.wait_for("line one")
    assert transcript.wait_for("line two\n")
    deadline = time.monotonic() + WAIT_TIMEOUT_S
    while exited == [] and time.monotonic() < deadline:
        time.sleep(POLL_INTERVAL_S)
    assert exited == [0]
    assert not handle.is_alive()
    assert handle.exit_code() == 0
    handle.close()


def test_demo_source_empty_line_is_delivered() -> None:
    """Пустая строка записи доходит как перевод строки (разделитель экрана)."""
    document = {
        "exitCode": 0,
        "lines": [{"delayMs": 0, "text": ""}, {"delayMs": 0, "text": "after"}],
    }
    transcript = Transcript()
    exited: list[int | None] = []
    source = DemoPtySource(transcript=document, delay_scale=FAST_SCALE)
    handle = source.open(transcript.append, exited.append)
    assert transcript.wait_for("\nafter\n")
    handle.close()


def test_demo_source_ctrl_c_stops_playback() -> None:
    """Прерывание останавливает проигрывание без сообщения о выходе."""
    document = {
        "exitCode": 0,
        "lines": [
            {"delayMs": 5, "text": "early"},
            {"delayMs": 60_000, "text": "never"},
        ],
    }
    transcript = Transcript()
    exited: list[int | None] = []
    source = DemoPtySource(transcript=document, delay_scale=FAST_SCALE)
    handle = source.open(transcript.append, exited.append)
    assert transcript.wait_for("early")
    handle.ctrl_c()
    handle.close()
    assert exited == []
    assert handle.exit_code() is None


def test_load_login_transcript_from_repo() -> None:
    """Запись в репозитории: строки есть, личных данных нет (заглушки вместо кодов)."""
    document = load_login_transcript()
    lines = document["lines"]
    assert isinstance(lines, list) and lines
    texts = [str(item.get("text", "")) for item in lines if isinstance(item, dict)]
    joined = "\n".join(texts)
    # Личные данные не попадают в запись: имя пользователя и коды — заглушки.
    assert "elponcho" not in joined
    assert "XXXX-XXXX" in joined
    assert find_login_url(joined) == "https://login.docker.com/activate?user_code=XXXX-XXXX"
    assert document["exitCode"] == 0
