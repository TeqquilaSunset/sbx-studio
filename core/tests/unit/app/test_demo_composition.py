"""Демо-ветка корня композиции (10.12): FakeSbx, демо-библиотека, рендер без сети.

Проверяется сборка `compose()` при `demo=True` без подмены `sbx_api`: клиент —
`FakeSbx` на записях `fixtures/sbx`, библиотека — копия `fixtures/demo-library`
в каталоге данных, загрузка ассетов — имитация. Шпион на `ProcessRunner` и
`platform.http.create_client` держит весь цикл: ни процессов, ни HTTP-клиента
(NFR-PKG-05). Приёмка на настоящем `serve` — в `test_demo_serve_scenarios.py`.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient

from sbx_studio.api.security import BOOTSTRAP_HEADER, STATE_HEADER, STATE_HEADER_VALUE
from sbx_studio.app.composition import compose
from sbx_studio.app.demo import DEMO_ASSET_FAIL_CODE, DEMO_LIBRARY_ID
from sbx_studio.app.state import AppState
from sbx_studio.ops.models import OperationStatus

# Имитация загрузки в тестах — быстрая: константу читает конструктор фетчера.
FAST_DEMO_SECONDS = 0.02

# Тестовый пропуск запуска; тот же, что ставит conftest этого каталога.
BOOTSTRAP = "b" * 43


@pytest.fixture
def demo_state(make_state: Callable[..., AppState], monkeypatch: pytest.MonkeyPatch) -> AppState:
    """Состояние демо-режима с быстрой имитацией загрузки ассетов."""
    monkeypatch.setattr("sbx_studio.app.demo.DEMO_ASSET_SECONDS", FAST_DEMO_SECONDS)
    return make_state(demo=True)


@pytest.fixture
def no_network_and_processes(monkeypatch: pytest.MonkeyPatch) -> None:
    """Шпион NFR-PKG-05: HTTP-клиент и процессы в демо поднимают assertion."""

    def _forbidden_http_client(*args: Any, **kwargs: Any) -> None:
        raise AssertionError("demo mode must not create an HTTP client")

    def _forbidden_process(*args: Any, **kwargs: Any) -> None:
        raise AssertionError("demo mode must not run processes")

    from sbx_studio.platform import http
    from sbx_studio.platform.processes import ProcessRunner

    monkeypatch.setattr(http, "create_client", _forbidden_http_client)
    monkeypatch.setattr(ProcessRunner, "start", _forbidden_process)
    monkeypatch.setattr(ProcessRunner, "run", _forbidden_process)


async def test_demo_startup_registers_library_and_fake_status(demo_state: AppState) -> None:
    """После старта: демо-библиотека на месте и текущая, статус `sbx` из записей."""
    composition = compose(demo_state)
    await composition.startup()
    try:
        info = composition.sbx_provider.sbx_info()
        assert info is not None
        assert info.client_version == "v0.56.0"
        assert info.daemon_state == "running"
        assert composition.sbx_provider.warning is None

        root = demo_state.config.data_dir / "demo-library"
        assert (root / "library.yaml").is_file()
        assert (root / "certs" / "demo-ca.pem").is_file()
        libraries = composition.library_service.list_libraries()
        assert [item.id for item in libraries] == [DEMO_LIBRARY_ID]
        assert libraries[0].is_current is True
        assert libraries[0].name == "Демо-библиотека"
    finally:
        await composition.shutdown()


async def test_demo_sandbox_polling_publishes_records(demo_state: AppState) -> None:
    """Опрос песочниц работает на записях: событие с песочницами из `ls`."""
    composition = compose(demo_state)
    await composition.startup()
    try:
        subscription = composition.bus.subscribe(topics={"sandbox.updated"})
        event = await _wait_event(subscription, "sandbox.updated", timeout=8.0)
        assert event is not None, "sandbox.updated was not published from records"
        sandboxes = event.data["sandboxes"]
        assert isinstance(sandboxes, list)
        assert {item["name"] for item in sandboxes} == {"dotnet10", "sbx-kit-builder"}
        subscription.close()
    finally:
        await composition.shutdown()


async def test_demo_lifecycle_never_creates_http_client_or_process(
    demo_state: AppState, no_network_and_processes: None
) -> None:
    """NFR-PKG-05: полный цикл демо — без HTTP-клиента и без процессов."""
    composition = compose(demo_state)
    await composition.startup()
    try:
        operation = await composition.render.submit_render("demo-shell")
        final = await composition.engine.wait_terminal(operation.id)
        assert final.status is OperationStatus.SUCCEEDED
        kit = (
            demo_state.config.data_dir
            / "demo-library"
            / ".studio"
            / "images"
            / "demo-shell"
            / "kit"
        )
        assert (kit / "kit.yaml").is_file()
        assert (kit / "render.json").is_file()
    finally:
        await composition.shutdown()


async def test_demo_render_downloads_assets_by_imitation(
    demo_state: AppState, no_network_and_processes: None
) -> None:
    """Ассеты демо «скачиваются» имитацией: файл в ките, сети и процессов нет."""
    composition = compose(demo_state)
    await composition.startup()
    try:
        operation = await composition.render.submit_render("demo-provider-cert")
        final = await composition.engine.wait_terminal(operation.id)
        assert final.status is OperationStatus.SUCCEEDED
        assets_step = next(step for step in final.steps if step.id == "assets")
        # Ассет выпуска агента и сертификат образа — тоже ассет кита (assets/certs/).
        assert assets_step.detail == {"assets": 2, "missing": 0}
        kit = (
            demo_state.config.data_dir
            / "demo-library"
            / ".studio"
            / "images"
            / "demo-provider-cert"
            / "kit"
        )
        agent_asset = kit / "assets" / "opencode-linux-x64-baseline.tar.gz"
        assert agent_asset.is_file()
        assert agent_asset.read_bytes().startswith(b"sbx-studio demo asset")
        log = composition.engine.logs.read_text(operation.id)
        assert "downloaded" in log
        assert "missing" not in log
    finally:
        await composition.shutdown()


async def test_demo_asset_fail_scenario_gives_error_card(
    demo_state: AppState, no_network_and_processes: None
) -> None:
    """Сценарий сбоя: помеченный образ падает закодированной ошибкой на шаге ассетов."""
    composition = compose(demo_state)
    await composition.startup()
    try:
        operation = await composition.render.submit_render("demo-asset-fail")
        final = await composition.engine.wait_terminal(operation.id)
        assert final.status is OperationStatus.FAILED
        assert final.error is not None
        assert final.error.code == DEMO_ASSET_FAIL_CODE
        assert final.error.params["image"] == "demo-asset-fail"
    finally:
        await composition.shutdown()


async def test_demo_validate_broken_image_fails_as_expected(
    demo_state: AppState, no_network_and_processes: None
) -> None:
    """Проверка сломанного образа: операция падает на несуществующей группе."""
    composition = compose(demo_state)
    await composition.startup()
    try:
        operation = await composition.render.submit_validate("broken-demo")
        final = await composition.engine.wait_terminal(operation.id)
        assert final.status is OperationStatus.FAILED
        assert final.error is not None
        assert final.error.code == "file.not_found"
        assert final.error.params["file"] == "groups/no-such-group.yaml"
    finally:
        await composition.shutdown()


async def test_demo_library_check_reports_only_broken_image(
    demo_state: AppState, no_network_and_processes: None
) -> None:
    """Проверка библиотеки: ровно две ожидаемые проблемы сломанного образа."""
    composition = compose(demo_state)
    await composition.startup()
    try:
        operation = await composition.render.submit_library_check()
        final = await composition.engine.wait_terminal(operation.id)
        assert final.status is OperationStatus.FAILED
        assert final.error is not None
        assert final.error.code == "render.library_invalid"
        codes = {issue.code for issue in final.error.details}
        assert codes == {"group.not_found", "host.scheme"}
    finally:
        await composition.shutdown()


async def test_demo_lists_served_over_api_after_startup(
    demo_state: AppState, make_client: Callable[..., TestClient]
) -> None:
    """Через API сразу после старта демо: образы и группы демо-библиотеки."""
    composition = compose(demo_state)
    await composition.startup()
    try:
        client = make_client(demo_state, extra_routers=composition.routers)
        with client:
            headers = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}
            ticket = client.post("/api/v1/auth/tickets", headers=headers).json()["ticket"]
            session = client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=headers)
            assert session.status_code == 204
            images = {item["id"] for item in client.get("/api/v1/images").json()}
            assert {
                "demo-agent-tools",
                "demo-shell",
                "demo-provider-cert",
                "broken-demo",
                "demo-asset-fail",
            } <= images
            groups = {item["id"] for item in client.get("/api/v1/network/groups").json()}
            assert groups == {"opencode", "git-hostings", "pypi", "demo-cloud"}
    finally:
        await composition.shutdown()


async def test_demo_second_startup_keeps_user_edits(demo_state: AppState) -> None:
    """Повторный старт демо: правки пользователя в демо-библиотеке сохранены."""
    composition = compose(demo_state)
    await composition.startup()
    await composition.shutdown()

    demo_root = demo_state.config.data_dir / "demo-library"
    manifest = demo_root / "library.yaml"
    manifest.write_text(manifest.read_text(encoding="utf-8") + "# user edit\n", encoding="utf-8")

    second = compose(demo_state)
    await second.startup()
    try:
        assert "# user edit" in manifest.read_text(encoding="utf-8")
        assert [item.id for item in second.library_service.list_libraries()] == [DEMO_LIBRARY_ID]
    finally:
        await second.shutdown()


async def test_demo_store_operations_refuse_without_network(
    demo_state: AppState,
    no_network_and_processes: None,
    make_client: Callable[..., TestClient],
) -> None:
    """Демо: операции и каталог хранилищ — 409 system.demo без HTTP-клиента и процессов."""
    composition = compose(demo_state)
    client = make_client(demo_state, extra_routers=composition.routers)
    with client:
        headers = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}
        ticket = client.post("/api/v1/auth/tickets", headers=headers).json()["ticket"]
        assert (
            client.post(
                "/api/v1/auth/session",
                json={"ticket": ticket},
                headers={STATE_HEADER: STATE_HEADER_VALUE},
            ).status_code
            == 204
        )
        catalog = client.get("/api/v1/stores/corp/catalog")
        assert catalog.status_code == 409
        assert catalog.json()["error"]["code"] == "system.demo"
        checked = client.post(
            "/api/v1/stores/corp/check", headers={STATE_HEADER: STATE_HEADER_VALUE}
        )
        assert checked.status_code == 409
        assert checked.json()["error"]["code"] == "system.demo"
        published = client.post(
            "/api/v1/stores/corp/publish",
            json={"image": "demo-shell"},
            headers={STATE_HEADER: STATE_HEADER_VALUE},
        )
        assert published.status_code == 409
        assert published.json()["error"]["code"] == "system.demo"
        fetched = client.post(
            "/api/v1/stores/corp/fetch",
            json={"image": "demo-shell", "version": "1.0.0"},
            headers={STATE_HEADER: STATE_HEADER_VALUE},
        )
        assert fetched.status_code == 409
        assert fetched.json()["error"]["code"] == "system.demo"


async def _wait_event(subscription: Any, kind: str, *, timeout: float) -> Any:
    """Первое событие заданного вида из подписки; истечение срока — None."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while loop.time() < deadline:
        try:
            candidate = subscription.queue.get_nowait()
        except asyncio.QueueEmpty:
            await asyncio.sleep(0.1)
            continue
        if candidate.kind == kind:
            return candidate
    return None
