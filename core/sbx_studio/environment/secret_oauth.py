"""OAuth встроенного сервиса в псевдотерминале (FR-SEC-07, T-3.8.3).

``sbx secret set openai --oauth`` открывает страницу входа: CLI печатает
ссылку ``https://…``, завершение входа приходит после подтверждения в браузере.
Сценарий повторяет службу входа (``diagnostics/login.py``): ждём ссылку в
очищенном от VT-последовательностей выводе (``find_login_url``), ждём код
выхода до 5 минут, при отмене — Ctrl+C и закрытие без сирот. Вывод терминала
в журнал операции **не пишется**: в нём бывают коды подтверждения и адреса
страниц аккаунта.

Найденная ссылка отдаётся колбэком ``on_url`` из потока сеанса — обработчик
операции сам переносит вызов в цикл событий и перезаписывает шаг ``start``.

Демо-режим: настоящий ``sbx`` отсутствует — ``DemoOauthSource`` поднимает
``sbx.demo_no_record`` при открытии сеанса, и операция ``secret.oauth``
завершается той же ошибкой, что и меняющие команды ключей.
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Protocol

from sbx_studio.platform.processes import build_child_env
from sbx_studio.platform.pty import DEFAULT_COLS, DEFAULT_ROWS, PtySession
from sbx_studio.sbx.commands.secrets import set_service_oauth_args
from sbx_studio.sbx.interactive import AnsiStripper, find_login_url
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Params

_logger = logging.getLogger(__name__)

#: Ожидание входа — не дольше 5 минут (как у ``sbx login``, FR-ONB-04).
OAUTH_TIMEOUT_S = 300.0

#: Такт опроса буфера вывода, ссылки и события отмены.
POLL_INTERVAL_S = 0.05

#: Сколько ждём завершения после Ctrl+C, прежде чем закрыть сеанс принудительно.
CANCEL_GRACE_SEC = 2.0

#: Значения ``reason`` в ошибке ``secret.oauth_failed``.
OAUTH_REASON_LAUNCH = "launch"
OAUTH_REASON_TIMEOUT = "timeout"
OAUTH_REASON_EXIT = "exit"
OAUTH_REASON_NOT_STORED = "not_stored"


def oauth_failed_error(reason: str, params: Params | None = None, technical: str = "") -> CodeError:
    """Кодированная ошибка неудачи OAuth; текст интерфейса — по ``reason``."""
    body_params: Params = {"reason": reason}
    if params:
        body_params.update(params)
    return CodeError(ErrorBody(code="secret.oauth_failed", params=body_params, technical=technical))


@dataclass(frozen=True, slots=True)
class OauthOutcome:
    """Итог сеанса OAuth: код выхода и найденная ссылка входа (если была)."""

    exit_code: int | None
    login_url: str | None


class OauthCancelled(Exception):
    """Отмена операции во время OAuth; сеанс уже закрыт."""


class OauthPty(Protocol):
    """Сеанс OAuth: ввод, прерывание, закрытие и исход."""

    def write(self, text: str) -> None: ...

    def ctrl_c(self) -> None: ...

    def close(self) -> None: ...

    def is_alive(self) -> bool: ...

    def exit_code(self) -> int | None: ...


class OauthSource(Protocol):
    """Источник сеансов OAuth: настоящий CLI, подделка тестов или демо-отказ."""

    def open(
        self,
        *,
        service: str,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> OauthPty: ...


class SbxServiceOauthSource:
    """Открывает ``sbx secret set <сервис> --oauth`` в псевдотерминале (10.5.5)."""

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

    def oauth_args(self, service: str) -> list[str]:
        """Аргументы сеанса: префикс клиента и команда OAuth (для проверок и журнала)."""
        return [*self._executable, *set_service_oauth_args(service)]

    def open(
        self,
        *,
        service: str,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> OauthPty:
        args = self.oauth_args(service)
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


class DemoOauthSource:
    """Демо-режим: настоящих процессов нет — отказ при открытии сеанса."""

    def open(
        self,
        *,
        service: str,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> OauthPty:
        del on_output, on_exit
        raise SbxError(
            "sbx.demo_no_record",
            {"args": list(set_service_oauth_args(service))},
            f"fake sbx: oauth for {service} is unavailable in demo",
        )


def run_service_oauth(
    source: OauthSource,
    *,
    service: str,
    cancel: threading.Event | None = None,
    timeout: float = OAUTH_TIMEOUT_S,
    poll: float = POLL_INTERVAL_S,
    on_url: Callable[[str], None] | None = None,
) -> OauthOutcome:
    """Ведёт сеанс OAuth до кода выхода или таймаута; отмена — ``OauthCancelled``.

    Блокирующий вызов: из обработчика операции идёт через поток. Ссылка входа,
    когда появилась, отдаётся ``on_url`` (из потока сеанса) и возвращается в
    итоге; вывод терминала наружу больше никуда не передаётся.
    """
    lock = threading.Lock()
    chunks: list[str] = []
    exited = threading.Event()
    exit_state: dict[str, int | None] = {"code": None}
    url_seen: list[str] = []

    def on_output(chunk: str) -> None:
        with lock:
            chunks.append(chunk)

    def on_exit(code: int | None) -> None:
        with lock:
            exit_state["code"] = code
        exited.set()

    def current_url() -> str | None:
        with lock:
            return find_login_url("".join(chunks))

    try:
        session = source.open(service=service, on_output=on_output, on_exit=on_exit)
    except OauthCancelled:
        raise
    except SbxError:
        # Кодированные ошибки CLI (например, демо-отказ sbx.demo_no_record)
        # доходят до операции как есть — их коды знает интерфейс.
        raise
    except Exception as error:
        _logger.warning("oauth session failed to start: %s", type(error).__name__)
        raise oauth_failed_error(
            OAUTH_REASON_LAUNCH,
            technical=f"oauth session failed to start: {type(error).__name__}",
        ) from error

    deadline = time.monotonic() + timeout
    try:
        while True:
            if cancel is not None and cancel.is_set():
                _interrupt_and_close(session)
                raise OauthCancelled
            if not url_seen:
                url = current_url()
                if url is not None:
                    url_seen.append(url)
                    if on_url is not None:
                        try:
                            on_url(url)
                        except Exception:  # наблюдатель не должен ронять сеанс
                            _logger.exception("oauth url observer failed")
            if exited.is_set():
                with lock:
                    code = exit_state.get("code")
                return OauthOutcome(exit_code=code, login_url=url_seen[0] if url_seen else None)
            if time.monotonic() >= deadline:
                _interrupt_and_close(session)
                raise oauth_failed_error(
                    OAUTH_REASON_TIMEOUT,
                    technical="oauth sign-in timed out after 5 minutes",
                )
            time.sleep(poll)
    finally:
        session.close()


def _interrupt_and_close(session: OauthPty) -> None:
    """Ctrl+C в сеансе (WinPTY) и пауза до завершения; закрытие — в finally."""
    session.ctrl_c()
    deadline = time.monotonic() + CANCEL_GRACE_SEC
    while session.is_alive() and time.monotonic() < deadline:
        time.sleep(POLL_INTERVAL_S)


__all__ = [
    "CANCEL_GRACE_SEC",
    "OAUTH_REASON_EXIT",
    "OAUTH_REASON_LAUNCH",
    "OAUTH_REASON_NOT_STORED",
    "OAUTH_REASON_TIMEOUT",
    "OAUTH_TIMEOUT_S",
    "DemoOauthSource",
    "OauthCancelled",
    "OauthOutcome",
    "OauthPty",
    "OauthSource",
    "SbxServiceOauthSource",
    "oauth_failed_error",
    "run_service_oauth",
]
