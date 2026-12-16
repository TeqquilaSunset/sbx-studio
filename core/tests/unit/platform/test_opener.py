"""Открытие ссылки системным браузером: переиспользуемая функция platform.opener."""

from __future__ import annotations

import webbrowser

import pytest

from sbx_studio.platform import opener


def test_open_url_delegates_to_webbrowser(monkeypatch: pytest.MonkeyPatch) -> None:
    opened: list[str] = []

    def fake_open(url: str) -> bool:
        opened.append(url)
        return True

    monkeypatch.setattr(webbrowser, "open", fake_open)

    assert opener.open_url("http://127.0.0.1:4096") is True
    assert opened == ["http://127.0.0.1:4096"]


def test_open_url_returns_false_when_browser_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(webbrowser, "open", lambda _url: False)
    assert opener.open_url("http://127.0.0.1:4096") is False

    def broken(_url: str) -> bool:
        raise OSError("no browser")

    monkeypatch.setattr(webbrowser, "open", broken)
    assert opener.open_url("http://127.0.0.1:4096") is False
