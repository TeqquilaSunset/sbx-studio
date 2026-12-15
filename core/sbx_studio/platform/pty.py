"""Псевдотерминал на pywinpty, режим WinPTY (4.5.9, 10.5.5) — платформенный модуль.

Интерфейс «открыть сессию, писать, читать, закрыть» (4.5.9); единственный
потребитель — пакет sbx (``sbx.interactive``), внутри проекта модуль не
импортирует sbx (контракт import-linter).

Закреплённые проверкой CH-03 условия (10.5.5):
- backend WinPTY: только там доставляется Ctrl+C (``sendintr``);
- кодировка — UTF-8 на границе библиотеки; в сессиях ``cmd.exe`` внутри
  сессии выполняется ``chcp 65001`` (``cmd_session``);
- чтение идёт в отдельном потоке: ``read`` блокируется до данных, ожидание
  завершения поток не читает; вывод уходит подписчику обратным вызовом;
- ввод завершается CR (одиночный ``\\n`` строку не завершает);
- сессию нельзя открыть сразу в каталоге длиннее 260 символов —
  ``open`` даёт кодированную ошибку ``pty.path_too_long`` (CH-03: прямой
  ``spawn(cwd=…)`` с длинным путём падает ``WinptyError``).
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable, Sequence

from sbx_studio.shared.problems import CodeError, ErrorBody

logger = logging.getLogger(__name__)

try:  # pywinpty — зависимость только для Windows (core/pyproject.toml)
    import winpty  # type: ignore[import-untyped]
    from winpty import PtyProcess
except ImportError:  # pragma: no cover — не Windows
    winpty = None
    PtyProcess = None

#: Размеры по умолчанию: ``dimensions=(rows, cols)`` — порядок как в getwinsize (CH-03).
DEFAULT_ROWS = 30
DEFAULT_COLS = 100

#: Сколько ждём завершения процесса при закрытии, прежде чем убивать принудительно.
CLOSE_TERMINATE_TIMEOUT_S = 3.0

#: Предел длины рабочего каталога для прямого запуска сессии (10.5.5).
MAX_CWD_LENGTH = 260

#: Аргументы оболочки cmd.exe (10.5.5: стабильнее и быстрее PowerShell).
CMD_SHELL_ARGS: tuple[str, ...] = ("cmd.exe", "/D", "/Q", "/V:ON", "/K")

#: Команда переключения сессии на UTF-8 (10.5.5); ввод завершается CR.
CHCP_UTF8_COMMAND = "chcp 65001 >nul\r"

#: Как часто поток-наблюдатель проверяет завершение процесса.
EXIT_POLL_INTERVAL_S = 0.05


OutputCallback = Callable[[str], None]
ExitCallback = Callable[[int | None], None]


class PtySession:
    """Сессия псевдотерминала: процесс, поток-читатель, ввод, размер, закрытие.

    Вывод уходит подписчику (``on_output``) из потока-читателя и не теряется,
    пока сессия открыта: подписчик копит транскрипт у себя. Завершение процесса
    сообщается ``on_exit`` с кодом выхода; ``None`` — процесс был завершён
    закрытием сессии и код не имеет смысла.
    """

    def __init__(
        self,
        argv: Sequence[str],
        *,
        cwd: str | None = None,
        env: dict[str, str] | None = None,
        rows: int = DEFAULT_ROWS,
        cols: int = DEFAULT_COLS,
        on_output: OutputCallback | None = None,
        on_exit: ExitCallback | None = None,
        init_text: str | None = None,
    ) -> None:
        if winpty is None or PtyProcess is None:  # pragma: no cover — не Windows
            raise CodeError(
                ErrorBody(code="pty.unsupported_platform", technical="pywinpty is not installed")
            )
        # Длинный каталог отклоняем заранее: прямой spawn с ним падает
        # WinptyError без кода (CH-03, сценарий 4); обход — старт в коротком
        # каталоге и переход внутри сессии.
        if cwd is not None and len(cwd) > MAX_CWD_LENGTH:
            raise CodeError(
                ErrorBody(
                    code="pty.path_too_long",
                    params={"length": len(cwd), "limit": MAX_CWD_LENGTH},
                    technical=f"cwd is {len(cwd)} characters long, limit is {MAX_CWD_LENGTH}",
                )
            )
        try:
            self._proc = PtyProcess.spawn(
                list(argv),
                cwd=cwd,
                env=env,
                dimensions=(rows, cols),
                backend=winpty.Backend.WinPTY,
            )
        except Exception as exc:
            # Сбой запуска (WinptyError, FileNotFoundError) — наружу кодом,
            # а не сырым исключением (NFR-REL-05); аргументы в текст не пишем.
            raise CodeError(
                ErrorBody(
                    code="pty.start_failed",
                    params={"reason": type(exc).__name__},
                    technical=f"pty spawn failed: {exc}",
                )
            ) from exc
        self._on_output = on_output
        self._on_exit = on_exit
        self._lock = threading.Lock()
        self._closed = False
        self._exit_reported = False
        self._exit_code: int | None = None
        self._reader = threading.Thread(target=self._read_loop, daemon=True, name="pty-reader")
        self._watcher = threading.Thread(target=self._exit_loop, daemon=True, name="pty-exit-watch")
        self._reader.start()
        self._watcher.start()
        if init_text is not None:
            # Ввод cmd.exe буферизуется: команду UTF-8 можно писать сразу после старта.
            self.write(init_text)

    # --- вывод и завершение -------------------------------------------------

    def _read_loop(self) -> None:
        """Читает поток в своём потоке (read блокируется до данных — CH-03)."""
        while True:
            try:
                chunk = self._proc.read(4096)
            except EOFError:
                return
            except Exception as exc:  # канал закрыт close() — конец чтения
                logger.debug("pty reader stopped: %s: %s", type(exc).__name__, exc)
                return
            if not chunk:
                return
            callback = self._on_output
            if callback is not None:
                try:
                    callback(chunk)
                except Exception:  # наблюдатель не должен ронять читателя
                    logger.exception("pty output observer failed")

    def _exit_loop(self) -> None:
        """Ждёт завершения процесса (isalive неблокирующая проверка — CH-03)."""
        while True:
            with self._lock:
                if self._closed:
                    return
            if not self._proc.isalive():
                code = self._exit_status()
                with self._lock:
                    if self._exit_reported:
                        return
                    self._exit_reported = True
                    self._exit_code = code
                callback = self._on_exit
                if callback is not None:
                    try:
                        callback(code)
                    except Exception:
                        logger.exception("pty exit observer failed")
                return
            time.sleep(EXIT_POLL_INTERVAL_S)

    def _exit_status(self) -> int | None:
        """Код выхода завершившегося процесса; недоступен — ``None``."""
        try:
            if self._proc.isalive():
                return None
            return int(self._proc.exitstatus)
        except Exception:
            return None

    # --- управление ---------------------------------------------------------

    @property
    def pid(self) -> int:
        """Идентификатор процесса сессии (для проверок сирот в тестах)."""
        return int(self._proc.pid)

    def is_alive(self) -> bool:
        """True, пока процесс сессии жив (неблокирующая проверка)."""
        return bool(self._proc.isalive())

    def exit_code(self) -> int | None:
        """Код выхода; процесс ещё жив — ``None``."""
        if self._proc.isalive():
            return None
        with self._lock:
            if self._exit_code is not None:
                return self._exit_code
        return self._exit_status()

    def write(self, text: str) -> None:
        """Пишет ввод в сессию; строки должны завершаться CR (10.5.5)."""
        try:
            self._proc.write(text)
        except Exception as exc:
            # Процесс мог завершиться между проверкой и записью — не ошибка сессии.
            logger.debug("pty write failed: %s: %s", type(exc).__name__, exc)

    def ctrl_c(self) -> None:
        """Прерывание (Ctrl+C): доставляется только в режиме WinPTY (10.5.5)."""
        try:
            self._proc.sendintr()
        except Exception as exc:
            logger.debug("pty sendintr failed: %s: %s", type(exc).__name__, exc)

    def resize(self, rows: int, cols: int) -> None:
        """Меняет размер терминала; программа видит новый размер после опроса (CH-03)."""
        self._proc.setwinsize(rows, cols)

    def close(self) -> None:
        """Завершает процесс и поток чтения; сирот не остаётся (10.5.5, CH-03).

        Вызов не бросает исключений и безопасен для уже завершившейся сессии.
        """
        with self._lock:
            self._closed = True
        try:
            if self._proc.isalive():
                self._proc.terminate(force=True)
                deadline = time.monotonic() + CLOSE_TERMINATE_TIMEOUT_S
                while self._proc.isalive() and time.monotonic() < deadline:
                    time.sleep(EXIT_POLL_INTERVAL_S)
        except Exception:
            logger.debug("pty terminate failed", exc_info=True)
        try:
            self._proc.close(force=True)
        except Exception:
            logger.debug("pty close failed", exc_info=True)
        for attr in ("fileobj", "_server"):
            obj = getattr(self._proc, attr, None)
            if obj is not None:
                try:
                    obj.close()
                except Exception:
                    logger.debug("pty %s close failed", attr, exc_info=True)
        # Читатель выйдет по сбою чтения закрытого канала; наблюдатель — по _closed.
        self._reader.join(timeout=1.0)
        self._watcher.join(timeout=1.0)


def cmd_session(
    *,
    cwd: str | None = None,
    env: dict[str, str] | None = None,
    rows: int = DEFAULT_ROWS,
    cols: int = DEFAULT_COLS,
    on_output: OutputCallback | None = None,
    on_exit: ExitCallback | None = None,
) -> PtySession:
    """Сессия cmd.exe с UTF-8 внутри сессии (10.5.5): ``chcp 65001`` пишется сразу."""
    return PtySession(
        list(CMD_SHELL_ARGS),
        cwd=cwd,
        env=env,
        rows=rows,
        cols=cols,
        on_output=on_output,
        on_exit=on_exit,
        init_text=CHCP_UTF8_COMMAND,
    )
