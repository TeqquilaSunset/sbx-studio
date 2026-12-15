"""Интерактивные сессии ``sbx`` в псевдотерминале — единственное место (4.5.9, 7.5).

``sbx login`` идёт в псевдотерминале (FR-ONB-04): только там CLI показывает
приглашение и реагирует на Ctrl+C (CH-03); обычные команды всегда идут со
стандартным вводом-каналом (7.5, правило 50). Ссылка входа узнаётся в
очищенном от VT-последовательностей выводе (первый ``https://…``).

Демо-режим (10.12, NFR-PKG-05): настоящего ``sbx`` нет вовсе —
``DemoPtySource`` проигрывает записанный транскрипт ``fixtures/sbx/pty/pty-login.json``
(в заморозке — ресурс пакета ``sbx_studio/demo_records/pty``); имена и коды
устройств в записи заменены заглушками. Транскрипт лежит в подкаталоге, чтобы
``RecordStore`` не читал его как запись команды (он перебирает ``*.json`` каталога).
"""

from __future__ import annotations

import json
import logging
import re
import threading
from collections.abc import Callable, Sequence
from importlib.resources import files as package_files
from importlib.resources.abc import Traversable
from pathlib import Path
from typing import Any, Protocol, cast

from sbx_studio.platform.processes import build_child_env
from sbx_studio.platform.pty import DEFAULT_COLS, DEFAULT_ROWS, PtySession

_logger = logging.getLogger(__name__)

#: Имя записи транскрипта входа (каталог записей, раздел 10.5.6).
LOGIN_TRANSCRIPT_NAME = "pty-login.json"

#: Подкаталог транскриптов внутри каталога записей: RecordStore берёт только верхний уровень.
LOGIN_TRANSCRIPT_DIR = "pty"

#: Последовательности VT: OSC с обоими терминаторами, CSI, короткие ESC (CH-03).
ANSI_RE = re.compile(
    r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)"
    r"|\x1b\[[0-?]*[ -/]*[@-~]"
    r"|\x1b[()][A-Za-z0-9]"
    r"|\x1b[@-_]"
)

#: Прочие управляющие символы (кроме CR/LF/TAB) — для построчного показа в интерфейсе.
CONTROL_RE = re.compile(r"[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]")

#: Ссылка входа в выводе ``sbx login`` (первая ``https://…``); управляющие
#: символы и пробелы ссылку заканчивают — вокруг неё бывает VT-мусор.
URL_RE = re.compile(r"https?://[^\x00-\x20\"'<>]{4,512}")

#: Предел хвоста-обрывка OSC на границе кусков чтения (CH-03).
MAX_INCOMPLETE_TAIL = 200

#: Незавершённая VT-последовательность на самом конце куска: OSC без терминатора,
#: CSI без финального байта, пара «ESC (» без символа, одиночный ESC (CH-03).
INCOMPLETE_TAIL_RE = re.compile(
    rf"(?:\x1b\][^\x07\x1b]{{0,{MAX_INCOMPLETE_TAIL}}}"
    r"|\x1b\[[0-?]{0,32}[ -/]{0,32}"
    r"|\x1b[()]"
    r"|\x1b)$"
)

#: Задержки проигрывания транскрипта: масштаб для тестов.
DEMO_DELAY_SCALE = 1.0


def strip_ansi(text: str) -> str:
    """Убирает VT-последовательности и прочие управляющие символы из куска вывода."""
    return CONTROL_RE.sub("", ANSI_RE.sub("", text))


class AnsiStripper:
    """Потоковый очиститель вывода: куски могут рвать последовательность посередине (CH-03).

    Незавершённая ESC-последовательность на границе куска откладывается и
    приклеивается к следующему куску — в интерфейс VT-мусор не попадает.
    Предел хвоста страхует от «вечного» ожидания мусорной последовательности.
    """

    def __init__(self) -> None:
        self._carry = ""

    def feed(self, chunk: str) -> str:
        text = self._carry + chunk
        match = INCOMPLETE_TAIL_RE.search(text)
        if match is not None:
            self._carry = match.group(0)
            text = text[: match.start()]
        else:
            self._carry = ""
        return strip_ansi(text)


def find_login_url(text: str) -> str | None:
    """Первая ссылка входа в выводе; ``None`` — ссылка ещё не появилась.

    Ссылку могло разорвать переносом строки терминала (CH-03, подводный камень 4):
    если в тексте без переводов строк кандидат длиннее — берётся он.
    """
    direct = URL_RE.search(text)
    direct_url = direct.group(0) if direct is not None else None
    joined = text.replace("\r", "").replace("\n", "")
    joined_match = URL_RE.search(joined)
    joined_url = joined_match.group(0) if joined_match is not None else None
    if joined_url is not None and (direct_url is None or len(joined_url) > len(direct_url)):
        return joined_url
    return direct_url


class LoginPty(Protocol):
    """Сессия входа из службы входа: писать, прерывать, менять размер, закрыть."""

    def write(self, text: str) -> None: ...

    def ctrl_c(self) -> None: ...

    def resize(self, rows: int, cols: int) -> None: ...

    def close(self) -> None: ...

    def is_alive(self) -> bool: ...

    def exit_code(self) -> int | None: ...


class LoginSource(Protocol):
    """Источник сессий входа: настоящий CLI или проигрывание записи (демо)."""

    def open(
        self,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> LoginPty: ...


class SbxLoginSource:
    """Открывает ``sbx login`` в псевдотерминале (режим WinPTY, 10.5.5).

    argv = префикс клиента + ``login``; окружение как у ``SbxClient``
    (наследование без ``SBX_STUDIO_*``, добавления TD-04). Вывод уходит
    подписчику очищенным от VT-последовательностей: интерфейс показывает
    построчный журнал, а не сырой VT-поток (4.5.9).
    """

    def __init__(
        self,
        *,
        executable: str | Sequence[str] = "sbx",
        env_extra: dict[str, str] | None = None,
        rows: int = DEFAULT_ROWS,
        cols: int = DEFAULT_COLS,
    ) -> None:
        self._executable = [executable] if isinstance(executable, str) else list(executable)
        self._env_extra = env_extra
        self._rows = rows
        self._cols = cols

    def login_args(self) -> list[str]:
        """Аргументы входа: префикс клиента и команда (для проверок и журнала)."""
        return [*self._executable, "login"]

    def open(
        self,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> LoginPty:
        """Запускает ``sbx login``; сбой запуска — кодированная ошибка pty.start_failed."""
        stripper = AnsiStripper()

        def forward(chunk: str) -> None:
            cleaned = stripper.feed(chunk)
            if cleaned:
                on_output(cleaned)

        return PtySession(
            [*self._executable, "login"],
            env=build_child_env(self._env_extra),
            rows=self._rows,
            cols=self._cols,
            on_output=forward,
            on_exit=on_exit,
        )


# --- демо-режим: проигрывание записи ----------------------------------------


def load_login_transcript() -> dict[str, Any]:
    """Транскрипт входа для демо-режима: ресурс пакета или каталог записей репозитория."""
    candidate: Traversable = (
        package_files("sbx_studio") / "demo_records" / LOGIN_TRANSCRIPT_DIR / LOGIN_TRANSCRIPT_NAME
    )
    if candidate.is_file():
        return _read_json(candidate)
    repo = (
        Path(__file__).resolve().parents[3]
        / "fixtures"
        / "sbx"
        / LOGIN_TRANSCRIPT_DIR
        / LOGIN_TRANSCRIPT_NAME
    )
    if not repo.is_file():
        raise FileNotFoundError(
            f"login transcript not found: {LOGIN_TRANSCRIPT_DIR}/{LOGIN_TRANSCRIPT_NAME}"
        )
    return _read_json(repo)


def _read_json(source: Traversable) -> dict[str, Any]:
    return cast(dict[str, Any], json.loads(source.read_text(encoding="utf-8")))


class DemoLoginPty:
    """Сессия-проигрыватель: строки записи с задержками, затем код выхода."""

    def __init__(
        self,
        lines: Sequence[dict[str, Any]],
        exit_code: int,
        *,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
        delay_scale: float = DEMO_DELAY_SCALE,
    ) -> None:
        self._lines = list(lines)
        self._exit_code: int | None = None
        self._target_exit_code = exit_code
        self._on_output = on_output
        self._on_exit = on_exit
        self._delay_scale = delay_scale
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._play, daemon=True, name="demo-login")
        self._thread.start()

    def _play(self) -> None:
        for line in self._lines:
            delay_ms = float(line.get("delayMs", 0)) * self._delay_scale
            if self._stop.wait(delay_ms / 1000):
                return  # закрытие или отмена: проигрывание остановлено
            # Пустая строка записи — разделитель экрана: доходит как перевод строки.
            text = str(line.get("text", ""))
            try:
                self._on_output(text + "\n")
            except Exception:  # наблюдатель не должен ронять проигрывание
                _logger.exception("demo login output observer failed")
        self._exit_code = self._target_exit_code
        try:
            self._on_exit(self._exit_code)
        except Exception:
            _logger.exception("demo login exit observer failed")

    def write(self, text: str) -> None:
        """Ввод в демо-сессии не предусмотрен: настоящий CLI отсутствует."""

    def ctrl_c(self) -> None:
        """Прерывание останавливает проигрывание; служба закрывает сессию сама."""
        self._stop.set()

    def resize(self, rows: int, cols: int) -> None:
        """Размер в демо-сессии не влияет ни на что."""

    def close(self) -> None:
        self._stop.set()
        self._thread.join(timeout=2.0)

    def is_alive(self) -> bool:
        return self._exit_code is None and self._thread.is_alive()

    def exit_code(self) -> int | None:
        return self._exit_code


class DemoPtySource:
    """Источник сессий входа демо-режима: настоящий ``sbx`` отсутствует (10.12)."""

    def __init__(
        self,
        *,
        transcript: dict[str, Any] | None = None,
        delay_scale: float = DEMO_DELAY_SCALE,
    ) -> None:
        self._transcript = transcript
        self._delay_scale = delay_scale

    def open(
        self,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> LoginPty:
        document = self._transcript if self._transcript is not None else load_login_transcript()
        lines = document.get("lines")
        if not isinstance(lines, list):  # pragma: no cover — проверено тестами записи
            raise ValueError("demo login transcript has no lines")
        exit_code = document.get("exitCode", 0)
        return DemoLoginPty(
            lines=[item for item in lines if isinstance(item, dict)],
            exit_code=int(exit_code) if isinstance(exit_code, (int, float)) else 0,
            on_output=on_output,
            on_exit=on_exit,
            delay_scale=self._delay_scale,
        )


__all__ = [
    "ANSI_RE",
    "LOGIN_TRANSCRIPT_NAME",
    "AnsiStripper",
    "DemoLoginPty",
    "DemoPtySource",
    "LoginPty",
    "LoginSource",
    "SbxLoginSource",
    "find_login_url",
    "load_login_transcript",
    "strip_ansi",
]
