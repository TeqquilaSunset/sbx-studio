"""Сокрытие секретов и личных данных (NFR-SEC, NFR-OBS-04): в архиве не остаётся персона."""

from __future__ import annotations

from sbx_studio.diagnostics.redaction import redact_text
from sbx_studio.shared.scrubber import SecretScrubber

HOME = "C:\\Users\\tester"
USER = "tester"
HOST = "TESTMACHINE"


def _prepare(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    """Окружение под правилами персона: домашний каталог, имя, машина."""
    monkeypatch.setenv("USERPROFILE", HOME)
    monkeypatch.setenv("USERNAME", USER)
    monkeypatch.setenv("COMPUTERNAME", HOST)
    monkeypatch.setenv("USERDOMAIN", HOST)


def test_home_masked_in_all_shapes(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    _prepare(monkeypatch, tmp_path)
    text = (
        f"logs at {HOME}\\AppData and {HOME.replace(chr(92), chr(47))}/AppData "
        f"and {HOME.replace(chr(92), chr(92) + chr(92))} in json"
    )
    clean, counts = redact_text(text)
    assert "tester" not in clean.lower()
    assert HOME not in clean
    assert counts.get("home", 0) >= 2
    assert "%USERPROFILE%" in clean


def test_username_and_host_masked(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    _prepare(monkeypatch, tmp_path)
    clean, counts = redact_text("user tester logged in on TESTMACHINE (host TESTMACHINE)")
    assert "tester" not in clean
    assert "TESTMACHINE" not in clean
    assert counts.get("user", 0) >= 1
    assert counts.get("host", 0) >= 1


def test_email_mac_ip_masked_loopback_kept(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    _prepare(monkeypatch, tmp_path)
    text = "mail a.b@example.com mac 01:23:45:67:89:AB ip 10.1.2.3 but 127.0.0.1 kept"
    clean, counts = redact_text(text)
    assert "a.b@example.com" not in clean
    assert "01:23:45:67:89:AB" not in clean
    assert "10.1.2.3" not in clean
    assert "127.0.0.1" in clean
    assert counts.get("email") == 1
    assert counts.get("mac") == 1
    assert counts.get("ip") == 1


def test_secrets_masked_digest_kept(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    _prepare(monkeypatch, tmp_path)
    text = (
        "token sk-proj-abcdef1234567890abcdef and ghp_abcdef1234567890abcdef "
        "dckr_pat_abcdef123456 jwt eyJheader.payloadpart123.sigpart12345 "
        "image sha256:0123456789abcdef0123456789abcdef"
    )
    clean, counts = redact_text(text)
    assert "sk-proj-abcdef" not in clean
    assert "ghp_abcdef" not in clean
    assert "dckr_pat_abcdef" not in clean
    assert "eyJhb" not in clean
    # Хеш-суммы образов — идентификаторы, не секреты.
    assert "sha256:0123456789abcdef0123456789abcdef" in clean
    assert counts.get("key", 0) >= 3


def test_registered_value_masked(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    _prepare(monkeypatch, tmp_path)
    scrubber = SecretScrubber()
    scrubber.register("super-secret-value-42")
    clean, _counts = redact_text("the value is super-secret-value-42 in the log", scrubber=scrubber)
    assert "super-secret-value-42" not in clean


def test_credentials_masked_in_url_and_json(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    _prepare(monkeypatch, tmp_path)
    text = (
        'proxy: "http://vale:topsecret@proxy.local:3128" and\n'
        '{"password": "hunter2", "url": "https://ok@host", "name": "plain"}'
    )
    clean, counts = redact_text(text, credentials=True)
    assert "topsecret" not in clean
    assert "hunter2" not in clean
    assert "vale:" in clean  # имя пользователя в адресе остаётся
    assert '"plain"' in clean  # обычные значения не трогаются
    assert counts.get("credentials", 0) >= 2


def test_credentials_not_masked_without_flag(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    _prepare(monkeypatch, tmp_path)
    clean, counts = redact_text('{"password": "hunter2"}')
    assert "hunter2" in clean
    assert counts.get("credentials") is None


def test_nothing_to_redact_gives_empty_counts(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    _prepare(monkeypatch, tmp_path)
    clean, counts = redact_text("nothing personal here\njust logs\n")
    assert clean == "nothing personal here\njust logs\n"
    assert counts == {}
