"""Контракт маршрута внешнего терминала песочницы: POST /sandboxes/{name}/terminal."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import cast

import pytest
from fastapi import APIRouter
from fastapi.testclient import TestClient

from sbx_studio.api.app import create_app
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.config import AppConfig
from sbx_studio.app.sandboxes_part import build_sandboxes_part
from sbx_studio.app.state import AppState
from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.platform.terminal import TerminalError, TerminalKind, TerminalWindow
from sbx_studio.sandboxes import terminal as sandbox_terminal
from sbx_studio.sandboxes.terminal import TerminalSession
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import SandboxInfo
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

BOOTSTRAP = "b" * 43
PORT = 8123
PREFIX = "/api/v1"
STATE_HEADER_ONLY = {STATE_HEADER: STATE_HEADER_VALUE}
BOOTSTRAP_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}


def _not_found(name: str) -> SbxError:
    return SbxError(
        "sbx.command_failed",
        {"args": ["inspect", name, "--format", "json"], "exitCode": 1},
        f"inspect {name} failed",
        raw=f"error: sandbox '{name}' not found\n",
        exit_code=1,
    )


class StubClient:
    """Подменённый клиент песочниц: запись в памяти и путь к CLI."""

    def __init__(self, *, prefix: Sequence[str] | None = ("C:/Tools/sbx.exe",)) -> None:
        self.infos: dict[str, SandboxInfo] = {}
        self.prefix = list(prefix) if prefix is not None else None
        self.calls: list[str] = []

    def add(self, name: str, *, workspace: str = "") -> SandboxInfo:
        info = SandboxInfo(name=name, agent="shell", state="running", workspace=workspace)
        self.infos[name] = info
        return info

    def inspect(self, name: str, *, on_output: object = None) -> SandboxInfo:
        del on_output
        self.calls.append(f"inspect:{name}")
        info = self.infos.get(name)
        if info is None:
            raise _not_found(name)
        return info.model_copy(deep=True)


class FakeOpener:
    """Подмена ``open_sandbox_terminal``: запоминает вызов, настоящее окно не открывает."""

    def __init__(self) -> None:
        self.calls: list[dict[str, object]] = []
        self.kind: TerminalKind = "windows_terminal"
        self.error: TerminalError | None = None

    def __call__(
        self,
        prefix: Sequence[str],
        name: str,
        session: TerminalSession,
        *,
        cwd: Path | None = None,
    ) -> TerminalWindow:
        self.calls.append({"prefix": list(prefix), "name": name, "session": session, "cwd": cwd})
        if self.error is not None:
            raise self.error
        return TerminalWindow(kind=self.kind)


@pytest.fixture(autouse=True)
def terminal_opener(monkeypatch: pytest.MonkeyPatch) -> FakeOpener:
    opener = FakeOpener()
    monkeypatch.setattr(sandbox_terminal, "open_sandbox_terminal", opener)
    return opener


class Harness:
    """Каркас API и часть песочниц на заглушке клиента."""

    def __init__(self, tmp_path: Path, *, with_client: bool = True) -> None:
        self.stub = StubClient() if with_client else None
        data_dir = tmp_path / "data"
        self.settings = SettingsStore(data_dir / "settings.json")
        scrubber = SecretScrubber()
        self.engine = OperationEngine(
            EventBus(),
            OperationLogs(data_dir),
            OperationHistory(data_dir),
            scrubber,
            cancel_grace=0.5,
        )
        self.state = AppState(
            version="0.1.0.dev0",
            config=AppConfig.create(data_dir=data_dir, port=PORT),
            settings=self.settings,
            auth=AuthService(BOOTSTRAP, scrubber=scrubber),
            scrubber=scrubber,
            policy=SecurityPolicy(port=PORT),
            port=PORT,
            started_at=utcnow(),
            webui_dir=data_dir / "webui",
        )
        client = cast(SbxApi, self.stub) if self.stub is not None else None
        self.part = build_sandboxes_part(client, engine=self.engine, settings=self.settings)
        versioned = APIRouter()
        versioned.include_router(self.part.router, prefix=PREFIX)
        self.app = create_app(self.state, extra_routers=[versioned])
        self._client = TestClient(self.app, base_url=f"http://127.0.0.1:{PORT}")
        self.http: TestClient = self._client

    def __enter__(self) -> Harness:
        self.http = self._client.__enter__()
        ticket = self.http.post(f"{PREFIX}/auth/tickets", headers=BOOTSTRAP_HEADERS).json()[
            "ticket"
        ]
        exchanged = self.http.post(
            f"{PREFIX}/auth/session",
            json={"ticket": ticket},
            headers=STATE_HEADER_ONLY,
        )
        assert exchanged.status_code == 204
        return self

    def __exit__(self, *exc: object) -> None:
        self._client.__exit__(*exc)


def test_terminal_defaults_to_agent_session(
    tmp_path: Path,
    terminal_opener: FakeOpener,
) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("demo")

        response = h.http.post(
            f"{PREFIX}/sandboxes/demo/terminal",
            json={},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 200
        assert response.json() == {
            "sandbox": "demo",
            "session": "agent",
            "kind": "windows_terminal",
            "command": "sbx run --name demo",
        }
        assert terminal_opener.calls == [
            {"prefix": ["C:/Tools/sbx.exe"], "name": "demo", "session": "agent", "cwd": None}
        ]


@pytest.mark.parametrize(
    ("session", "expected_command"),
    [
        ("shell", "sbx exec -it demo bash"),
        ("opencode", "sbx exec -it demo -- opencode"),
    ],
)
def test_terminal_session_variants(
    tmp_path: Path,
    session: TerminalSession,
    expected_command: str,
) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("demo")

        response = h.http.post(
            f"{PREFIX}/sandboxes/demo/terminal",
            json={"session": session},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 200
        body = response.json()
        assert body["sandbox"] == "demo"
        assert body["session"] == session
        assert body["command"] == expected_command


def test_terminal_unknown_session_rejected(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("demo")

        response = h.http.post(
            f"{PREFIX}/sandboxes/demo/terminal",
            json={"session": "unknown"},
            headers=STATE_HEADER_ONLY,
        )

        # Общий обработчик ошибок проверки запроса отдаёт 400 request.invalid.
        assert response.status_code == 400
        error = response.json()["error"]
        assert error["code"] == "request.invalid"
        assert error["details"][0]["key"] == "session"


def test_terminal_missing_sandbox_is_404(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.post(
            f"{PREFIX}/sandboxes/ghost/terminal",
            json={},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 404
        error = response.json()["error"]
        assert error["code"] == "sandbox.not_found"
        assert error["params"]["name"] == "ghost"


def test_terminal_without_client_is_503(tmp_path: Path) -> None:
    with Harness(tmp_path, with_client=False) as h:
        response = h.http.post(
            f"{PREFIX}/sandboxes/demo/terminal",
            json={},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 503
        assert response.json()["error"]["code"] == "system.no_sbx"


def test_terminal_open_failure_is_503_with_command_hint(
    tmp_path: Path,
    terminal_opener: FakeOpener,
) -> None:
    terminal_opener.error = TerminalError("could not open terminal window: boom")
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("demo")

        response = h.http.post(
            f"{PREFIX}/sandboxes/demo/terminal",
            json={"session": "shell"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 503
        error = response.json()["error"]
        assert error["code"] == "terminal.failed"
        assert error["params"] == {"name": "demo", "session": "shell"}
        assert error["hints"] == ["terminal.hint.command"]
        assert error["technical"] == "could not open terminal window: boom"


def test_terminal_without_cli_is_demo_conflict(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("demo")
        h.stub.prefix = None

        response = h.http.post(
            f"{PREFIX}/sandboxes/demo/terminal",
            json={},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 409
        error = response.json()["error"]
        assert error["code"] == "system.demo"
        assert error["params"] == {"name": "demo"}


def test_terminal_requires_state_header_and_session(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("demo")

        no_header = h.http.post(f"{PREFIX}/sandboxes/demo/terminal", json={})
        assert no_header.status_code == 403
        assert no_header.json()["error"]["code"] == "auth.state_header_required"

        anonymous = TestClient(h.app, base_url=f"http://127.0.0.1:{PORT}")
        refused = anonymous.post(
            f"{PREFIX}/sandboxes/demo/terminal",
            json={},
            headers=STATE_HEADER_ONLY,
        )
        assert refused.status_code == 401
        assert refused.json()["error"]["code"] == "auth.required"
