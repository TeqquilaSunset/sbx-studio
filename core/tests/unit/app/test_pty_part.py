"""Часть композиции «Псевдотерминал» (T-3.3.1, T-3.3.2, 10.60): маршруты и остановка."""

from __future__ import annotations

import time
from collections.abc import Callable
from types import SimpleNamespace
from typing import Any, cast

from sbx_studio.api.pty import build_pty_router
from sbx_studio.app.pty_part import PtyPart, build_pty_part
from sbx_studio.pty.service import PtyOpenBody, PtyService
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.text import Params


class StubClient:
    """Клиент-заглушка для проверки сборки части."""

    def inspect(self, name: str) -> SimpleNamespace:
        return SimpleNamespace(name=name)


class FakeHandle:
    """Дескриптор с записью вызовов закрытия."""

    def __init__(
        self,
        *,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> None:
        self.calls: list[tuple[object, ...]] = []
        self.alive = True
        self._on_output = on_output
        self._on_exit = on_exit

    def write(self, text: str) -> None:
        self.calls.append(("write", text))

    def ctrl_c(self) -> None:
        self.calls.append(("ctrl_c",))

    def resize(self, rows: int, cols: int) -> None:
        self.calls.append(("resize", rows, cols))

    def close(self) -> None:
        self.calls.append(("close",))
        self.alive = False

    def is_alive(self) -> bool:
        return self.alive

    def exit_code(self) -> int | None:
        return None


class FakeSource:
    """Источник с одним подменным дескриптором."""

    def __init__(self) -> None:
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
        del sandbox, session, rows, cols
        handle = FakeHandle(on_output=on_output, on_exit=on_exit)
        self.handles.append(handle)
        return handle


def _publish(kind: str, data: Params) -> None:
    del kind, data


def test_build_pty_part_exposes_contract_routes() -> None:
    part = build_pty_part(cast(SbxApi, StubClient()), publish=_publish)

    assert isinstance(part, PtyPart)
    assert isinstance(part.service, PtyService)

    paths = {cast(Any, route).path for route in part.router.routes}
    assert "/sandboxes/{name}/pty" in paths
    assert "/pty/sessions/{session_id}" in paths

    http_methods: dict[str, set[str]] = {}
    websocket_paths: set[str] = set()
    for route in part.router.routes:
        path = cast(Any, route).path
        methods = getattr(route, "methods", None)
        if methods:
            http_methods.setdefault(path, set()).update(methods)
        else:
            websocket_paths.add(path)
    assert {"POST", "GET"} <= http_methods["/sandboxes/{name}/pty"]
    assert {"GET", "DELETE"} <= http_methods["/pty/sessions/{session_id}"]
    assert "/pty/sessions/{session_id}" in websocket_paths


async def test_part_shutdown_closes_sessions() -> None:
    source = FakeSource()
    service = PtyService(
        client=cast(SbxApi, StubClient()),
        source=source,
        publish=_publish,
    )
    part = PtyPart(service=service, router=build_pty_router(service))
    await part.startup()
    view, created = service.open("demo", PtyOpenBody(session="shell"))
    assert created
    assert len(source.handles) == 1
    handle = source.handles[0]
    assert ("close",) not in handle.calls

    started = time.monotonic()
    await part.shutdown()
    elapsed = time.monotonic() - started

    assert ("close",) in handle.calls
    assert not handle.alive
    assert elapsed < 2.0
    assert service.get(view.id).id == view.id
