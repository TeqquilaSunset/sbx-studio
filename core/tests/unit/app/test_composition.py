"""Корень композиции: сборка служб, статус `sbx` во всех состояниях, мост событий.

Поддельный `sbx` — `FakeSbx` на записанных ответах (и заглушки для сбоев);
запуск и остановка служб — вызовами `composition.startup`/`shutdown` на цикле
теста, полный запуск ядра — в `test_composition_serve.py`.
"""

from __future__ import annotations

import asyncio
import contextlib
import time
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

import sbx_studio.app.composition as composition_module
from sbx_studio.api.security import BOOTSTRAP_HEADER, STATE_HEADER, STATE_HEADER_VALUE
from sbx_studio.app.composition import EventBridge, _finish_task, _prune_loop, compose
from sbx_studio.app.lifecycle import _shutdown
from sbx_studio.app.state import AppState
from sbx_studio.ops.engine import OperationContext
from sbx_studio.ops.models import EventEnvelope, Operation, OperationStatus
from sbx_studio.sbx import SbxError
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.models import ClientVersion, ServerVersion, VersionInfo
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.text import Localized

BOOTSTRAP = "b" * 43
FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"


def _fake_sbx() -> FakeSbx:
    return FakeSbx(RecordStore(FIXTURES))


class _StubSbx:
    """Заглушка `SbxApi`: версии подменяются, прочие команды не ожидаются."""

    def __init__(
        self,
        *,
        client_version: str | None = "v0.56.0",
        server_version: str | None = "v0.56.0",
        server_state: str | None = "running",
        error: Exception | None = None,
    ) -> None:
        self._client_version = client_version
        self._server_version = server_version
        self._server_state = server_state
        self._error = error
        self.version_calls = 0

    def version(self, *, on_output: Any = None) -> VersionInfo:
        self.version_calls += 1
        if self._error is not None:
            raise self._error
        return VersionInfo(
            client=ClientVersion(version=self._client_version or ""),
            server=ServerVersion(
                state=self._server_state or "", version=self._server_version or ""
            ),
        )

    def list_sandboxes(self, *, on_output: Any = None) -> list[Any]:
        raise AssertionError("pollers are not expected without subscribers")

    def cancel_active(self) -> int:
        return 0


def _as_api(stub: Any) -> SbxApi:
    return cast(SbxApi, stub)


def _session(client: TestClient) -> None:
    headers = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}
    ticket = client.post("/api/v1/auth/tickets", headers=headers).json()["ticket"]
    response = client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=headers)
    assert response.status_code == 204


# --- сборка и маршруты -------------------------------------------------------


def test_compose_wires_services_and_versioned_routes(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    composition = compose(state, sbx_api=_fake_sbx())

    assert composition.engine is not None
    assert composition.bus is not None
    assert composition.library_service is not None
    assert composition.sbx_provider is not None
    # Слоты состояния ещё пусты: их заполняет служба запуска из Composition.
    assert state.engine is None

    client = make_client(state, extra_routers=composition.routers)
    _session(client)
    paths = client.get("/api/v1/openapi.json").json()["paths"]
    for route in (
        "/api/v1/operations",
        "/api/v1/libraries",
        "/api/v1/network/groups",
        "/api/v1/images",
        "/api/v1/library/validate",
        "/api/v1/library/check",
    ):
        assert route in paths, f"{route} is not mounted"


def test_no_route_is_mounted_twice(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    """Ни один маршрут (путь и метод) не включён в приложение дважды."""
    state = make_state()
    composition = compose(state, sbx_api=_fake_sbx())
    client = make_client(state, extra_routers=composition.routers)
    app = cast(Any, client.app)
    seen: set[tuple[str, str]] = set()
    duplicates: list[tuple[str, str]] = []
    for route in app.routes:
        methods = getattr(route, "methods", None)
        path = getattr(route, "path", None)
        if not methods or not isinstance(path, str):
            continue
        for method in sorted(methods):
            key = (method, path)
            if key in seen:
                duplicates.append(key)
            seen.add(key)
    assert duplicates == []


def test_versioned_router_keeps_contract_order(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    """Операции, события, библиотека, сеть, образы — в этом порядке после ядра."""
    from sbx_studio.api.app import create_app

    state = make_state()
    composition = compose(state, sbx_api=_fake_sbx())
    assert len(composition.routers) == 1

    create_app(state, extra_routers=composition.routers)  # сборка не падает
    client = make_client(state, extra_routers=composition.routers)
    _session(client)
    # Порядок маршрутов виден в OpenAPI: он собирается в порядке регистрации.
    paths = list(client.get("/api/v1/openapi.json").json()["paths"])
    assert paths[0].startswith("/api/v1/auth")  # ядро идёт первым
    first_extra = min(
        paths.index(path)
        for path in paths
        if path
        in ("/api/v1/operations", "/api/v1/library", "/api/v1/network/groups", "/api/v1/images")
    )
    assert paths[first_extra] == "/api/v1/operations"
    assert paths.index("/api/v1/library") < paths.index("/api/v1/network/groups")
    assert paths.index("/api/v1/network/groups") < paths.index("/api/v1/images")
    assert "/api/v1/library/check" in paths


# --- запуск и остановка служб ------------------------------------------------


async def test_startup_restores_operations_before_service_is_ready(
    make_state: Callable[..., AppState],
) -> None:
    """Незавершённая операция из истории помечена «прервано» до строки готовности."""
    state = make_state()
    composition = compose(state, sbx_api=_fake_sbx())
    composition.history.append(
        Operation(
            id="op_seed",
            type="library.check",
            status=OperationStatus.RUNNING,
            title=Localized(code="op.title.library_check"),
            created_at=utcnow(),
        )
    )

    await composition.startup()

    restored = {op.id: op for op in composition.engine.list()}
    assert restored["op_seed"].status is OperationStatus.INTERRUPTED
    assert restored["op_seed"].error is not None
    assert restored["op_seed"].error.code == "op.restarted"

    await composition.shutdown()


async def test_watching_publishes_changes_and_survives_library_attached_later(
    make_state: Callable[..., AppState], tmp_path: Path
) -> None:
    """Событие `library.changed` идёт в шину и для библиотеки, подключённой на ходу."""
    state = make_state()
    composition = compose(state, sbx_api=_fake_sbx())
    composition.library_service.create_library(tmp_path / "lib")
    image_file = tmp_path / "lib" / "images" / "opencode.yaml"

    await composition.startup()
    subscription = composition.bus.subscribe(topics={"library.changed"})

    image_file.write_text("schema: 1\ntitle: changed\n", encoding="utf-8")
    await asyncio.sleep(2.5)  # интервал наблюдателя — 2 с (10.7.5)
    kinds = [subscription.queue.get_nowait().kind for _ in range(subscription.queue.qsize())]
    assert "library.changed" in kinds  # файл изменён — событие доставлено

    # Библиотека, подключённая после старта, следит за файлами без перезапуска ядра.
    composition.library_service.create_library(tmp_path / "lib2")
    second_file = tmp_path / "lib2" / "images" / "opencode.yaml"
    second_file.write_text("schema: 1\ntitle: changed\n", encoding="utf-8")
    await asyncio.sleep(2.5)
    assert subscription.queue.qsize() >= 1

    await composition.shutdown()
    subscription.close()


async def test_shutdown_stops_polling_and_watching(
    make_state: Callable[..., AppState], tmp_path: Path
) -> None:
    """После остановки: опроса без подписчиков нет, изменения файлов не публикуются."""
    state = make_state()
    composition = compose(state, sbx_api=_fake_sbx())
    composition.library_service.create_library(tmp_path / "lib")
    await composition.startup()
    subscription = composition.bus.subscribe(topics={"library.changed"})

    await composition.shutdown()

    # Событий после остановки нет даже при изменении файлов библиотеки.
    image_file = tmp_path / "lib" / "images" / "opencode.yaml"
    image_file.write_text("schema: 1\ntitle: changed\n", encoding="utf-8")
    await asyncio.sleep(2.5)
    assert subscription.queue.empty()


# --- статус окружения: все состояния -----------------------------------------


async def test_sbx_found_gives_versions_and_no_warning(
    make_state: Callable[..., AppState],
) -> None:
    state = make_state()
    composition = compose(state, sbx_api=_fake_sbx())
    await composition.startup()

    info = composition.sbx_provider.sbx_info()
    assert info is not None
    assert info.client_version == "v0.56.0"
    assert info.server_version == "v0.56.0"
    assert info.daemon_state == "running"
    assert composition.sbx_provider.warning is None
    await composition.shutdown()


async def test_sbx_not_found_means_null_and_warning(
    make_state: Callable[..., AppState],
) -> None:
    """`sbx` не найден: ядро живо, `sbx: null`, предупреждение `sbx.not_found`."""
    state = make_state()
    stub = _StubSbx(error=FileNotFoundError("sbx is not installed"))
    composition = compose(state, sbx_api=_as_api(stub))
    await composition.startup()

    assert composition.sbx_provider.sbx_info() is None
    assert composition.sbx_provider.warning == Localized(code="sbx.not_found")
    await composition.shutdown()


async def test_sbx_out_of_verified_range_warns(make_state: Callable[..., AppState]) -> None:
    state = make_state()
    composition = compose(
        state, sbx_api=_as_api(_StubSbx(client_version="0.1.0", server_version="0.1.0"))
    )
    await composition.startup()

    warning = composition.sbx_provider.warning
    assert warning is not None and warning.code == "sbx.version_unverified"
    assert warning.params["version"] == "0.1.0"
    assert composition.sbx_provider.sbx_info() is not None
    await composition.shutdown()


async def test_sbx_version_mismatch_warns(make_state: Callable[..., AppState]) -> None:
    state = make_state()
    composition = compose(state, sbx_api=_as_api(_StubSbx(server_version="v0.55.2")))
    await composition.startup()

    warning = composition.sbx_provider.warning
    assert warning is not None and warning.code == "sbx.version_mismatch"
    assert warning.params["client"] == "v0.56.0"
    assert warning.params["server"] == "v0.55.2"
    await composition.shutdown()


async def test_demo_mode_runs_on_record_fake(make_state: Callable[..., AppState]) -> None:
    """Демо-режим (10.12): статус `sbx` — из записей, предупреждений нет.

    Подмена `sbx_api` тестом не передана: корень композиции сам собирает
    `FakeSbx` на записях `fixtures/sbx`; настоящий CLI не запускается (шпион
    на процессах — в `test_demo_composition.py`).
    """
    state = make_state(demo=True)
    composition = compose(state)
    await composition.startup()

    info = composition.sbx_provider.sbx_info()
    assert info is not None
    assert info.client_version == "v0.56.0"
    assert info.server_version == "v0.56.0"
    assert info.daemon_state == "running"
    assert composition.sbx_provider.warning is None
    await composition.shutdown()


async def test_approvals_channel_publishes_service_list(
    make_state: Callable[..., AppState],
) -> None:
    """Канал `approval.updated` (T-3.2.1): опрос читает службу сети, а не заглушку.

    В демо-режиме подделка отдаёт два синтетических запроса: первая выборка
    после старта (снимок первому подписчику) переиздаёт их в событии.
    """
    state = make_state(demo=True)
    composition = compose(state)
    subscription = composition.bus.subscribe()
    subscription.topics = {composition_module.TOPIC_APPROVALS}
    try:
        await composition.startup()
        envelope = await asyncio.wait_for(subscription.receive(), timeout=5.0)
        assert envelope is not None and envelope.kind == composition_module.TOPIC_APPROVALS
        approvals = envelope.data["approvals"]
        assert isinstance(approvals, list)
        ids = [item["id"] for item in approvals if isinstance(item, dict)]
        assert ids == ["network:demo-1", "network:demo-2"]
    finally:
        await composition.shutdown()
        subscription.close()


async def test_doctor_approvals_row_reads_network_service(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    """Проверка `approvals` «Доктора» читает тот же список службы сети (T-3.2.1)."""
    state = make_state(demo=True)
    composition = compose(state)
    client = make_client(state, extra_routers=composition.routers)
    _session(client)
    response = client.get("/api/v1/system/health")
    assert response.status_code == 200
    checks = {item["id"]: item for item in response.json()["checks"]}
    row = checks["approvals"]
    assert row["status"] == "warn"
    assert row["detail"]["params"] == {"count": 2}
    assert row["action"]["code"] == "health.action.open_approvals"


async def test_doctor_three_checks_in_demo(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    """Три проверки «Доктора» (T-3.14.19) в демо-режиме: профилей и работающих нет."""
    state = make_state(demo=True)
    composition = compose(state)
    await composition.startup()
    try:
        client = make_client(state, extra_routers=composition.routers)
        _session(client)
        response = client.get("/api/v1/system/health")
        assert response.status_code == 200
        checks = {item["id"]: item for item in response.json()["checks"]}
        assert checks["profile-ports"]["status"] == "ok"
        assert checks["profile-ports"]["detail"]["code"] == "health.detail.profile_ports_none"
        assert checks["server-password"]["status"] == "ok"
        assert checks["server-password"]["detail"]["code"] == "health.detail.server_password_none"
        assert checks["sandbox-certificates"]["status"] == "ok"
        assert (
            checks["sandbox-certificates"]["detail"]["code"]
            == "health.detail.sandbox_certificates_none"
        )
    finally:
        await composition.shutdown()


# --- мост событий ------------------------------------------------------------


async def test_bridge_publishes_on_the_loop_thread(make_state: Callable[..., AppState]) -> None:
    composition = compose(make_state(), sbx_api=_fake_sbx())
    bridge = EventBridge(composition.bus)
    bridge.attach(asyncio.get_running_loop())
    subscription = composition.bus.subscribe()

    envelope = bridge.publish("library.changed", {"library": "lib-1", "files": []})

    assert isinstance(envelope, EventEnvelope)
    got = subscription.queue.get_nowait()
    assert got.kind == "library.changed"
    bridge.detach()


async def test_bridge_publishes_from_foreign_thread(make_state: Callable[..., AppState]) -> None:
    composition = compose(make_state(), sbx_api=_fake_sbx())
    bridge = EventBridge(composition.bus)
    loop = asyncio.get_running_loop()
    bridge.attach(loop)
    subscription = composition.bus.subscribe()

    def foreign() -> None:
        assert bridge.publish("library.changed", {"library": "lib-2", "files": []}) is None

    await loop.run_in_executor(None, foreign)
    await asyncio.sleep(0)
    assert subscription.queue.qsize() == 1

    bridge.detach()


async def test_bridge_without_loop_drops_events(make_state: Callable[..., AppState]) -> None:
    composition = compose(make_state(), sbx_api=_fake_sbx())
    bridge = EventBridge(composition.bus)
    assert bridge.publish("library.changed", {"library": "lib-3", "files": []}) is None


# --- порядок остановки ядра --------------------------------------------------


def test_exit_cancels_operations_before_stopping_services(
    make_state: Callable[..., AppState],
) -> None:
    """Порядок 10.3.4: отмена операций, затем остановка служб композиции."""
    events: list[str] = []

    class StubEngine:
        def cancel_all(self) -> None:
            events.append("cancel")

    async def stop_services() -> None:
        events.append("services")

    loop = asyncio.new_event_loop()
    try:
        state = make_state()
        state.engine = cast(Any, StubEngine())
        _shutdown(loop, state, cast(Any, SimpleNamespace(shutdown=stop_services)))
    finally:
        loop.close()

    assert events == ["cancel", "services"]


# --- сбои выявления sbx и фоновой уборки --------------------------------------


async def test_sbx_start_failure_means_missing(make_state: Callable[..., AppState]) -> None:
    """Исполняемый файл не найден — ограниченный режим без `sbx` (FR-GEN-10)."""
    state = make_state()
    stub = _StubSbx(error=SbxError("sbx.start_failed", technical="not installed"))
    composition = compose(state, sbx_api=_as_api(stub))
    await composition.startup()

    assert composition.sbx_provider.sbx_info() is None
    assert composition.sbx_provider.warning == Localized(code="sbx.not_found")
    await composition.shutdown()


async def test_sbx_command_failure_means_unverified_not_missing(
    make_state: Callable[..., AppState],
) -> None:
    """Клиент есть, но ответил сбоем: версии не подтверждены, а не «sbx не найден»."""
    state = make_state()
    stub = _StubSbx(error=SbxError("sbx.command_failed", technical="exit code 125"))
    composition = compose(state, sbx_api=_as_api(stub))
    await composition.startup()

    assert composition.sbx_provider.sbx_info() is None
    assert composition.sbx_provider.warning == Localized(code="sbx.version_unverified")
    await composition.shutdown()


async def test_prune_loop_survives_failed_pass(monkeypatch: pytest.MonkeyPatch) -> None:
    """Сбой одного прохода уборки записывается в журнал и не останавливает задачу."""
    calls = 0

    class Engine:
        def prune_archived(self, cutoff: float) -> int:
            nonlocal calls
            calls += 1
            if calls == 1:
                raise OSError("history is busy")
            return 1

    class History:
        def retention_cutoff(self) -> float:
            return 0.0

    monkeypatch.setattr(composition_module, "DEFAULT_CLEANUP_INTERVAL", 0.01)
    task = asyncio.get_running_loop().create_task(
        _prune_loop(cast(Any, Engine()), cast(Any, History()))
    )
    await asyncio.sleep(0.05)
    assert not task.done()
    await _finish_task(task)
    assert calls >= 2


async def test_finish_task_tolerates_already_failed_task() -> None:
    """Задача, умершая раньше, не мешает остановке остальных служб."""

    async def boom() -> None:
        raise RuntimeError("already dead")

    task = asyncio.get_running_loop().create_task(boom())
    with contextlib.suppress(RuntimeError):
        await asyncio.sleep(0)
    await _finish_task(task)
    assert task.done()


# --- жёсткий перезапуск во время операции (M-6) --------------------------------


async def test_hard_restart_marks_running_operation_interrupted(
    make_state: Callable[..., AppState],
    make_client: Callable[..., TestClient],
    tmp_path: Path,
) -> None:
    """M-6 на композиции: ядро брошено без финализации — перезапуск видит «прервано».

    Первое ядро брошено, как при `taskkill /T /F`: ни `shutdown`, ни `cancel_all`
    не вызывались. Второе ядро на том же каталоге данных восстанавливает
    операцию из истории (запись появилась при подаче и обновилась при старте),
    журнал операции остаётся на месте и читается через API (10.6.6).
    """
    shared = tmp_path / "data"
    state1 = make_state(data_dir=shared)
    comp1 = compose(state1, sbx_api=_fake_sbx(), network_ports=False)
    await comp1.startup()

    release = asyncio.Event()

    async def holder(ctx: OperationContext) -> None:
        await ctx.log("working line")
        await release.wait()

    op = comp1.engine.submit(holder, type="image.render", title=Localized(code="op.title.render"))
    for _ in range(200):
        await asyncio.sleep(0.01)
        log_file = shared / "logs" / "operations" / f"{op.id}.log"
        if op.status is OperationStatus.RUNNING and log_file.exists():
            break
    assert op.status is OperationStatus.RUNNING
    assert log_file.exists()

    # «Краш»: службы брошены без shutdown и без cancel_all — финализации не было.
    state2 = make_state(data_dir=shared)
    comp2 = compose(state2, sbx_api=_fake_sbx(), network_ports=False)
    await comp2.startup()

    restored = {item.id: item for item in comp2.engine.list()}
    assert restored[op.id].status is OperationStatus.INTERRUPTED
    error = restored[op.id].error
    assert error is not None and error.code == "op.restarted"

    client = make_client(state2, extra_routers=comp2.routers)
    _session(client)
    items = client.get("/api/v1/operations").json()["items"]
    assert any(item["id"] == op.id and item["status"] == "interrupted" for item in items), items
    log = client.get(f"/api/v1/operations/{op.id}/log").json()
    assert [line["text"] for line in log["lines"]] == ["working line"]

    # Уборка: исходное ядро дорабатывает операцию; обе композиции закрываются.
    release.set()
    await comp1.engine.wait_terminal(op.id)
    await comp1.shutdown()
    await comp2.shutdown()


# --- поздний результат выявления sbx -----------------------------------------


async def test_late_discovery_result_updates_status(
    make_state: Callable[..., AppState], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Выявление не уложилось в бюджет готовности: сначала «версии не подтверждены»,
    поздний успешный результат всё равно применяется (10.5.4)."""

    class SlowStub(_StubSbx):
        def version(self, *, on_output: Any = None) -> VersionInfo:
            time.sleep(0.4)
            return super().version(on_output=on_output)

    monkeypatch.setattr(composition_module, "CAPABILITIES_TIMEOUT_SEC", 0.1)
    state = make_state()
    composition = compose(state, sbx_api=_as_api(SlowStub()))
    await composition.startup()
    try:
        warning = composition.sbx_provider.warning
        assert warning is not None and warning.code == "sbx.version_unverified"
        for _ in range(60):
            await asyncio.sleep(0.05)
            if composition.sbx_provider.warning is None:
                break
        assert composition.sbx_provider.warning is None
        assert composition.sbx_provider.sbx_info() is not None
    finally:
        await composition.shutdown()
