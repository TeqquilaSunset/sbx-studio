"""Контракт маршрутов входящих разрешений и канала `approval.updated` (FR-NET-08).

Статусы и коды: список 200, карточка 200/404, ответ 202 с типом и шагами
операции; 400/404/409/503 по группам кодов; без клиента `sbx` — 503
`system.no_sbx`. Событие темы приходит подписчику WebSocket со списком.
"""

from __future__ import annotations

import asyncio
import time
from pathlib import Path
from typing import cast

from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient

from sbx_studio.api.app import create_app
from sbx_studio.api.errors import install_error_handlers
from sbx_studio.api.events import build_events_router
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.composition import TOPIC_APPROVALS, EventBridge, _ApprovalsFeed
from sbx_studio.app.config import AppConfig
from sbx_studio.app.network_part import build_network_part
from sbx_studio.app.state import AppState
from sbx_studio.diagnostics.health import HealthDeps, HealthService
from sbx_studio.events.bus import EventBus
from sbx_studio.events.ws import EventsHub
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import Operation, OperationStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.approvals import ApprovalOptionRecord, ApprovalRecord
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

PREFIX = "/api/v1"
BOOTSTRAP = "b" * 43
PORT = 8127
STATE_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}
PATCH_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE}
ID = "network:stub-1"


def _record(
    approval_id: str = ID,
    *,
    options: tuple[str, ...] = ("allow", "dismiss"),
    with_extras: bool = True,
) -> ApprovalRecord:
    return ApprovalRecord(
        id=approval_id,
        sandbox="web",
        title="api.example.com:443",
        detail="approval required by policy",
        options=[ApprovalOptionRecord(id=name, label=name.capitalize()) for name in options],
        method="GET" if with_extras else None,
        path="/v1/data" if with_extras else None,
        protocol="tcp" if with_extras else None,
        resource_type="http" if with_extras else None,
        reason='approval required by policy "default deny"' if with_extras else None,
        created_at="2026-12-20T10:00:00Z" if with_extras else None,
    )


class StubClient:
    """Заглушка клиента: список разрешений в памяти, сбои по сценарию."""

    def __init__(self) -> None:
        self.pending: list[ApprovalRecord] = [_record()]
        self.detail_outcome: SbxError | ApprovalRecord | None = None
        self.respond_error: SbxError | None = None
        self.list_error: SbxError | None = None

    def approval_list(self) -> list[ApprovalRecord]:
        if self.list_error is not None:
            raise self.list_error
        return list(self.pending)

    def approval_detail(self, approval_id: str) -> ApprovalRecord:
        if self.detail_outcome is not None:
            if isinstance(self.detail_outcome, SbxError):
                raise self.detail_outcome
            return self.detail_outcome
        for record in self.pending:
            if record.id == approval_id:
                return record
        raise SbxError(
            "sbx.command_failed",
            {"args": ["policy", "approval", "inspect", approval_id], "exitCode": 1},
            "inspect failed",
            exit_code=1,
        )

    def approval_respond(self, approval_id: str, option: str) -> str:
        if self.respond_error is not None:
            raise self.respond_error
        self.pending = [record for record in self.pending if record.id != approval_id]
        return f"Response recorded: {option}."

    def cancel_active(self) -> int:
        return 0


class Harness:
    """Приложение с частью «Сеть» и один цикл событий на все запросы.

    TestClient открывается контекстным менеджером: операции движка живут в его
    портале, а не отменяются после каждого запроса.
    """

    def __init__(self, tmp_path: Path, *, client: SbxApi | None) -> None:
        data_dir = tmp_path / "data"
        data_dir.mkdir()
        self.settings = SettingsStore(data_dir / "settings.json")
        library = LibraryService(self.settings)
        library.create_library(tmp_path / "lib")
        self.engine = OperationEngine(
            EventBus(),
            OperationLogs(data_dir),
            OperationHistory(data_dir),
            SecretScrubber(),
        )
        health = (
            HealthService(
                HealthDeps(
                    library=library,
                    data_dir=data_dir,
                    client=client,
                    disk_usage=lambda _path: (10, 1, 8),
                    which=lambda _name: None,
                )
            )
            if client is not None
            else None
        )
        part = build_network_part(
            client=client,
            engine=self.engine,
            library=library,
            settings=self.settings,
            health=health,
        )
        versioned = APIRouter()
        versioned.include_router(part.router, prefix="/api/v1")
        state = AppState(
            version="0.1.0.dev0",
            config=AppConfig.create(data_dir=data_dir),
            settings=self.settings,
            auth=AuthService(BOOTSTRAP, scrubber=SecretScrubber()),
            scrubber=SecretScrubber(),
            policy=SecurityPolicy(port=PORT),
            port=PORT,
            started_at=utcnow(),
            webui_dir=data_dir / "webui",
        )
        app = create_app(state, extra_routers=[versioned])
        self.http = TestClient(app, base_url=f"http://127.0.0.1:{PORT}")

    def __enter__(self) -> Harness:
        self.http.__enter__()
        ticket = self.http.post(f"{PREFIX}/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
        session = self.http.post(
            f"{PREFIX}/auth/session",
            json={"ticket": ticket},
            headers={STATE_HEADER: STATE_HEADER_VALUE},
        )
        assert session.status_code == 204
        return self

    def __exit__(self, *args: object) -> None:
        self.http.__exit__(*args)

    def wait_op(self, op_id: str, timeout: float = 5.0) -> Operation:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            operation = self.engine.get(op_id)
            if operation is not None and operation.status not in (
                OperationStatus.QUEUED,
                OperationStatus.RUNNING,
                OperationStatus.CANCELLING,
            ):
                return operation
            time.sleep(0.02)
        final = self.engine.get(op_id)
        assert final is not None
        return final


def test_approvals_list_contract(tmp_path: Path) -> None:
    with Harness(tmp_path, client=cast(SbxApi, StubClient())) as h:
        response = h.http.get(f"{PREFIX}/network/approvals")
        assert response.status_code == 200
        body = response.json()
        assert len(body) == 1
        first = body[0]
        assert set(first) == {"id", "sandbox", "title", "detail", "options"}
        assert first["id"] == ID
        assert first["sandbox"] == "web"
        assert first["title"] == "api.example.com:443"
        assert first["detail"] == "approval required by policy"
        assert first["options"] == [
            {"id": "allow", "label": "Allow"},
            {"id": "dismiss", "label": "Dismiss"},
        ]


def test_approval_card_contract(tmp_path: Path) -> None:
    with Harness(tmp_path, client=cast(SbxApi, StubClient())) as h:
        response = h.http.get(f"{PREFIX}/network/approvals/{ID}")
        assert response.status_code == 200
        body = response.json()
        assert body["method"] == "GET"
        assert body["path"] == "/v1/data"
        assert body["protocol"] == "tcp"
        assert body["resourceType"] == "http"
        assert body["reason"] == 'approval required by policy "default deny"'
        assert body["createdAt"] == "2026-12-20T10:00:00Z"

        missing = h.http.get(f"{PREFIX}/network/approvals/network:ghost")
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "network.approval_not_found"


def test_approval_respond_contract(tmp_path: Path) -> None:
    stub = StubClient()
    with Harness(tmp_path, client=cast(SbxApi, stub)) as h:
        response = h.http.post(
            f"{PREFIX}/network/approvals/{ID}/respond",
            json={"option": "allow"},
            headers=PATCH_HEADERS,
        )
        assert response.status_code == 202
        operation = response.json()
        assert operation["type"] == "policy.approval"
        assert operation["queueClass"] == "policy"
        assert operation["object"] == "web"
        assert operation["title"] == {"code": "op.policy.approval", "params": {"sandbox": "web"}}

        done = h.wait_op(operation["id"])
        assert done.status is OperationStatus.SUCCEEDED
        assert [step.id for step in done.steps] == ["respond", "verify"]
        assert stub.pending == []  # после ответа запроса нет в списке

        # Запрос без заголовка состояния отвергается защитой записи.
        refused = h.http.post(f"{PREFIX}/network/approvals/{ID}/respond", json={"option": "allow"})
        assert refused.status_code == 403
        assert refused.json()["error"]["code"] == "auth.state_header_required"
    assert refused.json()["error"]["code"] == "auth.state_header_required"


def test_approval_respond_error_statuses(tmp_path: Path) -> None:
    stub = StubClient()
    with Harness(tmp_path, client=cast(SbxApi, stub)) as h:
        http = h.http

        unknown_option = http.post(
            f"{PREFIX}/network/approvals/{ID}/respond",
            json={"option": "maybe"},
            headers=PATCH_HEADERS,
        )
        assert unknown_option.status_code == 400
        assert unknown_option.json()["error"]["code"] == "network.approval_option_unknown"
        assert unknown_option.json()["error"]["params"] == {"option": "maybe"}

        missing = http.post(
            f"{PREFIX}/network/approvals/network:ghost/respond",
            json={"option": "allow"},
            headers=PATCH_HEADERS,
        )
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "network.approval_not_found"

        # Демон знает запрос, но он больше не ждёт ответа — 409.
        stub.pending = []
        stub.detail_outcome = _record()
        expired = http.post(
            f"{PREFIX}/network/approvals/{ID}/respond",
            json={"option": "allow"},
            headers=PATCH_HEADERS,
        )
        assert expired.status_code == 409
        assert expired.json()["error"]["code"] == "network.approval_expired"
        stub.detail_outcome = None

        # Сбой команды ответа — операция завершается кодом network.approval_respond_failed.
        stub.pending = [_record()]
        stub.respond_error = SbxError(
            "sbx.command_failed", {"args": [], "exitCode": 1}, "respond refused", exit_code=1
        )
        failed = http.post(
            f"{PREFIX}/network/approvals/{ID}/respond",
            json={"option": "allow"},
            headers=PATCH_HEADERS,
        )
        assert failed.status_code == 202
        done = h.wait_op(failed.json()["id"])
        assert done.status is OperationStatus.FAILED
        assert done.error is not None
        assert done.error.code == "network.approval_respond_failed"
        stub.respond_error = None

        # Список разрешений не читается вовсе — 503 недоступности ещё до операции.
        stub.list_error = SbxError("sbx.timeout", {"args": []}, "timed out")
        unavailable = http.post(
            f"{PREFIX}/network/approvals/{ID}/respond",
            json={"option": "allow"},
            headers=PATCH_HEADERS,
        )
        assert unavailable.status_code == 503
        assert unavailable.json()["error"]["code"] == "network.approval_unavailable"


def test_approvals_routes_without_client_are_503(tmp_path: Path) -> None:
    with Harness(tmp_path, client=None) as h:
        listing = h.http.get(f"{PREFIX}/network/approvals")
        assert listing.status_code == 503
        assert listing.json()["error"]["code"] == "system.no_sbx"
        card = h.http.get(f"{PREFIX}/network/approvals/{ID}")
        assert card.status_code == 503
        assert card.json()["error"]["code"] == "system.no_sbx"
        respond = h.http.post(
            f"{PREFIX}/network/approvals/{ID}/respond",
            json={"option": "allow"},
            headers=PATCH_HEADERS,
        )
        assert respond.status_code == 503
        assert respond.json()["error"]["code"] == "system.no_sbx"


def test_approval_updated_event_reaches_ws_subscriber(tmp_path: Path) -> None:
    """Канал `approval.updated`: выборка службы уходит подписчику со списком."""
    bus = EventBus()
    bridge = EventBridge(bus)
    engine = OperationEngine(
        bus, OperationLogs(tmp_path), OperationHistory(tmp_path), SecretScrubber()
    )
    service = build_network_part(
        client=cast(SbxApi, StubClient()),
        engine=engine,
        library=LibraryService(SettingsStore(tmp_path / "settings.json")),
        settings=SettingsStore(tmp_path / "settings.json"),
        health=None,
    ).approvals
    feed = _ApprovalsFeed(bridge, service.list)
    app = FastAPI()
    install_error_handlers(app)
    app.include_router(build_events_router(EventsHub(bus)), prefix=PREFIX)

    @app.post(f"{PREFIX}/test/fetch")
    async def run_fetch() -> dict[str, bool]:
        bridge.attach(asyncio.get_running_loop())
        await feed.fetch()
        return {"ok": True}

    @app.get(f"{PREFIX}/test/subscribers")
    async def subscribers(topic: str) -> dict[str, int]:
        return {"count": bus.subscriber_count(topic)}

    client = TestClient(app)
    with client.websocket_connect(f"{PREFIX}/events") as websocket:
        websocket.send_json({"type": "subscribe", "topics": [TOPIC_APPROVALS]})
        deadline = time.monotonic() + 2.0
        while time.monotonic() < deadline:
            count = client.get(
                f"{PREFIX}/test/subscribers", params={"topic": TOPIC_APPROVALS}
            ).json()
            if count == {"count": 1}:
                break
            time.sleep(0.02)
        client.post(f"{PREFIX}/test/fetch")
        message = websocket.receive_json()
        assert message["kind"] == TOPIC_APPROVALS
        approvals = message["data"]["approvals"]
        assert isinstance(approvals, list) and len(approvals) == 1
        assert approvals[0]["id"] == ID
        assert approvals[0]["sandbox"] == "web"
        assert approvals[0]["options"] == [
            {"id": "allow", "label": "Allow"},
            {"id": "dismiss", "label": "Dismiss"},
        ]
        # Каждая выборка переиздаёт список — повторная выборка доставляет событие снова.
        client.post(f"{PREFIX}/test/fetch")
        assert websocket.receive_json()["kind"] == TOPIC_APPROVALS
