"""Источник сеансов ``sbx mcp auth`` в псевдотерминале: аргументы, ссылка, исходы (T-3.7.7)."""

from __future__ import annotations

import threading
from collections.abc import Sequence
from typing import Any

import pytest

from sbx_studio.mcp import oauth as oauth_module
from sbx_studio.mcp.oauth import (
    DemoMcpOauthSource,
    McpOauthOutcome,
    SbxMcpOauthSource,
    find_auth_url,
)
from sbx_studio.sbx.interactive import find_login_url
from sbx_studio.sbx.parsers import SbxError

AUTH_URL = "https://auth.example.test/oauth/authorize?code=abc123"


class _FakeSession:
    """Псевдотерминал-заглушка: отдаёт заданный вывод, код выхода, жив ли процесс."""

    def __init__(
        self,
        args: Sequence[str],
        *,
        chunks: Sequence[str] = (),
        code: int | None = 0,
        alive: bool = False,
        **kwargs: Any,
    ) -> None:
        self.args = list(args)
        self.kwargs = kwargs
        self.closed = False
        self.ctrl_c_calls = 0
        self._alive = alive
        self._exit_code = code
        output = kwargs.get("on_output")
        on_exit = kwargs.get("on_exit")
        for chunk in chunks:
            if output is not None:
                output(chunk)
        if not alive and on_exit is not None:
            on_exit(code)

    def write(self, text: str) -> None:
        del text

    def ctrl_c(self) -> None:
        self.ctrl_c_calls += 1
        self._alive = False

    def close(self) -> None:
        self.closed = True
        self._alive = False

    def is_alive(self) -> bool:
        return self._alive

    def exit_code(self) -> int | None:
        return self._exit_code


def _install(monkeypatch: pytest.MonkeyPatch, **config: Any) -> list[_FakeSession]:
    created: list[_FakeSession] = []

    def factory(args: Sequence[str], **kwargs: Any) -> _FakeSession:
        session = _FakeSession(args, **config, **kwargs)
        created.append(session)
        return session

    monkeypatch.setattr(oauth_module, "PtySession", factory)
    return created


def test_find_auth_url_matches_login_url() -> None:
    text = f"Open the browser: {AUTH_URL}\r\n"
    assert find_auth_url(text) == AUTH_URL
    assert find_auth_url(text) == find_login_url(text)
    assert find_auth_url("no link here") is None


def test_oauth_args_include_prefix_scopes_and_no_scope() -> None:
    source = SbxMcpOauthSource(executable=["python", "fake_sbx.py"])
    assert source.oauth_args("demo-remote") == [
        "python",
        "fake_sbx.py",
        "mcp",
        "auth",
        "demo-remote",
    ]
    assert source.oauth_args("demo-remote", ["read", "write"]) == [
        "python",
        "fake_sbx.py",
        "mcp",
        "auth",
        "demo-remote",
        "--scope",
        "read",
        "--scope",
        "write",
    ]
    assert source.oauth_args("demo-remote", ["read"], True) == [
        "python",
        "fake_sbx.py",
        "mcp",
        "auth",
        "demo-remote",
        "--scope",
        "read",
        "--no-scope",
    ]
    assert SbxMcpOauthSource().oauth_args("demo-remote", no_scope=True) == [
        "sbx",
        "mcp",
        "auth",
        "demo-remote",
        "--no-scope",
    ]


def test_source_run_emits_stripped_url_and_exit_code(monkeypatch: pytest.MonkeyPatch) -> None:
    created = _install(
        monkeypatch,
        chunks=[f"Sign in: \x1b[32m{AUTH_URL}\x1b[0m\r\n"],
        code=0,
    )
    source = SbxMcpOauthSource(executable="sbx")
    outputs: list[str] = []
    urls: list[str] = []

    outcome = source.run(
        "demo-remote",
        ["read"],
        False,
        timeout=1.0,
        on_output=outputs.append,
        on_url=urls.append,
    )

    assert outcome == McpOauthOutcome(exit_code=0, reason=None)
    assert urls == [AUTH_URL]
    assert outputs and "\x1b" not in outputs[0]
    assert len(created) == 1
    session = created[0]
    assert session.args == ["sbx", "mcp", "auth", "demo-remote", "--scope", "read"]
    assert session.closed is True
    assert "env" in session.kwargs and "on_exit" in session.kwargs


def test_source_run_nonzero_exit_code(monkeypatch: pytest.MonkeyPatch) -> None:
    _install(monkeypatch, chunks=[], code=3)
    source = SbxMcpOauthSource()
    urls: list[str] = []
    outcome = source.run("demo-remote", [], False, timeout=1.0, on_url=urls.append)
    assert outcome == McpOauthOutcome(exit_code=3, reason=None)
    assert urls == []


def test_source_run_timeout_interrupts_and_closes(monkeypatch: pytest.MonkeyPatch) -> None:
    created = _install(monkeypatch, chunks=[], alive=True)
    source = SbxMcpOauthSource()

    outcome = source.run("demo-remote", [], False, timeout=0.01)

    assert outcome == McpOauthOutcome(exit_code=None, reason="timeout")
    session = created[0]
    assert session.ctrl_c_calls >= 1
    assert session.closed is True


def test_source_run_cancelled_interrupts_and_closes(monkeypatch: pytest.MonkeyPatch) -> None:
    created = _install(monkeypatch, chunks=[], alive=True)
    source = SbxMcpOauthSource()
    cancel = threading.Event()
    cancel.set()

    outcome = source.run("demo-remote", [], False, timeout=5.0, cancel=cancel)

    assert outcome == McpOauthOutcome(exit_code=None, reason="cancelled")
    session = created[0]
    assert session.ctrl_c_calls >= 1
    assert session.closed is True


def test_demo_source_raises_no_record() -> None:
    source = DemoMcpOauthSource()
    with pytest.raises(SbxError) as caught:
        source.run("demo-remote", ["read"], False)
    assert caught.value.body.code == "sbx.demo_no_record"
    assert caught.value.body.params["args"] == [
        "mcp",
        "auth",
        "demo-remote",
        "--scope",
        "read",
    ]
