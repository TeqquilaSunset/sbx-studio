"""Запуск процессов sbx: список аргументов без оболочки, окружение, таймауты, отмена дерева.

Единственный модуль платформы, запускающий процессы (раздел 10.2, правило 4).
Контракт import-linter: внутри проекта импортирует только sbx_studio.shared.
Публичный интерфейс (по нему кодируют адаптер и обработчики операций):
``ProcessRunner``, ``ProcessHandle``, ``ProcessResult``, ``CommandEvent``;
``CommandScope``, ``command_scope``, ``current_scope``, ``register_in_scope`` —
область команд операции, отмена которой гасит только её процессы (10.6.6);
``ProcessRunner.run_detached`` — запуск вне управления деревом ядра
(демон `sbx`, T-3.6.1).

Таймауты по классам команд (10.5.3): ``TIMEOUT_FAST_S`` — 10 с, ``TIMEOUT_NORMAL_S`` — 180 с,
``TIMEOUT_LONG_S`` — длительные команды, 900 с (15 минут), с отменой.

Отмена на Windows завершает всё дерево через объект задания (TD-03) с флагом
``JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE``; запасной путь — ``taskkill /T /F``.
На других системах — группа процессов. Убивать по сырому PID можно только живой
процесс: личность сверяется по времени создания (PID переиспользуется быстро).
После отмены остающихся процессов не должно быть; это проверяется ``psutil``
(NFR-REL-01).
"""

from __future__ import annotations

import contextlib
import contextvars
import logging
import os
import signal
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass
from typing import IO, Literal

import psutil  # type: ignore[import-untyped]

from sbx_studio.shared.scrubber import SecretScrubber

# Журнал ядра: аргументы каждого вызова после сокрытия (NFR-OBS-03).
logger = logging.getLogger("sbx_studio.sbx.cmd")

#: Быстрые команды (version, ls, port ls) — 10 секунд.
TIMEOUT_FAST_S = 10.0
#: Обычные команды (inspect, template ls, policy, secret ls, diagnose,
#: kit builder status) — 180 секунд: занятый демон отвечает дольше быстрого класса.
TIMEOUT_NORMAL_S = 180.0
#: Длительные команды (kit validate — сборка кита через buildx, template save —
#: экспорт образа, logout/update/reset — обслуживание sbx) — 900 секунд (15 минут),
#: отмена вручную (10.5.3).
TIMEOUT_LONG_S = 900.0

#: Переменные окружения, добавляемые к наследованию (TD-04, проверка CH-18).
ADDED_ENV: dict[str, str] = {"SBX_NO_TELEMETRY": "1", "NO_COLOR": "1"}

#: Столько ждём дерево процессов на завершение после отмены (10.6.6).
TREE_KILL_TIMEOUT_S = 5.0
#: Сколько ещё ждём исчезновения процесса по psutil после завершения.
ORPHAN_CHECK_TIMEOUT_S = 3.0
#: Запуск демона (`sbx daemon start --detach`): CLI завершается сам после подъёма
#: (замер проекта: демон готов за 1,9-3,6 с); дольше этого не ждём.
DETACHED_WAIT_S = 60.0

# Флаги создания процесса демона на Windows: без консольного окна и с отрывом
# от задания родителя (см. ProcessRunner.run_detached). getattr — на случай
# сборки без этих констант в subprocess (не Windows).
_WIN_NO_WINDOW_FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0)
_WIN_BREAKAWAY_FLAG = getattr(subprocess, "CREATE_BREAKAWAY_FROM_JOB", 0)


def build_child_env(env_extra: dict[str, str] | None = None) -> dict[str, str]:
    """Окружение дочернего процесса: наследование, добавления TD-04 (проверка CH-18).

    Переменные ядра (``SBX_STUDIO_*``) дочернему CLI не нужны и не должны
    просачиваться (10.3.3, NFR-SEC-07). Общий для процессов и псевдотерминала
    (``platform.pty``) сборщик окружения.
    """
    env = os.environ.copy()
    if env_extra:
        env.update(env_extra)
    for key in [name for name in env if name.startswith("SBX_STUDIO_")]:
        del env[key]
    env.update(ADDED_ENV)
    return env


def _popen_detached(args: Sequence[str], env: dict[str, str]) -> subprocess.Popen[bytes]:
    """Запускает процесс без привязки к жизненному циклу ядра (см. ``run_detached``).

    stdin — канал без данных, как у обычных запусков: CLI не может запросить
    подтверждение (CH-19). Объект задания не создаётся.
    """
    if sys.platform == "win32":
        if _WIN_BREAKAWAY_FLAG:
            try:
                return subprocess.Popen(
                    args,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    stdin=subprocess.PIPE,
                    env=env,
                    shell=False,
                    creationflags=_WIN_NO_WINDOW_FLAGS | _WIN_BREAKAWAY_FLAG,
                )
            except OSError:
                # Задание не разрешает отрыв: повтор без флага — лучшая защита.
                logger.info("breakaway is not permitted by the enclosing job; retrying without")
        return subprocess.Popen(
            args,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            stdin=subprocess.PIPE,
            env=env,
            shell=False,
            creationflags=_WIN_NO_WINDOW_FLAGS,
        )
    return subprocess.Popen(
        args,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        stdin=subprocess.PIPE,
        env=env,
        shell=False,
        start_new_session=True,
    )


def _decode_output(raw: bytes) -> str:
    """Декодирует собранный вывод: UTF-8 с заменой, концы строк как у насосов."""
    text = raw.decode("utf-8", errors="replace")
    return "\n".join(text.splitlines())


def _process_create_time(pid: int) -> float | None:
    """Время создания процесса по PID; процесс исчез или недоступен — ``None``."""
    try:
        created: float = psutil.Process(pid).create_time()
        return created
    except (psutil.NoSuchProcess, psutil.AccessDenied, OSError, ValueError):
        return None


OutputStream = Literal["stdout", "stderr"]
#: Вызов для каждой строки вывода долгой команды: имя потока и строка без конца строки.
OutputCallback = Callable[[OutputStream, str], None]
EventCallback = Callable[["CommandEvent"], None]

CommandPhase = Literal["start", "end"]

try:
    import win32job  # type: ignore[import-untyped]
except ImportError:  # pragma: no cover — не Windows
    win32job = None


@dataclass(frozen=True)
class CommandEvent:
    """Начало и конец вызова CLI; аргументы уже со скрытыми значениями (NFR-OBS-03)."""

    phase: CommandPhase
    args: list[str]
    pid: int | None = None
    exit_code: int | None = None
    duration_ms: int | None = None
    cancelled: bool = False
    timed_out: bool = False


@dataclass(frozen=True)
class ProcessResult:
    """Итог вызова процесса.

    ``exit_code`` — ``None``, когда процесс был завершён отменой или таймаутом
    (как в записях CLI: ``exitCode: null`` при таймауте). Стандартные вывод и поток
    ошибок уже прогнаны через фильтр сокрытия (NFR-SEC-07), кроме вывода, запрошенного
    с ``raw_stdout=True`` (осознанное исключение для чтения секрета).
    """

    exit_code: int | None
    stdout: str
    stderr: str
    duration_ms: int
    cancelled: bool = False
    timed_out: bool = False


class ProcessHandle:
    """Управление запущенным процессом: ожидание, признак отмены, отмена дерева."""

    def __init__(self, execution: _Execution) -> None:
        self._execution = execution

    @property
    def pid(self) -> int:
        return self._execution.pid

    @property
    def cancelled(self) -> bool:
        """True, если отмена запрошена отменой (не таймаутом — тот даёт ``timed_out``)."""
        return self._execution.cancelled

    @property
    def finished(self) -> bool:
        """True, если процесс завершился и результат уже собран."""
        return self._execution.result_ready

    def cancel(self) -> None:
        """Завершает дерево процессов; не дольше TREE_KILL_TIMEOUT_S (NFR-REL-01)."""
        self._execution.cancel(timed_out=False)

    def wait(self, timeout: float | None = None) -> ProcessResult:
        """Дожидается завершения. Явный ``timeout`` только читает — процесс не убивает."""
        return self._execution.wait(timeout)


class CommandScope:
    """Процессы, запущенные в рамках одной операции: отмена операции гасит только их (10.6.6)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._handles: set[ProcessHandle] = set()

    def add(self, handle: ProcessHandle) -> None:
        with self._lock:
            self._handles.add(handle)

    def __contains__(self, handle: object) -> bool:
        with self._lock:
            return handle in self._handles

    def cancel(self) -> int:
        """Останавливает деревья незавершённых процессов области; возвращает их число."""
        with self._lock:
            running = [handle for handle in self._handles if not handle.finished]
        for handle in running:
            handle.cancel()
        return len(running)


_current_scope: contextvars.ContextVar[CommandScope | None] = contextvars.ContextVar(
    "command_scope", default=None
)


def current_scope() -> CommandScope | None:
    """Область команд текущего контекста; вне операции (и потока операции) — ``None``."""
    return _current_scope.get()


@contextlib.contextmanager
def command_scope() -> Iterator[CommandScope]:
    """Открывает новую область команд на время блока; по выходе прежняя восстанавливается."""
    scope = CommandScope()
    token = _current_scope.set(scope)
    try:
        yield scope
    finally:
        _current_scope.reset(token)


def register_in_scope(handle: ProcessHandle) -> CommandScope | None:
    """Регистрирует процесс в текущей области команд, если она открыта."""
    scope = _current_scope.get()
    if scope is not None:
        scope.add(handle)
    return scope


class ProcessRunner:
    """Запускает процессы списком аргументов, без оболочки (NFR-SEC-08).

    Окружение наследуется, добавляются ``SBX_NO_TELEMETRY=1`` и ``NO_COLOR=1``
    (TD-04). Кодировка вывода — UTF-8 с заменой нечитаемых байтов (CH-18).
    Стандартный ввод — байты: значения ключей передаются только так (NFR-SEC-07).

    Фильтр сокрытия — инъекция: без ``scrubber`` выводы не скрываются (так можно
    только в тестах без секретов).
    """

    def __init__(
        self,
        *,
        scrubber: SecretScrubber | None = None,
        on_event: EventCallback | None = None,
    ) -> None:
        self._scrubber = scrubber
        self._on_event = on_event

    def run(
        self,
        args: Sequence[str],
        *,
        cwd: str | os.PathLike[str] | None = None,
        stdin: bytes | None = None,
        timeout: float | None = None,
        env_extra: dict[str, str] | None = None,
        on_output: OutputCallback | None = None,
        raw_stdout: bool = False,
    ) -> ProcessResult:
        """Запускает процесс и дожидается результата (блокирующий вызов).

        ``raw_stdout=True`` отдаёт стандартный вывод без фильтра сокрытия (только
        для чтения секрета, например токена `gh`); stderr сокрывается как обычно.
        Сырой stdout не передаётся наблюдателю ``on_output``.
        """
        handle = self.start(
            args,
            cwd=cwd,
            stdin=stdin,
            timeout=timeout,
            env_extra=env_extra,
            on_output=on_output,
            raw_stdout=raw_stdout,
        )
        return handle.wait()

    def run_detached(
        self,
        args: Sequence[str],
        *,
        env_extra: dict[str, str] | None = None,
        timeout: float = DETACHED_WAIT_S,
    ) -> ProcessResult:
        """Запускает процесс вне управления деревом ядра и дожидается его выхода.

        Для ``sbx daemon start --detach`` (T-3.6.1): поднятый демон обязан
        пережить отмену операции и остановку приложения, поэтому такой процесс
        не получает объект задания (TD-03) и не попадает в отмену клиента.
        На Windows он создаётся с ``CREATE_BREAKAWAY_FROM_JOB``: если само ядро
        живёт в чужом задании (оболочка, среда), демон не унаследует его флаг
        «завершать при закрытии». Задание может не разрешать отрыв — тогда
        запуск повторяется без флага (защита остаётся по возможности). На
        других системах процесс уходит в новую сессию. По истечении ``timeout``
        завершается только сам процесс — дерево не трогается, чтобы не убить
        уже поднятый демон.
        """
        hidden_args = list(self._scrubber.hide_args(args)) if self._scrubber else list(args)
        env = build_child_env(env_extra)
        started_at = time.monotonic()
        logger.info("start detached: %s", hidden_args)
        proc = _popen_detached(args, env)
        try:
            stdout_raw, stderr_raw = proc.communicate(input=b"", timeout=timeout)
            timed_out = False
        except subprocess.TimeoutExpired:
            # Только сам процесс (не дерево): ребёнок — поднятый демон — остаётся.
            proc.kill()
            stdout_raw, stderr_raw = proc.communicate()
            timed_out = True
            logger.warning(
                "detached process %d timed out after %.0fs; killed without the tree",
                proc.pid,
                timeout,
            )
        duration_ms = round((time.monotonic() - started_at) * 1000)
        result = ProcessResult(
            exit_code=None if timed_out else proc.returncode,
            stdout=self.hide_text(_decode_output(stdout_raw)),
            stderr=self.hide_text(_decode_output(stderr_raw)),
            duration_ms=duration_ms,
            timed_out=timed_out,
        )
        logger.info(
            "end detached: %s -> exit=%s duration_ms=%d timed_out=%s",
            hidden_args,
            result.exit_code,
            duration_ms,
            timed_out,
        )
        return result

    def start(
        self,
        args: Sequence[str],
        *,
        cwd: str | os.PathLike[str] | None = None,
        stdin: bytes | None = None,
        timeout: float | None = None,
        env_extra: dict[str, str] | None = None,
        on_output: OutputCallback | None = None,
        raw_stdout: bool = False,
    ) -> ProcessHandle:
        """Запускает процесс и возвращает управление сразу после старта."""
        hidden_args = list(self._scrubber.hide_args(args)) if self._scrubber else list(args)
        execution = _Execution(
            runner=self,
            args=list(args),
            hidden_args=hidden_args,
            cwd=str(cwd) if cwd is not None else None,
            stdin=stdin,
            timeout=timeout,
            env_extra=dict(env_extra) if env_extra else None,
            on_output=on_output,
            raw_stdout=raw_stdout,
        )
        execution.spawn()
        handle = ProcessHandle(execution)
        register_in_scope(handle)
        logger.info("start: %s", hidden_args)
        self._emit(CommandEvent(phase="start", args=list(hidden_args), pid=execution.pid))
        return handle

    def hide_text(self, text: str) -> str:
        """Прогоняет текст через фильтр сокрытия (или возвращает как есть)."""
        return self._scrubber.hide(text) if self._scrubber else text

    def _emit(self, event: CommandEvent) -> None:
        if self._on_event is None:
            return
        try:
            self._on_event(event)
        except Exception:  # наблюдатель не должен ломать запуск
            logger.exception("command event observer failed")


class _Execution:
    """Жизненный цикл одного запуска: процесс, насосы вывода, отмена, результат."""

    def __init__(
        self,
        *,
        runner: ProcessRunner,
        args: list[str],
        hidden_args: list[str],
        cwd: str | None,
        stdin: bytes | None,
        timeout: float | None,
        env_extra: dict[str, str] | None,
        on_output: OutputCallback | None,
        raw_stdout: bool,
    ) -> None:
        self._runner = runner
        self._args = args
        self._hidden_args = hidden_args
        self._cwd = cwd
        self._stdin = stdin
        self._timeout = timeout
        self._env_extra = env_extra
        self._on_output = on_output
        self._raw_stdout = raw_stdout
        self._proc: subprocess.Popen[bytes] | None = None
        self._job: object | None = None  # PyHANDLE объекта задания на Windows
        self._job_available = False
        self._pumps: list[threading.Thread] = []
        self._stdin_thread: threading.Thread | None = None
        self._stdout_parts: list[str] = []
        self._stderr_parts: list[str] = []
        self._lock = threading.Lock()
        self._cancel_requested = False
        self._user_cancelled = False
        self._timed_out = False
        self._started_at = time.monotonic()
        self._result: ProcessResult | None = None
        # Личность процесса: время создания фиксируется при старте, чтобы после
        # завершения не убить чужой процесс на переиспользованном PID.
        self._create_time: float | None = None
        self.pid = -1

    @property
    def result_ready(self) -> bool:
        return self._result is not None

    # --- запуск ------------------------------------------------------------

    def spawn(self) -> None:
        # Переменные ядра (SBX_STUDIO_*) дочернему CLI не нужны и не должны
        # просачиваться: пропуск запуска даёт остановку ядра и выпуск билетов
        # (10.3.3, NFR-SEC-07; клиенту достаточно наследованного окружения — CH-18).
        env = build_child_env(self._env_extra)

        self._started_at = time.monotonic()
        # stdin — всегда канал, никогда не терминал и не NUL (символьное устройство):
        # без данных подаётся пустой канал, и CLI не может запросить подтверждение (CH-19).
        stdin_data = b"" if self._stdin is None else self._stdin
        self._proc = subprocess.Popen(
            self._args,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            stdin=subprocess.PIPE,
            cwd=self._cwd,
            env=env,
            shell=False,
            start_new_session=sys.platform != "win32",
        )
        self.pid = self._proc.pid
        self._create_time = _process_create_time(self.pid)
        self._assign_job()

        if self._proc.stdout is not None:
            stdout_pipe = self._proc.stdout
            pump = threading.Thread(target=self._pump, args=("stdout", stdout_pipe), daemon=True)
            self._pumps.append(pump)
        if self._proc.stderr is not None:
            stderr_pipe = self._proc.stderr
            pump = threading.Thread(target=self._pump, args=("stderr", stderr_pipe), daemon=True)
            self._pumps.append(pump)
        for pump in self._pumps:
            pump.start()
        if self._proc.stdin is not None:
            self._stdin_thread = threading.Thread(
                target=self._feed_stdin, args=(self._proc.stdin, stdin_data), daemon=True
            )
            self._stdin_thread.start()

    def _assign_job(self) -> None:
        """Помещает процесс в объект задания с завершением при закрытии (TD-03).

        Если задание недоступно (не Windows, нет pywin32, вложенные задания),
        остаётся запасной путь: ``taskkill /T`` на Windows, группа процессов на других.
        """
        if sys.platform != "win32" or win32job is None or self._proc is None:
            return
        try:
            job = win32job.CreateJobObject(None, "")
            extended = win32job.JobObjectExtendedLimitInformation
            info = win32job.QueryInformationJobObject(job, extended)
            basic = info["BasicLimitInformation"]
            basic["LimitFlags"] = basic["LimitFlags"] | win32job.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            win32job.SetInformationJobObject(job, extended, info)
            # _handle — внутренний дескриптор Popen (в typeshed не объявлен);
            # это единственный способ отдать pywin32 полный дескриптор процесса
            raw_handle = getattr(self._proc, "_handle")  # noqa: B009
            win32job.AssignProcessToJobObject(job, int(raw_handle))
        except OSError:
            logger.warning(
                "job object unavailable for pid %d; fallback to taskkill",
                self.pid,
                exc_info=True,
            )
            return
        self._job = job
        self._job_available = True

    # --- вывод -------------------------------------------------------------

    def _pump(self, stream: OutputStream, pipe: IO[bytes]) -> None:
        """Читает поток построчно; строки идут в наблюдателя после сокрытия.

        В режиме ``raw_stdout`` строки stdout сохраняются как есть и наблюдателю
        не отдаются: он пишет в журнал, а сырой вывод может содержать секрет.
        """
        while True:
            try:
                raw = pipe.readline()
            except (OSError, ValueError):
                break
            if not raw:
                break
            text = raw.decode("utf-8", errors="replace").rstrip("\r\n")
            raw_line = stream == "stdout" and self._raw_stdout
            hidden = text if raw_line else self._runner.hide_text(text)
            with self._lock:
                if stream == "stdout":
                    self._stdout_parts.append(hidden)
                else:
                    self._stderr_parts.append(hidden)
            if raw_line:
                continue
            if self._on_output is not None:
                try:
                    self._on_output(stream, hidden)
                except Exception:  # наблюдатель журнала не должен ронять насос
                    logger.exception("output observer failed")

    def _feed_stdin(self, pipe: IO[bytes], data: bytes) -> None:
        # Процесс может завершиться раньше, чем принят ввод, — это не ошибка запуска.
        with contextlib.suppress(OSError):
            pipe.write(data)
            pipe.flush()
        with contextlib.suppress(OSError):
            pipe.close()

    # --- ожидание и отмена -------------------------------------------------

    def wait(self, timeout: float | None = None) -> ProcessResult:
        """Дожидается завершения. Явный ``timeout`` читает состояние и не убивает процесс.

        Без явного ``timeout`` действует таймаут запуска (если задан): по его истечении
        дерево завершается и результат помечается ``timed_out``.
        """
        if self._result is not None:
            return self._result
        proc = self._proc
        if proc is None:  # pragma: no cover — spawn не вызывался
            raise RuntimeError("process was not started")

        if timeout is not None:
            try:
                proc.wait(timeout=timeout)
            except subprocess.TimeoutExpired as exc:
                raise TimeoutError("process is still running") from exc
            return self._finish()

        if self._timeout is not None and not self._cancel_requested:
            try:
                proc.wait(timeout=self._timeout)
            except subprocess.TimeoutExpired:
                self._timed_out = True
                logger.warning(
                    "process %d timed out after %.0fs; killing tree",
                    self.pid,
                    self._timeout,
                )
                self.cancel(timed_out=True)
        proc.wait()
        return self._finish()

    @property
    def cancelled(self) -> bool:
        """True, если отмену запросил пользователь (не таймаут)."""
        return self._user_cancelled

    def cancel(self, *, timed_out: bool) -> None:
        """Завершает дерево процессов и проверяет, что не осталось ни одного (NFR-REL-01)."""
        with self._lock:
            already_requested = self._cancel_requested
            self._cancel_requested = True
            if timed_out:
                self._timed_out = True
            else:
                self._user_cancelled = True
        proc = self._proc
        # Повторная отмена по уже завершившемуся процессу — ничего не делает.
        if already_requested and proc is not None and proc.poll() is not None:
            return
        self._terminate_tree()

    def _pid_is_ours(self) -> bool:
        """Сверяет личность процесса по времени создания: PID переиспользуется быстро."""
        if self._create_time is None:
            # Личность не зафиксирована (процесс исчез до замера): наш — только
            # живой процесс с оригинальным дескриптором.
            proc = self._proc
            return proc is not None and proc.poll() is None
        created = _process_create_time(self.pid)
        # create_time одного процесса стабилен между вызовами psutil: несовпадение
        # означает, что PID занят уже другим процессом.
        return created is not None and created == self._create_time

    def _terminate_tree(self) -> None:
        proc = self._proc
        if proc is None:
            return
        if proc.poll() is not None:
            # Процесс завершился сам: его PID мог достаться чужому процессу,
            # убивать по PID нельзя (детей завершает KILL_ON_JOB_CLOSE).
            self._terminate_after_exit()
            return
        started = time.monotonic()
        if sys.platform == "win32":
            if self._job is not None and win32job is not None:
                try:
                    win32job.TerminateJobObject(self._job, 1)
                except OSError:
                    logger.warning(
                        "TerminateJobObject failed for pid %d; falling back",
                        self.pid,
                        exc_info=True,
                    )
                    self._taskkill_tree()
            else:
                self._taskkill_tree()
        elif self._pid_is_ours():
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        try:
            proc.wait(timeout=TREE_KILL_TIMEOUT_S)
        except subprocess.TimeoutExpired:
            logger.error(
                "process %d survived tree kill after %.0fs",
                self.pid,
                time.monotonic() - started,
            )
        self._verify_tree_killed()

    def _terminate_after_exit(self) -> None:
        """Отмена по уже завершившемуся процессу: по PID ничего не убивается.

        PID переиспользуется быстро: ``taskkill`` по сырому PID может убить чужое
        дерево процессов. Дети исходного дерева завершаются флагом
        ``KILL_ON_JOB_CLOSE`` при закрытии задания: если задание ещё открыто —
        завершаем его, иначе завершать нечего.
        """
        job = self._job
        if job is not None and win32job is not None:
            try:
                win32job.TerminateJobObject(job, 1)
            except OSError:
                logger.debug(
                    "TerminateJobObject after exit failed for pid %d", self.pid, exc_info=True
                )
            self._close_job()
        logger.info("process %d already exited; nothing to kill by pid", self.pid)

    def _taskkill_tree(self) -> None:
        """Запасной путь на Windows: taskkill /T /F, только если PID ещё наш."""
        if self._proc is None:
            return
        if not self._pid_is_ours():
            logger.warning("pid %d no longer belongs to our process; taskkill skipped", self.pid)
            return
        try:
            subprocess.run(
                ["taskkill", "/T", "/F", "/PID", str(self._proc.pid)],
                check=False,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=TREE_KILL_TIMEOUT_S,
            )
        except (OSError, subprocess.TimeoutExpired):
            logger.warning("taskkill fallback failed for pid %d", self._proc.pid, exc_info=True)

    def _verify_tree_killed(self) -> None:
        """Проверяет, что процесс исчез; дольше ORPHAN_CHECK_TIMEOUT_S не ждёт.

        Сравнивается время создания, а не сам факт существования PID: чужой
        процесс на переиспользованном PID не считается сиротой.
        """
        deadline = time.monotonic() + ORPHAN_CHECK_TIMEOUT_S
        while self._pid_is_ours():
            if time.monotonic() >= deadline:
                logger.error("orphan detected: pid %d is still alive after cancel", self.pid)
                return
            time.sleep(0.05)
        logger.info("tree for pid %d fully terminated", self.pid)

    # --- результат ---------------------------------------------------------

    def _finish(self) -> ProcessResult:
        if self._result is not None:
            return self._result
        proc = self._proc
        assert proc is not None
        for pump in self._pumps:
            pump.join(timeout=TREE_KILL_TIMEOUT_S)
        self._close_job()

        cancelled = self._user_cancelled
        timed_out = self._timed_out
        exit_code: int | None = None if (cancelled or timed_out) else proc.returncode
        duration_ms = round((time.monotonic() - self._started_at) * 1000)
        with self._lock:
            stdout = "\n".join(self._stdout_parts)
            stderr = "\n".join(self._stderr_parts)
        self._result = ProcessResult(
            exit_code=exit_code,
            stdout=stdout,
            stderr=stderr,
            duration_ms=duration_ms,
            cancelled=cancelled,
            timed_out=timed_out,
        )
        logger.info(
            "end: %s -> exit=%s duration_ms=%d cancelled=%s timed_out=%s",
            self._hidden_args,
            exit_code,
            duration_ms,
            cancelled,
            timed_out,
        )
        # Событие конца вызова — то же, что и начало: в события sbx.cmd и журнал ядра.
        self._runner._emit(
            CommandEvent(
                phase="end",
                args=list(self._hidden_args),
                pid=self.pid,
                exit_code=exit_code,
                duration_ms=duration_ms,
                cancelled=cancelled,
                timed_out=timed_out,
            )
        )
        return self._result

    def _close_job(self) -> None:
        job = self._job
        self._job = None
        if job is None:
            return
        close = getattr(job, "Close", None)
        if close is not None:
            try:
                close()
            except OSError:
                logger.debug("job close failed", exc_info=True)
