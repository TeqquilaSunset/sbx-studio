"""Интерактивное удаление пользовательского ключа в псевдотерминале (FR-SEC-04).

``sbx secret rm`` без имени показывает нумерованное меню выбора; после номера
спрашивает подтверждение ``(y/N)``. Сценарий повторяет проверку CH-03
(``tools/checks/ch03_pty/s3_secret_rm.py``): ждём ``Choice [``, ищем строку
своей записи по заглушке/имени переменной/хосту, вводим номер и ``y``, ждём
код выхода 0. При отмене — Ctrl+C в сеансе (доставляется на backend WinPTY;
ConPTY его игнорирует — закрытие сеанса остаётся запасным путём) и закрытие
без сирот. Вывод терминала наружу для журнала не передаётся: в меню бывают
заглушки и маски других ключей.
"""

from __future__ import annotations

import inspect
import logging
import re
import threading
import time
from collections.abc import Callable, Sequence
from typing import Any, Protocol, cast

from sbx_studio.platform.processes import build_child_env
from sbx_studio.platform.pty import DEFAULT_COLS, DEFAULT_ROWS, PtySession
from sbx_studio.sbx.commands.secrets import remove_secret_args
from sbx_studio.sbx.interactive import AnsiStripper
from sbx_studio.shared.problems import CodeError, ErrorBody

_logger = logging.getLogger(__name__)

#: Приглашение выбора в меню ``sbx secret rm`` (CH-03, сценарий 3).
MENU_PROMPT = "Choice ["
#: Приглашение подтверждения после выбора номера.
CONFIRM_PROMPT = "(y/N)"
#: Ожидание меню выбора (20 с) и подтверждения (10 с) — FR-SEC-04.
MENU_TIMEOUT_S = 20.0
CONFIRM_TIMEOUT_S = 10.0
#: Ожидание завершения процесса после подтверждения.
EXIT_TIMEOUT_S = 10.0
#: Такт опроса буфера вывода и события отмены.
POLL_INTERVAL_S = 0.02
#: Сколько ждём завершения после Ctrl+C, прежде чем закрыть сеанс принудительно.
CANCEL_GRACE_SEC = 0.3

#: Строка меню: ``   1. ИМЯ_ПЕРЕМЕННОЙ  заглушка  ...``.
_CHOICE_LINE_RE = re.compile(r"^\s*(\d+)\.")


def _names(line: str, needle: str) -> bool:
    """Строка называет переменную целиком: ``API_KEY`` не находит ``MY_API_KEY``."""
    pattern = rf"(?<![A-Za-z0-9_]){re.escape(needle)}(?![A-Za-z0-9_])"
    return re.search(pattern, line) is not None


class SecretRemovalCancelled(Exception):
    """Отмена операции во время интерактивного удаления; сеанс уже закрыт."""


class SecretRemovePty(Protocol):
    """Сеанс удаления: ввод, прерывание, закрытие и исход."""

    def write(self, text: str) -> None: ...

    def ctrl_c(self) -> None: ...

    def close(self) -> None: ...

    def is_alive(self) -> bool: ...

    def exit_code(self) -> int | None: ...


class SecretRemoveSource(Protocol):
    """Источник сеансов интерактивного удаления: настоящий CLI или подделка тестов."""

    def open(
        self,
        *,
        sandbox: str | None,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> SecretRemovePty: ...


class SbxSecretRemoveSource:
    """Открывает ``sbx secret rm`` в псевдотерминале (backend WinPTY, 10.5.5)."""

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

    def remove_args(self, sandbox: str | None = None) -> list[str]:
        """Аргументы сеанса: префикс клиента и команда интерактивного удаления."""
        return [*self._executable, *remove_secret_args(sandbox)]

    def open(
        self,
        *,
        sandbox: str | None,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> SecretRemovePty:
        args = self.remove_args(sandbox)
        stripper = AnsiStripper()

        def forward(chunk: str) -> None:
            cleaned = stripper.feed(chunk)
            if cleaned:
                on_output(cleaned)

        return PtySession(
            args,
            env=build_child_env(self._env_extra),
            rows=self._rows,
            cols=self._cols,
            on_output=forward,
            on_exit=on_exit,
        )


def remove_failed_error(reason: str, technical: str = "") -> CodeError:
    """Кодированная ошибка неудачи удаления с подсказкой ручного способа."""
    return CodeError(
        ErrorBody(
            code="secret.remove_failed",
            params={"reason": reason},
            hints=["secret.hint.manual_remove"],
            technical=technical or f"interactive secret removal failed: {reason}",
        )
    )


def find_choice_number(
    menu_text: str,
    *,
    placeholder: str | None,
    env: str | None,
    hosts: Sequence[str] = (),
) -> str | None:
    """Номер своей записи в меню: по заглушке, имени переменной или хосту.

    Переменная сравнивается целиком, а не как подстрока: иначе ``API_KEY``
    нашёл бы ``MY_API_KEY`` и удаление коснулось бы чужого ключа. Подходящих
    строк несколько — выбор неоднозначен, номера нет.
    """
    lines = menu_text.splitlines()

    def number(line: str) -> str | None:
        match = _CHOICE_LINE_RE.match(line)
        return match.group(1) if match is not None else None

    candidates: list[str] = []
    if placeholder:
        candidates = [line for line in lines if placeholder in line]
    elif env:
        by_env = [line for line in lines if _names(line, env)]
        if hosts:
            narrowed = [line for line in by_env if any(host in line for host in hosts)]
            candidates = narrowed or by_env
        else:
            candidates = by_env
    elif hosts:
        candidates = [line for line in lines if any(host in line for host in hosts)]
    numbers = {number(line) for line in candidates} - {None}
    return numbers.pop() if len(numbers) == 1 else None


def remove_secret_interactive(
    source: SecretRemoveSource,
    *,
    sandbox: str | None,
    placeholder: str | None,
    env: str | None,
    hosts: Sequence[str] = (),
    cancel: threading.Event | None = None,
    menu_timeout: float = MENU_TIMEOUT_S,
    confirm_timeout: float = CONFIRM_TIMEOUT_S,
    exit_timeout: float = EXIT_TIMEOUT_S,
) -> None:
    """Удаляет ключ интерактивным выбором; неудача — ``secret.remove_failed``."""
    lock = threading.Lock()
    chunks: list[str] = []
    exited = threading.Event()
    exit_state: dict[str, int | None] = {"code": None}

    def on_output(chunk: str) -> None:
        with lock:
            chunks.append(chunk)

    def on_exit(code: int | None) -> None:
        with lock:
            exit_state["code"] = code
        exited.set()

    def transcript() -> str:
        with lock:
            return "".join(chunks)

    session = _open_session(source, sandbox, on_output, on_exit)
    try:
        menu = _wait_for_prompt(
            transcript,
            exited,
            exit_state,
            MENU_PROMPT,
            timeout=menu_timeout,
            cancel=cancel,
            session=session,
            stage="menu",
            mark=0,
        )
        menu_text = menu[: menu.find(MENU_PROMPT)]
        choice = find_choice_number(menu_text, placeholder=placeholder, env=env, hosts=hosts)
        if choice is None:
            raise remove_failed_error("not_in_menu", "secret is not listed in sbx secret rm menu")
        mark = len(transcript())
        session.write(choice + "\r")
        _wait_for_prompt(
            transcript,
            exited,
            exit_state,
            CONFIRM_PROMPT,
            timeout=confirm_timeout,
            cancel=cancel,
            session=session,
            stage="confirm",
            mark=mark,
        )
        session.write("y\r")
        _wait_exit(
            exited,
            exit_state,
            session,
            timeout=exit_timeout,
            cancel=cancel,
        )
        code = _final_exit_code(session, exit_state)
        if code != 0:
            raise remove_failed_error("exit", f"sbx secret rm exited with code {code!r}")
    except SecretRemovalCancelled:
        raise
    finally:
        session.close()


def _open_session(
    source: SecretRemoveSource,
    sandbox: str | None,
    on_output: Callable[[str], None],
    on_exit: Callable[[int | None], None],
) -> SecretRemovePty:
    """Открывает сеанс; источники без параметра sandbox (как LoginSource) тоже годятся."""
    parameters = inspect.signature(source.open).parameters
    accepts_kwargs = any(
        parameter.kind is inspect.Parameter.VAR_KEYWORD for parameter in parameters.values()
    )
    if "sandbox" in parameters or accepts_kwargs:
        return source.open(sandbox=sandbox, on_output=on_output, on_exit=on_exit)
    opener = cast(Any, source.open)
    session: SecretRemovePty = opener(on_output=on_output, on_exit=on_exit)
    return session


def _final_exit_code(session: SecretRemovePty, exit_state: dict[str, int | None]) -> int | None:
    with_lock_code = exit_state.get("code")
    if with_lock_code is not None:
        return with_lock_code
    return session.exit_code()


def _wait_for_prompt(
    transcript: Callable[[], str],
    exited: threading.Event,
    exit_state: dict[str, int | None],
    needle: str,
    *,
    timeout: float,
    cancel: threading.Event | None,
    session: SecretRemovePty,
    stage: str,
    mark: int,
) -> str:
    deadline = time.monotonic() + timeout
    while True:
        if cancel is not None and cancel.is_set():
            _interrupt_and_close(session)
            raise SecretRemovalCancelled
        text = transcript()
        if needle in text[mark:]:
            return text
        if exited.is_set():
            code = _final_exit_code(session, exit_state)
            if code not in (0, None):
                raise remove_failed_error(
                    "exit", f"sbx secret rm exited with code {code!r} while waiting for {stage}"
                )
            raise remove_failed_error(
                stage if stage in ("menu", "confirm") else "exit",
                f"sbx secret rm ended before {stage} prompt",
            )
        if time.monotonic() >= deadline:
            raise remove_failed_error(stage, f"timed out waiting for {stage} prompt")
        time.sleep(POLL_INTERVAL_S)


def _wait_exit(
    exited: threading.Event,
    exit_state: dict[str, int | None],
    session: SecretRemovePty,
    *,
    timeout: float,
    cancel: threading.Event | None,
) -> None:
    deadline = time.monotonic() + timeout
    while True:
        if cancel is not None and cancel.is_set():
            _interrupt_and_close(session)
            raise SecretRemovalCancelled
        if exited.is_set() or not session.is_alive():
            return
        if time.monotonic() >= deadline:
            raise remove_failed_error("exit", "timed out waiting for sbx secret rm to exit")
        time.sleep(POLL_INTERVAL_S)


def _interrupt_and_close(session: SecretRemovePty) -> None:
    """Ctrl+C в сеансе (WinPTY) и пауза до завершения; закрытие — в finally."""
    session.ctrl_c()
    deadline = time.monotonic() + CANCEL_GRACE_SEC
    while session.is_alive() and time.monotonic() < deadline:
        time.sleep(POLL_INTERVAL_S)


__all__ = [
    "CANCEL_GRACE_SEC",
    "CONFIRM_PROMPT",
    "CONFIRM_TIMEOUT_S",
    "EXIT_TIMEOUT_S",
    "MENU_PROMPT",
    "MENU_TIMEOUT_S",
    "POLL_INTERVAL_S",
    "SbxSecretRemoveSource",
    "SecretRemovalCancelled",
    "SecretRemovePty",
    "SecretRemoveSource",
    "find_choice_number",
    "remove_failed_error",
    "remove_secret_interactive",
]
