"""Билеты и обмен на cookie: одноразовость, срок, лимит попыток, флаги cookie.

Пункты 10.4.4: повторное использование билета отклоняется; билет старше 60 секунд
отклоняется; cookie недоступна из скрипта; 10 попыток в минуту.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient

from sbx_studio.api.security import BOOTSTRAP_HEADER, STATE_HEADER, STATE_HEADER_VALUE
from sbx_studio.app.auth import AuthService
from sbx_studio.app.state import AppState
from sbx_studio.shared.scrubber import SecretScrubber

# Тестовый пропуск запуска: 256 бит в base64url.
BOOTSTRAP = "b" * 43
STATE_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}


class FakeClock:
    """Подставные часы для проверок времени жизни билета."""

    def __init__(self) -> None:
        self.moment = datetime.now(UTC)

    def __call__(self) -> datetime:
        return self.moment

    def advance(self, seconds: float) -> None:
        self.moment += timedelta(seconds=seconds)


def _issue_ticket(client: TestClient) -> str:
    response = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS)
    assert response.status_code == 200, response.text
    ticket: str = response.json()["ticket"]
    return ticket


def test_ticket_reuse_rejected(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    ticket = _issue_ticket(client)

    first = client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)
    assert first.status_code == 204
    # Тот же билет второй раз — отказ: билет одноразовый (NFR-SEC-02).
    second = client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)
    assert second.status_code == 401
    assert second.json()["error"]["code"] == "auth.ticket_invalid"


def test_expired_ticket_rejected(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    clock = FakeClock()
    state = make_state(
        auth=AuthService(BOOTSTRAP, scrubber=SecretScrubber(), now=clock),
    )
    client = make_client(state)
    ticket = _issue_ticket(client)

    # Билет живёт 60 секунд; ровно на границе ещё действует.
    clock.advance(60)
    ok = client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)
    assert ok.status_code == 204

    ticket2 = _issue_ticket(client)
    clock.advance(61)
    late = client.post("/api/v1/auth/session", json={"ticket": ticket2}, headers=STATE_HEADERS)
    assert late.status_code == 401
    assert late.json()["error"]["code"] == "auth.ticket_invalid"


def test_cookie_is_httponly_strict_and_without_secure(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    ticket = _issue_ticket(client)

    response = client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)
    assert response.status_code == 204
    cookie_header = response.headers["set-cookie"]
    # Cookie недоступна из скрипта и не уходит на чужие сайты; Secure не ставится,
    # потому что транспорт — только петлевой интерфейс (10.4.1).
    assert "sbx_studio_session=" in cookie_header
    assert "httponly" in cookie_header.lower()
    assert "samesite=strict" in cookie_header.lower()
    assert "path=/" in cookie_header.lower()
    assert "secure" not in cookie_header.lower()


def test_ticket_exchange_rate_limited(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    clock = FakeClock()
    state = make_state(
        auth=AuthService(BOOTSTRAP, scrubber=SecretScrubber(), now=clock),
    )
    client = make_client(state)

    for attempt in range(10):
        response = client.post(
            "/api/v1/auth/session", json={"ticket": "no-such-ticket"}, headers=STATE_HEADERS
        )
        assert response.status_code == 401, f"attempt {attempt}"
    # Одиннадцатая попытка в ту же минуту — отказ с кодом auth.rate_limited (10.4.2).
    limited = client.post(
        "/api/v1/auth/session", json={"ticket": "no-such-ticket"}, headers=STATE_HEADERS
    )
    assert limited.status_code == 429
    assert limited.json()["error"]["code"] == "auth.rate_limited"

    # Через минуту окно сдвигается, попытки снова принимаются.
    clock.advance(61)
    retry = client.post(
        "/api/v1/auth/session", json={"ticket": "no-such-ticket"}, headers=STATE_HEADERS
    )
    assert retry.status_code == 401


def test_ticket_issue_requires_bootstrap(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)

    without = client.post("/api/v1/auth/tickets", headers={STATE_HEADER: STATE_HEADER_VALUE})
    assert without.status_code == 401
    assert without.json()["error"]["code"] == "auth.bootstrap_invalid"

    wrong = client.post(
        "/api/v1/auth/tickets",
        headers={STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: "w" * 43},
    )
    assert wrong.status_code == 401

    ok = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS)
    assert ok.status_code == 200
    body = ok.json()
    assert len(body["ticket"]) == 43
    assert body["ticketTtlSec"] == 60


def test_bootstrap_truncated_value_rejected(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    # Совпадение только на точное значение пропуска.
    truncated = client.post(
        "/api/v1/auth/tickets",
        headers={STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP[:42]},
    )
    assert truncated.status_code == 401


def test_rate_limit_not_applied_to_ticket_issue(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    # Лимит 10 в минуту касается только обмена билета, не выдачи (10.4.2).
    state = make_state()
    client = make_client(state)
    for _ in range(12):
        response = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS)
        assert response.status_code == 200


def test_session_info_and_sliding_renewal(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)

    # Без сеанса сведения о нём недоступны (cookie нужна и для GET).
    assert client.get("/api/v1/auth/session").status_code == 401

    ticket = _issue_ticket(client)
    client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)
    info = client.get("/api/v1/auth/session")
    assert info.status_code == 200
    body = info.json()
    assert body["authenticated"] is True
    # Время окончания — метка UTC с миллисекундами (10.9).
    assert body["expiresAt"].endswith("Z")
    datetime.strptime(body["expiresAt"], "%Y-%m-%dT%H:%M:%S.%fZ")

    # Продление при активности: следующий запрос сдвигает время окончания.
    first_expiry = body["expiresAt"]
    client.get("/api/v1/auth/session")
    second_expiry = client.get("/api/v1/auth/session").json()["expiresAt"]
    assert second_expiry >= first_expiry


def test_logout_revokes_session(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    ticket = _issue_ticket(client)
    client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)

    logout = client.post("/api/v1/auth/logout", headers={STATE_HEADER: STATE_HEADER_VALUE})
    assert logout.status_code == 204
    assert "sbx_studio_session=" in logout.headers["set-cookie"]
    # Сеанс отозван: следующий запрос с прежним cookie — отказ.
    assert client.get("/api/v1/auth/session").status_code == 401
