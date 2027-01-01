"""Композиция на настоящем ядре: готовность, статус, библиотека, события, остановка.

Служба запускается через `serve` с корнем композиции; `sbx` подменён `FakeSbx`,
так что настоящих процессов CLI нет. События читаются веб-сокетом с живого
сокета (как в `tests/contract/test_ws_stream.py`).
"""

from __future__ import annotations

import asyncio
import json
import socket
import threading
import time
from functools import partial
from pathlib import Path
from typing import Any

import httpx
import pytest
import websockets

from sbx_studio.api.security import SESSION_COOKIE
from sbx_studio.app.composition import compose
from sbx_studio.app.config import BOOTSTRAP_ENV, AppConfig
from sbx_studio.app.lifecycle import EXIT_ALREADY_RUNNING, serve
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore

BOOTSTRAP = "b" * 43
READY_TIMEOUT_SEC = 15.0
FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


class _Core:
    """Ядро в соседнем потоке: строка готовности, HTTP-клиент с сеансом, остановка."""

    def __init__(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, *, demo: bool = False
    ) -> None:
        self.data_dir = tmp_path / "data"
        self.port = _free_port()
        monkeypatch.setenv(BOOTSTRAP_ENV, BOOTSTRAP)
        # Полный путь — полный режим (существующая установка): чистая установка
        # по умолчанию идёт в режиме сотрудника (T-3.14.1).
        self.data_dir.mkdir(parents=True, exist_ok=True)
        (self.data_dir / "settings.json").write_text('{"simpleInterface": false}', encoding="utf-8")
        config = AppConfig.create(data_dir=self.data_dir, port=self.port, demo=demo)
        fake = FakeSbx(RecordStore(FIXTURES))
        ready = threading.Event()
        self.ready: dict[str, Any] = {}
        self.result: dict[str, int] = {}

        def emit(payload: dict[str, Any]) -> None:
            self.ready.update(payload)
            ready.set()

        def run() -> None:
            self.result["code"] = serve(
                config,
                emit_ready=emit,
                compose=partial(compose, sbx_api=fake, network_ports=False),
            )

        self.thread = threading.Thread(target=run, name="sbx-serve-composition", daemon=True)
        self.thread.start()
        assert ready.wait(READY_TIMEOUT_SEC), "ready line never appeared"
        self.client = httpx.Client(base_url=f"http://127.0.0.1:{self.port}", timeout=5.0)
        headers = {"X-Sbx-Studio": "1", "X-Sbx-Studio-Bootstrap": BOOTSTRAP}
        ticket = self.client.post("/api/v1/auth/tickets", headers=headers).json()["ticket"]
        exchange = self.client.post(
            "/api/v1/auth/session", json={"ticket": ticket}, headers={"X-Sbx-Studio": "1"}
        )
        assert exchange.status_code == 204

    @property
    def cookie(self) -> str:
        return self.client.cookies[SESSION_COOKIE]

    def get(self, path: str) -> httpx.Response:
        return self.client.get(path, headers={"X-Sbx-Studio": "1"})

    def post(self, path: str, json_body: Any = None) -> httpx.Response:
        return self.client.post(path, json=json_body, headers={"X-Sbx-Studio": "1"}, timeout=10.0)

    def stop(self) -> None:
        headers = {"X-Sbx-Studio": "1", "X-Sbx-Studio-Bootstrap": BOOTSTRAP}
        self.client.post("/api/v1/system/exit", headers=headers)
        self.thread.join(READY_TIMEOUT_SEC)
        self.client.close()


def test_full_path_status_library_events_operation_and_stop(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Приёмка: статус с sbx, библиотека, `library.changed` по веб-сокету, `library.check`."""
    core = _Core(tmp_path, monkeypatch)
    try:
        # Статус окружения: sbx найден, предупреждений нет (выявление до готовности).
        status = core.get("/api/v1/system/status").json()
        assert status["sbx"] == {
            "clientVersion": "v0.56.0",
            "serverVersion": "v0.56.0",
            "daemonState": "running",
        }
        assert status["warning"] is None

        # Библиотека со стартовым набором; списки образов и сетевых групп читаются.
        created = core.post(
            "/api/v1/libraries",
            {"path": str(tmp_path / "lib"), "name": "Приёмка", "create": True},
        )
        assert created.status_code == 201
        assert created.json()["isCurrent"] is True

        images = core.get("/api/v1/images").json()
        assert [image["id"] for image in images] == ["opencode"]
        groups = core.get("/api/v1/network/groups").json()
        assert [group["id"] for group in groups] == ["opencode"]
        assert core.post("/api/v1/library/validate").json()["ok"] is True

        # Веб-сокет: подписка на темы, затем внешнее изменение файла библиотеки.
        ws_url = f"ws://127.0.0.1:{core.port}/api/v1/events"

        async def collect_events() -> dict[str, dict[str, Any]]:
            async with websockets.connect(
                ws_url, additional_headers={"Cookie": f"{SESSION_COOKIE}={core.cookie}"}
            ) as ws:
                await ws.send(json.dumps({"type": "subscribe", "topics": ["library.changed"]}))
                await ws.send(json.dumps({"type": "subscribe", "topics": ["sandbox.updated"]}))
                seen: dict[str, dict[str, Any]] = {}
                deadline = time.monotonic() + 12.0
                while time.monotonic() < deadline and len(seen) < 2:
                    message = json.loads(await asyncio.wait_for(ws.recv(), timeout=10))
                    kind = message.get("kind")
                    if kind in ("library.changed", "sandbox.updated"):
                        seen[kind] = message.get("data", {})
                return seen

        image_file = tmp_path / "lib" / "images" / "opencode.yaml"
        original = image_file.read_text(encoding="utf-8")
        # Правка валидна для схемы: YAML-комментарий, а не неизвестное поле.
        image_file.write_text(original + "\n# edited outside\n", encoding="utf-8")

        # Опрос песочниц — по подписке: FakeSbx отдаёт список, событие приходит.
        seen = asyncio.run(collect_events())
        assert "library.changed" in seen, "library.changed was not delivered"
        assert seen["library.changed"]["library"].startswith("lib-")
        assert "sandbox.updated" in seen, "sandbox polling did not publish"
        assert isinstance(seen["sandbox.updated"].get("sandboxes"), list)

        # Проверка библиотеки — операция через двигатель рендера (единая подача).
        submitted = core.post("/api/v1/library/check")
        assert submitted.status_code == 202
        operation = submitted.json()
        assert operation["type"] == "library.check"
        card = _wait_terminal(core, operation["id"])
        assert card["status"] == "succeeded", json.dumps(card, ensure_ascii=False)
        # Чистая библиотека не пишет строк в журнал, но страница журнала отдаётся.
        assert core.get(f"/api/v1/operations/{operation['id']}/log").status_code == 200

        # Рендер образа из библиотеки: операция доходит до succeeded без сети
        # (у стартового образа ассетов нет), манифест читается, повтор идемпотентен.
        first = core.post("/api/v1/images/opencode/render")
        assert first.status_code == 202
        assert first.json()["type"] == "image.render"
        card = _wait_terminal(core, first.json()["id"])
        assert card["status"] == "succeeded", json.dumps(card, ensure_ascii=False)
        log = core.get(f"/api/v1/operations/{first.json()['id']}/log").json()
        assert log["lines"], "render operation log is empty"

        manifest = core.get("/api/v1/images/opencode/render")
        assert manifest.status_code == 200
        assert manifest.json()["image"]["name"] == "opencode"

        second = core.post("/api/v1/images/opencode/render")
        assert second.status_code == 202
        card = _wait_terminal(core, second.json()["id"])
        assert card["status"] == "succeeded", json.dumps(card, ensure_ascii=False)
        # Идемпотентность: повторный рендер не меняет файлов (шаг verify).
        re_log = core.get(f"/api/v1/operations/{second.json()['id']}/log").json()
        assert any("no file changed" in line["text"] for line in re_log["lines"]), re_log

        # Проверка образа перед сборкой — тоже операция рендера.
        validated = core.post("/api/v1/images/opencode/validate")
        assert validated.status_code == 202
        card = _wait_terminal(core, validated.json()["id"])
        assert card["status"] == "succeeded", json.dumps(card, ensure_ascii=False)

        # После выхода: instance.json убран, код выхода 0.
        instance_file = core.data_dir / "run" / "instance.json"
        assert instance_file.exists()
        core.stop()
        assert core.result["code"] == 0
        assert not instance_file.exists()
    finally:
        if core.thread.is_alive():
            core.thread.join(1)


def _wait_terminal(core: _Core, op_id: str, timeout: float = 15.0) -> dict[str, Any]:
    """Ждёт терминальный статус операции; возвращает карточку."""
    deadline = time.monotonic() + timeout
    card: dict[str, Any] = {}
    while time.monotonic() < deadline:
        card = core.get(f"/api/v1/operations/{op_id}").json()
        if card["status"] in ("succeeded", "failed", "interrupted"):
            return card
        time.sleep(0.05)
    return card


def test_second_serve_with_same_data_dir_is_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Одиночный экземпляр действует и при композиции (10.3.2)."""
    core = _Core(tmp_path, monkeypatch)
    try:
        config = AppConfig.create(data_dir=core.data_dir, port=_free_port())
        code = serve(
            config,
            emit_ready=lambda payload: None,
            compose=partial(compose, sbx_api=FakeSbx(RecordStore(FIXTURES)), network_ports=False),
        )
        assert code == EXIT_ALREADY_RUNNING
    finally:
        core.stop()


def test_demo_serve_reports_demo_and_fake_sbx(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Демо-запуск (10.12): `demo: true` в строке готовности, статус `sbx` из записей."""
    core = _Core(tmp_path, monkeypatch, demo=True)
    try:
        assert core.ready["demo"] is True
        status = core.get("/api/v1/system/status").json()
        assert status["demo"] is True
        assert status["sbx"] == {
            "clientVersion": "v0.56.0",
            "serverVersion": "v0.56.0",
            "daemonState": "running",
        }
        assert status["warning"] is None
    finally:
        core.stop()
        assert core.result["code"] == 0
