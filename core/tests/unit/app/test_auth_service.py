"""Служба пропусков: билеты, сеансы, продление, лимит попыток (T-1.2.3, 10.3.3)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from sbx_studio.app.auth import SESSION_TTL_SEC, TICKET_TTL_SEC, AuthService
from sbx_studio.shared.scrubber import SecretScrubber

BOOTSTRAP = "b" * 43


class FakeClock:
    def __init__(self) -> None:
        self.moment = datetime.now(UTC)

    def __call__(self) -> datetime:
        return self.moment

    def advance(self, seconds: float) -> None:
        self.moment += timedelta(seconds=seconds)


def _service() -> AuthService:
    return AuthService(BOOTSTRAP, scrubber=SecretScrubber())


def test_new_token_is_43_chars_base64url() -> None:
    from sbx_studio.app.auth import new_token

    token = new_token()
    assert len(token) == 43
    assert all(char.isalnum() or char in "-_" for char in token)


def test_bootstrap_matches_exact_value_only() -> None:
    service = _service()
    assert service.bootstrap_matches(BOOTSTRAP) is True
    assert service.bootstrap_matches(None) is False
    assert service.bootstrap_matches("") is False
    assert service.bootstrap_matches(BOOTSTRAP[:42]) is False
    assert service.bootstrap_matches(BOOTSTRAP + "x") is False


def test_ticket_is_single_use() -> None:
    service = _service()
    ticket = service.issue_ticket()
    session = service.consume_ticket(ticket)
    assert session is not None
    assert service.consume_ticket(ticket) is None


def test_ticket_expires_after_sixty_seconds() -> None:
    clock = FakeClock()
    service = AuthService(
        BOOTSTRAP, scrubber=SecretScrubber(), now=clock, ticket_ttl_sec=TICKET_TTL_SEC
    )
    ticket = service.issue_ticket()
    clock.advance(59)
    assert service.consume_ticket(ticket) is not None

    ticket2 = service.issue_ticket()
    clock.advance(TICKET_TTL_SEC + 1)
    assert service.consume_ticket(ticket2) is None


def test_session_renewed_on_activity() -> None:
    clock = FakeClock()
    service = AuthService(BOOTSTRAP, scrubber=SecretScrubber(), now=clock)
    ticket = service.issue_ticket()
    session = service.consume_ticket(ticket)
    assert session is not None
    first_expiry = session.expires_at

    clock.advance(3600)
    renewed = service.authenticate(session.token)
    assert renewed is not None
    # Время окончания сдвинулось: 12 часов от последней активности.
    assert renewed.expires_at > first_expiry


def test_session_expires_without_activity() -> None:
    clock = FakeClock()
    service = AuthService(
        BOOTSTRAP, scrubber=SecretScrubber(), now=clock, session_ttl_sec=SESSION_TTL_SEC
    )
    ticket = service.issue_ticket()
    session = service.consume_ticket(ticket)
    assert session is not None

    clock.advance(SESSION_TTL_SEC + 1)
    assert service.authenticate(session.token) is None


def test_revoke_kills_session() -> None:
    service = _service()
    ticket = service.issue_ticket()
    session = service.consume_ticket(ticket)
    assert session is not None
    service.revoke(session.token)
    assert service.authenticate(session.token) is None


def test_attempt_limit_is_ten_per_minute() -> None:
    clock = FakeClock()
    service = AuthService(BOOTSTRAP, scrubber=SecretScrubber(), now=clock)
    for _ in range(10):
        assert service.register_attempt() is True
    assert service.register_attempt() is False

    clock.advance(61)
    assert service.register_attempt() is True


def test_secrets_registered_in_scrubber() -> None:
    scrubber = SecretScrubber()
    service = AuthService(BOOTSTRAP, scrubber=scrubber)
    assert scrubber.contains_registered(BOOTSTRAP) is True

    ticket = service.issue_ticket()
    assert scrubber.contains_registered(ticket) is True

    session = service.consume_ticket(ticket)
    assert session is not None
    assert scrubber.contains_registered(session.token) is True
    # После выхода значение больше не скрывается как секрет.
    service.revoke(session.token)
    assert scrubber.contains_registered(session.token) is False
