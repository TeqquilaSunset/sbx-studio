"""Служба входа (FR-ONB-04): статусы на поддельном источнике, сокрытие, таймаут, остановка.

Настоящих процессов нет: источник — подделка, завершающаяся по команде теста;
время подменяется часами (таймаут 5 минут проверяется сдвигом).
"""

from __future__ import annotations

import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from sbx_studio.diagnostics.login import (
    EXPIRY_POLL_SEC,
    LOGIN_TOPIC,
    LoginService,
    LoginSessionInfo,
)
from sbx_studio.sbx.models import DiagnoseCheck, DiagnoseReport
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber

WAIT_TIMEOUT_S = 10.0
POLL_INTERVAL_S = 0.05


class Clock:
    """Подменные часы: тест двигает время вперёд (таймаут 5 минут — FR-ONB-04)."""

    def __init__(self) -> None:
        self.now = datetime.now(UTC)

    def __call__(self) -> datetime:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now = self.now + timedelta(seconds=seconds)


class FakeLoginPty:
    """Сессия-подделка: вывод по сценарию, завершение по команде теста."""

    def __init__(
        self,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> None:
        self._on_output = on_output
        self._on_exit = on_exit
        self.written: list[str] = []
        self.ctrl_c_calls = 0
        self.resizes: list[tuple[int, int]] = []
        self.close_calls = 0
        self._exit_code: int | None = None

    def finish(self, exit_code: int) -> None:
        """Завершает сессию, как это делает настоящий процесс."""
        self._exit_code = exit_code
        self._on_exit(exit_code)

    def emit(self, text: str) -> None:
        self._on_output(text)

    def write(self, text: str) -> None:
        self.written.append(text)

    def ctrl_c(self) -> None:
        self.ctrl_c_calls += 1

    def resize(self, rows: int, cols: int) -> None:
        self.resizes.append((rows, cols))

    def close(self) -> None:
        self.close_calls += 1

    def is_alive(self) -> bool:
        return self._exit_code is None

    def exit_code(self) -> int | None:
        return self._exit_code


class FakeSource:
    """Источник сессий-подделок: последняя сессия доступна тесту."""

    def __init__(self) -> None:
        self._last: FakeLoginPty | None = None

    @property
    def last(self) -> FakeLoginPty:
        """Открытая сессия; обращение до start() — ошибка теста."""
        assert self._last is not None, "no session opened yet"
        return self._last

    def open(
        self,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> FakeLoginPty:
        self._last = FakeLoginPty(on_output, on_exit)
        return self._last


def _report(authenticated: bool) -> DiagnoseReport:
    status = "pass" if authenticated else "fail"
    return DiagnoseReport(
        checks=[DiagnoseCheck(id="authentication", name="Authentication", status=status)]
    )


class FakeDiagnose:
    """Подделка ``sbx diagnose``: отвечает по сценарию, считает вызовы."""

    def __init__(self, authenticated: bool = True) -> None:
        self.authenticated = authenticated
        self.calls = 0

    def __call__(self) -> DiagnoseReport:
        self.calls += 1
        return _report(self.authenticated)


class Events:
    """Копит опубликованные конверты."""

    def __init__(self) -> None:
        self.items: list[tuple[str, dict[str, Any]]] = []

    def __call__(self, kind: str, data: dict[str, Any]) -> None:
        self.items.append((kind, data))

    def sessions(self) -> list[dict[str, Any]]:
        return [data["session"] for _, data in self.items if "session" in data]

    def texts(self) -> list[str]:
        return [data["text"] for _, data in self.items if "text" in data]


def wait_until(predicate: Callable[[], bool], timeout: float = WAIT_TIMEOUT_S) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(POLL_INTERVAL_S)
    return False


def wait_status(service: LoginService, status: str) -> bool:
    """Ждёт, пока активная сессия окажется в заданном статусе."""
    return wait_until(lambda: (info := service.current()) is not None and info.status == status)


def make_service(
    source: FakeSource | None = None,
    diagnose: FakeDiagnose | None = None,
    events: Events | None = None,
    scrubber: SecretScrubber | None = None,
    clock: Clock | None = None,
) -> tuple[LoginService, FakeSource, FakeDiagnose, Events]:
    source = source or FakeSource()
    diagnose = diagnose or FakeDiagnose()
    events = events or Events()
    service = LoginService(
        source=source,
        diagnose=diagnose,
        scrubber=scrubber,
        publish=events,
        clock=clock or Clock(),
    )
    return service, source, diagnose, events


# --- успешный вход -----------------------------------------------------------


def test_successful_login_runs_diagnose() -> None:
    """Процесс завершился, diagnose: authentication pass — статус authenticated."""
    events = Events()
    service, source, diagnose, _ = make_service(diagnose=FakeDiagnose(True), events=events)
    session = service.start()
    assert session.status == "pending"
    assert session.expires_at is not None

    source.last.emit("  Your browser will now be opened to:\r\n")
    source.last.emit("  https://login.docker.com/activate?user_code=XXXX-XXXX\r\n")
    source.last.finish(0)

    assert wait_status(service, "authenticated")
    assert diagnose.calls == 1
    current = service.current()
    assert current is not None
    assert current.auth_url == "https://login.docker.com/activate?user_code=XXXX-XXXX"
    assert current.finished_at is not None
    assert current.error is None
    statuses = [item["status"] for item in events.sessions()]
    assert statuses[-1] == "authenticated"


def test_login_failure_reported_with_tail() -> None:
    """diagnose: authentication fail — статус failed, код login.failed, хвост вывода."""
    source = FakeSource()
    service, _, diagnose, _ = make_service(source=source, diagnose=FakeDiagnose(False))
    service.start()
    source.last.emit("  Waiting for authentication...\r\n")
    source.last.finish(0)

    assert wait_status(service, "failed")
    current = service.current()
    assert current is not None
    assert current.error is not None
    assert current.error.code == "login.failed"
    assert current.error.params["exitCode"] == 0
    assert "Waiting for authentication..." in "".join(current.tail)
    assert diagnose.calls == 1


def test_diagnose_failure_is_failed_login() -> None:
    """Сбой самой diagnose не роняет службу: статус failed с кодом login.failed."""

    def broken_diagnose() -> DiagnoseReport:
        raise RuntimeError("sbx is gone")

    source = FakeSource()
    service = LoginService(source=source, diagnose=broken_diagnose, publish=Events())
    service.start()
    source.last.finish(1)
    assert wait_status(service, "failed")
    current = service.current()
    assert current is not None
    assert current.error is not None
    assert current.error.code == "login.failed"


# --- события, сокрытие, хвост ------------------------------------------------


def test_output_events_carry_session_and_text() -> None:
    """Вывод уходит событиями темы login: конверт {session, text}."""
    events = Events()
    source = FakeSource()
    service, _, _, _ = make_service(source=source, events=events)
    service.start()
    source.last.emit("  Waiting for authentication...\r\n")
    kinds = [kind for kind, _ in events.items]
    assert kinds == [LOGIN_TOPIC, LOGIN_TOPIC]  # старт (состояние) и вывод
    assert events.texts() == ["  Waiting for authentication...\r\n"]
    assert events.sessions()[-1]["status"] == "pending"


def test_output_is_scrubbed() -> None:
    """Значение ключа, похожее на токен, в событиях и хвосте скрыто (NFR-SEC-07)."""
    scrubber = SecretScrubber()
    source = FakeSource()
    events = Events()
    service, _, _, _ = make_service(source=source, events=events, scrubber=scrubber)
    service.start()
    secret_line = "token=ghp_0123456789abcdefghijklmnopqrst"
    source.last.emit(secret_line + "\r\n")
    assert wait_until(lambda: bool(events.texts()))
    delivered = events.texts()[-1]
    assert "ghp_0123456789" not in delivered
    assert "***" in delivered
    current = service.current()
    assert current is not None
    assert "ghp_0123456789" not in "".join(current.tail)


def test_auth_url_appears_in_state() -> None:
    """Ссылка входа попадает в состояние сессии и в событие смены состояния."""
    events = Events()
    source = FakeSource()
    service, _, _, _ = make_service(source=source, events=events)
    service.start()
    source.last.emit("https://login.docker.com/activate?user_code=XXXX-XXXX\r\n")
    assert wait_until(lambda: (info := service.current()) is not None and info.auth_url is not None)
    with_url = [item for item in events.sessions() if item.get("authUrl")]
    assert with_url, "url change event was not published"


def test_late_output_after_finish_is_dropped() -> None:
    """Поздний кусок после завершения сессии не публикуется и не меняет хвост."""
    events = Events()
    source = FakeSource()
    service, _, _, _ = make_service(source=source, events=events)
    service.start()
    source.last.emit("before\r\n")
    source.last.finish(0)
    assert wait_status(service, "authenticated")
    texts_before = len(events.texts())
    source.last.emit("after\r\n")
    assert len(events.texts()) == texts_before


# --- ввод, размер, отмена ------------------------------------------------------


def test_send_input_appends_cr_and_ctrl_c_intercepts() -> None:
    """Строки ввода завершаются CR (10.5.5); \\u0003 уходит как прерывание."""
    source = FakeSource()
    service, _, _, _ = make_service(source=source)
    session = service.start()
    service.send_input(session.id, "who\r")
    service.send_input(session.id, "who")
    service.send_input(session.id, "\u0003")
    handle = source.last
    assert handle is not None
    assert handle.written == ["who\r", "who\r"]
    assert handle.ctrl_c_calls == 1


def test_resize_reaches_session() -> None:
    source = FakeSource()
    service, _, _, _ = make_service(source=source)
    session = service.start()
    service.resize(session.id, cols=132, rows=42)
    assert source.last is not None
    assert source.last.resizes == [(42, 132)]


def test_cancel_sends_ctrl_c_and_closes() -> None:
    """Отмена: Ctrl+C, затем закрытие; статус cancelled, diagnose не выполняется."""
    source = FakeSource()
    diagnose = FakeDiagnose(True)
    events = Events()
    service, _, _, _ = make_service(source=source, diagnose=diagnose, events=events)
    session = service.start()
    cancelled = service.cancel(session.id)
    assert cancelled.status == "cancelled"
    assert cancelled.error is None
    assert cancelled.finished_at is not None
    handle = source.last
    assert handle is not None
    assert handle.ctrl_c_calls == 1
    assert handle.close_calls >= 1
    assert diagnose.calls == 0
    assert [item["status"] for item in events.sessions()][-1] == "cancelled"


def test_cancel_unknown_session_is_coded_error() -> None:
    service, _, _, _ = make_service()
    with pytest.raises(CodeError) as excinfo:
        service.cancel("login-absent")
    assert excinfo.value.body.code == "login.not_found"


def test_cancel_finished_session_is_idempotent() -> None:
    source = FakeSource()
    service, _, _, _ = make_service(source=source)
    session = service.start()
    first = service.cancel(session.id)
    second = service.cancel(session.id)
    assert second.id == first.id
    assert second.status == "cancelled"
    handle = source.last
    assert handle is not None
    assert handle.close_calls == 1  # второй вызов сессию уже не закрывает


# --- таймаут и повторы ---------------------------------------------------------


def test_repeated_start_conflicts() -> None:
    """Активная сессия: повторный запуск — 409 login.already_running."""
    service, _, _, _ = make_service()
    service.start()
    with pytest.raises(CodeError) as excinfo:
        service.start()
    assert excinfo.value.body.code == "login.already_running"


def test_start_after_finished_session_is_allowed() -> None:
    """Повтор после неудачи разрешён (FR-ONB-04: есть повтор)."""
    source = FakeSource()
    service, _, _, _ = make_service(source=source)
    first = service.start()
    service.cancel(first.id)
    second = service.start()
    assert second.id != first.id
    assert second.status == "pending"
    current = service.current()
    assert current is not None
    assert current.id == second.id


def test_expiration_after_timeout() -> None:
    """Таймаут 5 минут: сдвиг часов переводит сессию в expired, повтор разрешён."""
    clock = Clock()
    service, source, _, _ = make_service(clock=clock)
    session = service.start()
    current = service.current()
    assert current is not None
    assert current.status == "pending"

    clock.advance(301.0)  # дедлайн сессии позади
    assert wait_status(service, "expired")
    current = service.current()
    assert current is not None
    assert current.error is not None
    assert current.error.code == "login.expired"
    handle = source.last
    assert handle is not None
    assert handle.close_calls >= 1
    # После истечения можно повторить.
    next_session = service.start()
    assert next_session.status == "pending"
    assert next_session.id != session.id


def test_expired_session_rejects_input() -> None:
    """Ввод в сессию, которой больше нет, — кодированная ошибка."""
    clock = Clock()
    service, _, _, _ = make_service(clock=clock)
    session = service.start()
    clock.advance(301.0)
    assert wait_until(
        lambda: (info := service.current()) is not None and info.status == "expired",
        timeout=EXPIRY_POLL_SEC * 10,
    )
    with pytest.raises(CodeError) as excinfo:
        service.send_input(session.id, "hi")
    assert excinfo.value.body.code == "login.not_active"


# --- остановка ядра --------------------------------------------------------------


def test_shutdown_closes_active_session() -> None:
    """Остановка ядра закрывает активную сессию без сирот; активных больше нет."""
    source = FakeSource()
    service, _, _, _ = make_service(source=source)
    session = service.start()
    service.shutdown()
    current = service.current()
    assert current is not None
    assert current.status == "cancelled"
    handle = source.last
    assert handle is not None
    assert handle.close_calls >= 1
    with pytest.raises(CodeError):
        service.send_input(session.id, "x")


def test_shutdown_without_session_is_noop() -> None:
    service, _, _, _ = make_service()
    service.shutdown()
    assert service.current() is None


def test_session_info_shape() -> None:
    """Модель в JSON: camelCase-поля, время с миллисекундами и Z (раздел 10.9)."""
    info = LoginSessionInfo(
        id="login-abc",
        status="pending",
        started_at=datetime(2026, 12, 15, 12, 0, 0, 500_000, tzinfo=UTC),
    )
    dumped = info.model_dump(mode="json", by_alias=True)
    assert dumped["startedAt"] == "2026-12-15T12:00:00.500Z"
    assert dumped["authUrl"] is None
    assert dumped["expiresAt"] is None
    assert dumped["tail"] == []


# --- сброс состояния входа (T-3.6.5: после выхода из Docker) ------------------


def test_reset_state_clears_finished_session() -> None:
    """Сохранённый итог прежнего входа сбрасывается: интерфейс видит «входа не было»."""
    source = FakeSource()
    service, _, _diagnose, _ = make_service(source=source, diagnose=FakeDiagnose(True))
    service.start()
    source.last.finish(0)
    assert wait_status(service, "authenticated")

    service.reset_state()

    assert service.current() is None


def test_reset_state_keeps_active_session() -> None:
    """Активная сессия не трогается: ею владеет пользователь."""
    source = FakeSource()
    service, _, _, _ = make_service(source=source)
    session = service.start()

    service.reset_state()

    current = service.current()
    assert current is not None
    assert current.id == session.id
    assert current.status == "pending"
