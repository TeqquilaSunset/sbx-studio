"""Контракт маршрутов файлов песочницы и журнала агента через приложение (FR-SBX-06)."""

from __future__ import annotations

from pathlib import Path
from typing import cast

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
from sbx_studio.sandboxes.files import AGENT_LOG_PATH, DEFAULT_LOG_LINES
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.sandboxes import SandboxCommandResult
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

HOME_OUTPUT = (
    "d\t4096\t1797477065.0000000000\t\t\n"
    "d\t4096\t1797477065.0000000000\t\tworkspace\n"
    "f\t6\t1797477066.0000000000\t\tфайл.txt\n"
    "l\t13\t1797477066.0000000000\t/etc/hostname\tссылка\n"
)
ROOT_OUTPUT = "d\t4096\t1797477065.0000000000\t\t\n"


def _not_found(name: str) -> SbxError:
    return SbxError(
        "sbx.command_failed",
        {"args": ["inspect", name, "--format", "json"], "exitCode": 1},
        f"inspect {name} failed",
        raw=f"error: sandbox '{name}' not found\n",
        exit_code=1,
    )


class StubClient:
    """Подменённый клиент песочниц: состояние и вывод команд в памяти."""

    def __init__(self) -> None:
        self.infos: dict[str, SandboxInfo] = {}
        self.list_dir_calls: list[tuple[str, str]] = []
        self.tail_calls: list[tuple[str, str, int]] = []
        self.tail_missing = False

    def add(self, name: str, *, state: str = "stopped") -> SandboxInfo:
        info = SandboxInfo(name=name, agent="shell", state=state)
        self.infos[name] = info
        return info

    def inspect(self, name: str, *, on_output: object = None) -> SandboxInfo:
        del on_output
        info = self.infos.get(name)
        if info is None:
            raise _not_found(name)
        return info.model_copy(deep=True)

    def list_dir(
        self, sandbox: str, path: str, *, on_output: object = None
    ) -> SandboxCommandResult:
        del on_output
        self.list_dir_calls.append((sandbox, path))
        if path == "/":
            return SandboxCommandResult(exit_code=0, stdout=ROOT_OUTPUT, stderr="")
        if path == "/home/agent":
            return SandboxCommandResult(exit_code=0, stdout=HOME_OUTPUT, stderr="")
        return SandboxCommandResult(
            exit_code=1,
            stdout="",
            stderr=f"find: '{path}': No such file or directory\n",
        )

    def read_file_tail(
        self, sandbox: str, path: str, limit: int, *, on_output: object = None
    ) -> SandboxCommandResult:
        del on_output
        self.tail_calls.append((sandbox, path, limit))
        if path == AGENT_LOG_PATH:
            if self.tail_missing:
                return SandboxCommandResult(
                    exit_code=1,
                    stdout="",
                    stderr=(f"tail: cannot open '{path}' for reading: No such file or directory\n"),
                )
            lines = ["line 1", "line 2", "line 3"][:limit]
            return SandboxCommandResult(
                exit_code=0,
                stdout="".join(f"{line}\n" for line in lines),
                stderr="",
            )
        return SandboxCommandResult(
            exit_code=1,
            stdout="",
            stderr=f"tail: cannot open '{path}' for reading: No such file or directory\n",
        )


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
        self._client = TestClient(
            create_app(self.state, extra_routers=[versioned]),
            base_url=f"http://127.0.0.1:{PORT}",
        )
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


def test_files_route_returns_listing(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("demo", state="running")

        response = h.http.get(f"{PREFIX}/sandboxes/demo/files", params={"path": "/home/agent"})

        assert response.status_code == 200
        assert response.json() == {
            "sandbox": "demo",
            "path": "/home/agent",
            "parent": "/home",
            "entries": [
                {
                    "name": "workspace",
                    "kind": "dir",
                    "size": None,
                    "modifiedAt": 1797477065.0,
                    "target": None,
                },
                {
                    "name": "ссылка",
                    "kind": "link",
                    "size": None,
                    "modifiedAt": 1797477066.0,
                    "target": "/etc/hostname",
                },
                {
                    "name": "файл.txt",
                    "kind": "file",
                    "size": 6,
                    "modifiedAt": 1797477066.0,
                    "target": None,
                },
            ],
        }
        assert h.stub.list_dir_calls == [("demo", "/home/agent")]

        root = h.http.get(f"{PREFIX}/sandboxes/demo/files")
        assert root.status_code == 200
        assert root.json() == {
            "sandbox": "demo",
            "path": "/",
            "parent": None,
            "entries": [],
        }
        assert h.stub.list_dir_calls[-1] == ("demo", "/")


def test_files_route_rejects_relative_path(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("demo", state="running")

        response = h.http.get(f"{PREFIX}/sandboxes/demo/files", params={"path": "home/agent"})

        assert response.status_code == 409
        error = response.json()["error"]
        assert error["code"] == "sandbox.files.path_invalid"
        assert error["params"] == {"path": "home/agent", "reason": "relative"}
        assert h.stub.list_dir_calls == []


def test_files_route_unknown_path_is_409(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("demo", state="running")

        response = h.http.get(
            f"{PREFIX}/sandboxes/demo/files",
            params={"path": "/home/agent/нет-такого"},
        )

        assert response.status_code == 409
        error = response.json()["error"]
        assert error["code"] == "sandbox.files.not_found"
        assert error["params"] == {"path": "/home/agent/нет-такого"}


def test_files_route_stopped_sandbox_is_409_not_running(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("demo", state="stopped")

        response = h.http.get(f"{PREFIX}/sandboxes/demo/files")

        assert response.status_code == 409
        error = response.json()["error"]
        assert error["code"] == "sandbox.not_running"
        assert error["params"] == {"name": "demo", "state": "stopped"}
        assert "sandbox.hint.start_first" in error["hints"]
        assert h.stub.list_dir_calls == []


def test_files_and_log_missing_sandbox_is_404(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        for path in (
            f"{PREFIX}/sandboxes/ghost/files",
            f"{PREFIX}/sandboxes/ghost/agent-log",
        ):
            response = h.http.get(path)
            assert response.status_code == 404, path
            error = response.json()["error"]
            assert error["code"] == "sandbox.not_found"
            assert error["params"]["name"] == "ghost"


def test_files_and_log_routes_are_503_without_client(tmp_path: Path) -> None:
    with Harness(tmp_path, with_client=False) as h:
        for path in (
            f"{PREFIX}/sandboxes/demo/files",
            f"{PREFIX}/sandboxes/demo/agent-log",
        ):
            response = h.http.get(path)
            assert response.status_code == 503, path
            assert response.json()["error"]["code"] == "system.no_sbx"


def test_agent_log_route_returns_lines_and_limit(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("demo", state="running")

        response = h.http.get(f"{PREFIX}/sandboxes/demo/agent-log")

        assert response.status_code == 200
        assert response.json() == {
            "sandbox": "demo",
            "path": AGENT_LOG_PATH,
            "exists": True,
            "lines": ["line 1", "line 2", "line 3"],
        }
        assert h.stub.tail_calls == [("demo", AGENT_LOG_PATH, DEFAULT_LOG_LINES)]

        limited = h.http.get(f"{PREFIX}/sandboxes/demo/agent-log", params={"limit": 2})
        assert limited.status_code == 200
        assert limited.json()["lines"] == ["line 1", "line 2"]
        assert h.stub.tail_calls[-1] == ("demo", AGENT_LOG_PATH, 2)


def test_agent_log_limit_bounds_are_validated(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("demo", state="running")

        # Общий обработчик ошибок валидации отдаёт 400 request.invalid — как у остальных маршрутов.
        for limit in (0, 5000):
            response = h.http.get(f"{PREFIX}/sandboxes/demo/agent-log", params={"limit": limit})
            assert response.status_code == 400, limit
            error = response.json()["error"]
            assert error["code"] == "request.invalid"
            assert error["details"][0]["key"] == "query.limit"
        assert h.stub.tail_calls == []


def test_agent_log_missing_file_is_exists_false(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("demo", state="running")
        h.stub.tail_missing = True

        response = h.http.get(f"{PREFIX}/sandboxes/demo/agent-log")

        assert response.status_code == 200
        assert response.json() == {
            "sandbox": "demo",
            "path": AGENT_LOG_PATH,
            "exists": False,
            "lines": [],
        }


def test_read_routes_need_no_state_header(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("demo", state="running")

        files = h.http.get(f"{PREFIX}/sandboxes/demo/files", headers={})
        assert files.status_code == 200
        log = h.http.get(f"{PREFIX}/sandboxes/demo/agent-log", headers={})
        assert log.status_code == 200
