"""Контракт маршрутов и WebSocket встроенного терминала (FR-SBX-08, T-3.3.1, T-3.3.2)."""

from __future__ import annotations

import json
from collections.abc import Callable, Sequence
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from sbx_studio.api.errors import install_error_handlers
from sbx_studio.api.pty import build_pty_router
from sbx_studio.pty.service import (
    PTY_MAX_SESSIONS,
    PtyService,
)
from sbx_studio.pty.stream import CLOSE_DONE, CLOSE_SESSION_NOT_FOUND
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Params

PREFIX = "/api/v1"


class StubClient:
    """Клиент-заглушка: ``inspect`` отвечает или говорит, что песочницы нет."""

    def __init__(self, *, missing: Sequence[str] = ()) -> None:
        self.missing = set(missing)
        self.inspected: list[str] = []

    def inspect(self, name: str) -> SimpleNamespace:
        self.inspected.append(name)
        if name in self.missing:
            raise SbxError(
                "sbx.demo_no_record",
                {"args": ["inspect", name]},
                "no record for inspect in demo",
            )
        return SimpleNamespace(name=name)


class FakeHandle:
    """Дескриптор с записью вызовов; эхо ввода и завершение задаёт тест."""

    def __init__(
        self,
        *,
        rows: int,
        cols: int,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
        echo: bool,
    ) -> None:
        self.calls: list[tuple[object, ...]] = []
        self.alive = True
        self.code: int | None = None
        self.rows = rows
        self.cols = cols
        self._echo = echo
        self._on_output = on_output
        self._on_exit = on_exit

    def write(self, text: str) -> None:
        self.calls.append(("write", text))
        if self._echo:
            self._on_output(text)

    def ctrl_c(self) -> None:
        self.calls.append(("ctrl_c",))

    def resize(self, rows: int, cols: int) -> None:
        self.calls.append(("resize", rows, cols))
        self.rows = rows
        self.cols = cols

    def close(self) -> None:
        self.calls.append(("close",))
        self.alive = False

    def is_alive(self) -> bool:
        return self.alive

    def exit_code(self) -> int | None:
        return self.code

    def emit(self, chunk: str) -> None:
        self._on_output(chunk)

    def exit(self, code: int | None = 0) -> None:
        self.alive = False
        self.code = code
        self._on_exit(code)


class FakeSource:
    """Источник с подменными дескрипторами и возможной ошибкой запуска."""

    def __init__(self, *, echo: bool = False) -> None:
        self.echo = echo
        self.error: CodeError | None = None
        self.handles: list[FakeHandle] = []

    def open(
        self,
        sandbox: str,
        session: Any,
        *,
        rows: int,
        cols: int,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> FakeHandle:
        del sandbox, session
        if self.error is not None:
            raise self.error
        handle = FakeHandle(
            rows=rows,
            cols=cols,
            on_output=on_output,
            on_exit=on_exit,
            echo=self.echo,
        )
        self.handles.append(handle)
        return handle


class Events:
    def __init__(self) -> None:
        self.items: list[tuple[str, dict[str, Any]]] = []

    def __call__(self, kind: str, data: Params) -> None:
        self.items.append((kind, dict(data)))


class Harness:
    """Каркас API: роутер псевдотерминала под версионным префиксом."""

    def __init__(
        self,
        *,
        with_client: bool = True,
        missing: Sequence[str] = (),
        max_sessions: int = PTY_MAX_SESSIONS,
        source: FakeSource | None = None,
        publish: Events | None = None,
    ) -> None:
        self.stub = StubClient(missing=missing)
        self.source = source if source is not None else FakeSource()
        client = cast(SbxApi, self.stub) if with_client else None
        self.service = PtyService(
            client=client,
            source=self.source,
            publish=publish,
            max_sessions=max_sessions,
        )
        app = FastAPI()
        install_error_handlers(app)
        app.include_router(build_pty_router(self.service), prefix=PREFIX)
        self._client = TestClient(app)
        self.http: TestClient

    def __enter__(self) -> Harness:
        self.http = self._client.__enter__()
        return self

    def __exit__(self, *exc: object) -> None:
        self._client.__exit__(*exc)


def test_open_list_get_delete_flow() -> None:
    with Harness() as h:
        opened = h.http.post(f"{PREFIX}/sandboxes/demo/pty", json={})

        assert opened.status_code == 201
        view = opened.json()
        assert set(view) == {
            "id",
            "sandbox",
            "session",
            "state",
            "exitCode",
            "rows",
            "cols",
            "command",
            "demo",
        }
        assert view["sandbox"] == "demo"
        assert view["session"] == "agent"
        assert view["state"] == "running"
        assert view["exitCode"] is None
        assert view["rows"] == 30
        assert view["cols"] == 100
        assert view["command"] == "sbx run --name demo"
        assert view["demo"] is False

        again = h.http.post(f"{PREFIX}/sandboxes/demo/pty", json={"session": "agent"})
        assert again.status_code == 200
        assert again.json()["id"] == view["id"]

        listed = h.http.get(f"{PREFIX}/sandboxes/demo/pty")
        assert listed.status_code == 200
        assert listed.json() == [view]
        assert h.http.get(f"{PREFIX}/sandboxes/other/pty").json() == []

        read = h.http.get(f"{PREFIX}/pty/sessions/{view['id']}")
        assert read.status_code == 200
        assert read.json() == view

        closed = h.http.delete(f"{PREFIX}/pty/sessions/{view['id']}")
        assert closed.status_code == 202
        assert closed.json()["id"] == view["id"]

        missing = h.http.get(f"{PREFIX}/pty/sessions/{view['id']}")
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "pty.session_not_found"
        assert missing.json()["error"]["params"] == {"id": view["id"]}
        assert h.http.get(f"{PREFIX}/sandboxes/demo/pty").json() == []


@pytest.mark.parametrize(
    "body",
    [
        {"session": "unknown"},
        {"rows": 1},
        {"rows": 201},
        {"cols": 1},
        {"cols": 501},
        {"rows": "wide"},
        {"extra": True},
    ],
)
def test_open_rejects_invalid_body(body: dict[str, object]) -> None:
    with Harness() as h:
        response = h.http.post(f"{PREFIX}/sandboxes/demo/pty", json=body)
        assert response.status_code == 400
        assert response.json()["error"]["code"] == "request.invalid"


def test_open_missing_sandbox_is_404() -> None:
    with Harness(missing=("ghost",)) as h:
        response = h.http.post(f"{PREFIX}/sandboxes/ghost/pty", json={})
        assert response.status_code == 404
        error = response.json()["error"]
        assert error["code"] == "sandbox.not_found"
        assert error["params"] == {"name": "ghost"}


def test_open_session_limit_is_409() -> None:
    with Harness(max_sessions=1) as h:
        first = h.http.post(f"{PREFIX}/sandboxes/demo/pty", json={"session": "shell"})
        assert first.status_code == 201
        second = h.http.post(f"{PREFIX}/sandboxes/demo/pty", json={"session": "agent"})
        assert second.status_code == 409
        error = second.json()["error"]
        assert error["code"] == "pty.session_limit"
        assert error["params"] == {"limit": 1}


def test_routes_without_client_return_503_but_list_works() -> None:
    with Harness(with_client=False) as h:
        opened = h.http.post(f"{PREFIX}/sandboxes/demo/pty", json={})
        assert opened.status_code == 503
        assert opened.json()["error"]["code"] == "system.no_sbx"
        listed = h.http.get(f"{PREFIX}/sandboxes/demo/pty")
        assert listed.status_code == 200
        assert listed.json() == []


def test_start_failure_is_503() -> None:
    source = FakeSource()
    source.error = CodeError(ErrorBody(code="pty.start_failed", technical="spawn failed"))
    with Harness(source=source) as h:
        response = h.http.post(f"{PREFIX}/sandboxes/demo/pty", json={})
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "pty.start_failed"


def test_unknown_session_get_and_delete_are_404() -> None:
    missing = "pty-000000000000"
    with Harness() as h:
        for method in (h.http.get, h.http.delete):
            response = method(f"{PREFIX}/pty/sessions/{missing}")
            assert response.status_code == 404
            error = response.json()["error"]
            assert error["code"] == "pty.session_not_found"
            assert error["params"] == {"id": missing}


def test_websocket_ready_replay_input_output_exit() -> None:
    events = Events()
    source = FakeSource(echo=True)
    with Harness(source=source, publish=events) as h:
        opened = h.http.post(f"{PREFIX}/sandboxes/demo/pty", json={"session": "shell"})
        assert opened.status_code == 201
        session_id = opened.json()["id"]
        handle = source.handles[0]
        handle.emit("hello")

        with h.http.websocket_connect(f"{PREFIX}/pty/sessions/{session_id}") as websocket:
            ready = websocket.receive_json()
            assert ready["type"] == "ready"
            assert ready["session"]["id"] == session_id
            assert ready["session"]["session"] == "shell"
            assert ready["session"]["state"] == "running"

            replay = websocket.receive_json()
            assert replay == {"type": "output", "data": "hello"}

            websocket.send_json({"type": "input", "data": "ls\r"})
            echoed = websocket.receive_json()
            assert echoed == {"type": "output", "data": "ls\r"}

            handle.exit(0)
            finished = websocket.receive_json()
            assert finished == {"type": "exit", "code": 0}
            with pytest.raises(WebSocketDisconnect) as caught:
                websocket.receive_json()
            assert caught.value.code == CLOSE_DONE

        assert handle.calls[0] == ("write", "ls\r")
        assert [data["state"] for _, data in events.items] == ["running", "exited"]


def test_websocket_unknown_session_error_and_close_4404() -> None:
    missing = "pty-000000000000"
    with Harness() as h, h.http.websocket_connect(f"{PREFIX}/pty/sessions/{missing}") as websocket:
        error = websocket.receive_json()
        assert error == {
            "type": "error",
            "code": "pty.session_not_found",
            "params": {"id": missing},
        }
        with pytest.raises(WebSocketDisconnect) as caught:
            websocket.receive_json()
        assert caught.value.code == CLOSE_SESSION_NOT_FOUND


def test_websocket_ignores_bad_messages_and_answers_ping() -> None:
    source = FakeSource()
    with Harness(source=source) as h:
        opened = h.http.post(f"{PREFIX}/sandboxes/demo/pty", json={"session": "shell"})
        session_id = opened.json()["id"]
        handle = source.handles[0]

        with h.http.websocket_connect(f"{PREFIX}/pty/sessions/{session_id}") as websocket:
            assert websocket.receive_json()["type"] == "ready"
            websocket.send_text("not json")
            websocket.send_text(json.dumps(42))
            websocket.send_json({"type": "input"})
            websocket.send_json({"type": "input", "data": 7})
            websocket.send_json({"type": "resize", "rows": True, "cols": 80})
            websocket.send_json({"type": "resize", "rows": 40, "cols": 120})
            websocket.send_json({"type": "ping"})

            assert websocket.receive_json() == {"type": "pong"}

        assert handle.calls == [("resize", 40, 120)]
