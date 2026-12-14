"""Общие средства для сценариев проверки CH-03 (pywinpty + стандартная библиотека)."""

from __future__ import annotations

import os
import re
import threading
import time

import winpty
from winpty import PtyProcess

# CSI, OSC (с обоими терминаторами — BEL и ST) и короткие ESC-последовательности.
ANSI_RE = re.compile(
    r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)"
    r"|\x1b\[[0-?]*[ -/]*[@-~]"
    r"|\x1b[()][A-Za-z0-9]"
    r"|\x1b[@-_]"
)

def strip_ansi(text: str) -> str:
    """Убрать управляющие последовательности VT из потока."""
    return ANSI_RE.sub("", text)


def count_ansi(text: str) -> int:
    """Число управляющих последовательностей VT в потоке."""
    return len(ANSI_RE.findall(text))


def redact(text: str) -> str:
    """Заменить домашний каталог пользователя на C:\\Users\\User."""
    profile = os.environ.get("USERPROFILE", "")
    result = text
    if profile:
        result = re.sub(re.escape(profile), r"C:\\Users\\User", result, flags=re.IGNORECASE)
    # На случай путей с раскладкой диска и пользователем в другом регистре.
    result = re.sub(r"[A-Za-z]:\\Users\\[^\\\s\"']+", r"C:\\Users\\User", result)
    return result


class Session:
    """Обёртка над pywinpty.PtyProcess с фоновым читателем и тайм-аутами."""

    def __init__(
        self,
        argv: list[str],
        *,
        cwd: str | None = None,
        env: dict[str, str] | None = None,
        dimensions: tuple[int, int] = (30, 100),
        backend: int | None = None,
    ) -> None:
        self.argv = argv
        self.dimensions = dimensions
        self.backend = backend
        self.proc = PtyProcess.spawn(
            argv,
            cwd=cwd,
            env=env,
            dimensions=dimensions,
            backend=backend,
        )
        self._lock = threading.Lock()
        self._text = ""
        self._eof = False
        self._reader_error: str | None = None
        self._thread = threading.Thread(target=self._reader, daemon=True)
        self._thread.start()

    def _reader(self) -> None:
        while True:
            try:
                chunk = self.proc.read(4096)
            except EOFError:
                with self._lock:
                    self._eof = True
                return
            except Exception as exc:  # соединение закрыто при cleanup и т.п.
                with self._lock:
                    self._eof = True
                    self._reader_error = f"{type(exc).__name__}: {exc}"
                return
            if chunk:
                with self._lock:
                    self._text += chunk

    def text(self) -> str:
        with self._lock:
            return self._text

    def mark(self) -> int:
        with self._lock:
            return len(self._text)

    def raw_since(self, mark: int) -> str:
        with self._lock:
            return self._text[mark:]

    def clean_since(self, mark: int) -> str:
        return strip_ansi(self.raw_since(mark))

    def wait_for(
        self,
        needle: str,
        timeout: float = 10.0,
        *,
        mark: int | None = None,
        clean: bool = False,
    ) -> bool:
        t0 = time.monotonic()
        while time.monotonic() - t0 < timeout:
            data = self.clean_since(mark) if clean and mark is not None else (
                self.raw_since(mark) if mark is not None else self.text()
            )
            if clean and mark is None:
                data = strip_ansi(self.text())
            if needle in data:
                return True
            time.sleep(0.02)
        return False

    def wait_prompt(self, prompt: str, timeout: float = 10.0, mark: int | None = None) -> float | None:
        t0 = time.monotonic()
        while time.monotonic() - t0 < timeout:
            data = strip_ansi(self.raw_since(mark)) if mark is not None else strip_ansi(self.text())
            if prompt in data:
                return time.monotonic() - t0
            time.sleep(0.02)
        return None

    def write(self, data: str) -> None:
        self.proc.write(data)

    def sendintr(self) -> None:
        self.proc.sendintr()

    def sendeof(self) -> None:
        self.proc.sendeof()

    def setwinsize(self, rows: int, cols: int) -> None:
        self.proc.setwinsize(rows, cols)

    def getwinsize(self) -> tuple[int, int]:
        return self.proc.getwinsize()

    def isalive(self) -> bool:
        return bool(self.proc.isalive())

    def wait_exit(self, timeout: float = 10.0) -> tuple[bool, float, int | None]:
        t0 = time.monotonic()
        while time.monotonic() - t0 < timeout:
            if not self.proc.isalive():
                elapsed = time.monotonic() - t0
                return True, elapsed, self.exitstatus()
            time.sleep(0.02)
        return False, time.monotonic() - t0, None

    def exitstatus(self) -> int | None:
        if self.proc.isalive():
            return None
        try:
            return int(self.proc.exitstatus)
        except Exception:
            return None

    def close(self) -> None:
        """Завершить процесс (если жив) и закрыть сокеты, не бросая исключений."""
        proc = self.proc
        try:
            if proc.isalive():
                proc.terminate(force=True)
        except Exception:
            pass
        if not proc.isalive():
            # Дать фоновому читателю получить EOF от завершившегося процесса.
            self._thread.join(timeout=0.3)
        try:
            proc.close(force=True)
        except Exception:
            pass
        for attr in ("fileobj", "_server"):
            obj = getattr(proc, attr, None)
            if obj is not None:
                try:
                    obj.close()
                except Exception:
                    pass
        self._thread.join(timeout=1.0)

    def reader_error(self) -> str | None:
        with self._lock:
            return self._reader_error


def backend_name(value: int | None) -> str:
    if value == winpty.Backend.WinPTY:
        return "WinPTY"
    if value == winpty.Backend.ConPTY:
        return "ConPTY"
    return "по умолчанию (ConPTY)"
