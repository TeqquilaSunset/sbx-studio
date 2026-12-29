"""Приёмка демо-режима на настоящем `serve` (T-1.9.3, сценарии 9.3.1).

Ядро служится с корнем композиции в демо-режиме без подмен: клиент `sbx` —
`FakeSbx` на записях, библиотека — копия `fixtures/demo-library` в каталоге
данных, загрузка ассетов — имитация. События читаются с живого веб-сокета.

Проверяются пункты демонстрации этапа: документ-копия библиотеки создана и
текущая; сохранение группы хранит комментарий в файле; проверка образа
завершается ожидаемыми ошибками; рендер и его идемпотентность; длительная
операция с живым журналом и отменой не дольше 5 секунд; история переживает
перезапуск. Пункт про маркер секрета — `tests/security` (скраббер на месте).
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import socket
import threading
import time
from pathlib import Path
from typing import Any

import httpx
import pytest
import websockets

from sbx_studio.api.security import SESSION_COOKIE
from sbx_studio.app.config import BOOTSTRAP_ENV, AppConfig
from sbx_studio.app.demo import DEMO_ASSET_FAIL_CODE, DEMO_LIBRARY_ID
from sbx_studio.app.lifecycle import serve

BOOTSTRAP = "b" * 43
READY_TIMEOUT_SEC = 15.0


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


class _DemoCore:
    """Ядро в соседнем потоке в демо-режиме: готовность, клиент с сеансом, остановка."""

    def __init__(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, *, asset_seconds: float | None = None
    ) -> None:
        self.data_dir = tmp_path / "data"
        self.port = _free_port()
        monkeypatch.setenv(BOOTSTRAP_ENV, BOOTSTRAP)
        if asset_seconds is not None:
            monkeypatch.setattr("sbx_studio.app.demo.DEMO_ASSET_SECONDS", asset_seconds)
        config = AppConfig.create(data_dir=self.data_dir, port=self.port, demo=True)
        ready = threading.Event()
        self.ready: dict[str, Any] = {}
        self.result: dict[str, int] = {}

        def emit(payload: dict[str, Any]) -> None:
            self.ready.update(payload)
            ready.set()

        def run() -> None:
            self.result["code"] = serve(config, emit_ready=emit, compose=compose_demo)

        self.thread = threading.Thread(target=run, name="sbx-serve-demo", daemon=True)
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

    def put(self, path: str, json_body: Any) -> httpx.Response:
        return self.client.put(path, json=json_body, headers={"X-Sbx-Studio": "1"}, timeout=10.0)

    def stop(self) -> None:
        headers = {"X-Sbx-Studio": "1", "X-Sbx-Studio-Bootstrap": BOOTSTRAP}
        self.client.post("/api/v1/system/exit", headers=headers)
        self.thread.join(READY_TIMEOUT_SEC)
        self.client.close()


def compose_demo(state: Any) -> Any:
    """Точка композиции демо-ядра: без подмен — демо-ветка собирает всё сама."""
    from sbx_studio.app.composition import compose

    return compose(state)


def _wait_terminal(core: _DemoCore, op_id: str, timeout: float = 30.0) -> dict[str, Any]:
    """Ждёт терминальный статус операции; возвращает карточку."""
    deadline = time.monotonic() + timeout
    card: dict[str, Any] = {}
    while time.monotonic() < deadline:
        card = core.get(f"/api/v1/operations/{op_id}").json()
        if card["status"] in ("succeeded", "failed", "interrupted"):
            return card
        time.sleep(0.05)
    return card


def _kit_hashes(root: Path) -> dict[str, str]:
    """Хеши всех файлов каталога кита — для сравнения повторного рендера."""
    return {
        path.relative_to(root).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in sorted(root.rglob("*"))
        if path.is_file()
    }


# --- пункты 1-2: библиотека создана и текущая, сохранение группы --------------


def test_demo_library_created_current_and_group_save_keeps_comment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core = _DemoCore(tmp_path, monkeypatch)
    try:
        assert core.ready["demo"] is True
        libraries = core.get("/api/v1/libraries").json()
        assert [item["id"] for item in libraries] == [DEMO_LIBRARY_ID]
        assert libraries[0]["isCurrent"] is True
        assert libraries[0]["name"] == "Демо-библиотека"
        assert libraries[0]["path"] == str(core.data_dir / "demo-library")

        current = core.get("/api/v1/library").json()
        assert current["manifest"]["title"] == "Демо-библиотека"
        assert current["counters"] == {
            "manifest": 1,
            "group": 4,
            "provider": 2,
            "image": 5,
            "store": 0,
            "certificate": 1,
        }
        assert {item["id"] for item in core.get("/api/v1/network/groups").json()} == {
            "opencode",
            "git-hostings",
            "pypi",
            "demo-cloud",
        }

        # Сохранение группы через API: комментарий формы и комментарии файла на месте.
        envelope = core.get("/api/v1/network/groups/opencode").json()
        document = envelope["document"]
        assert document["comment"]  # комментарий из демо-данных
        document["comment"] = "Комментарий обновлён приёмкой (демо)."
        saved = core.put(
            "/api/v1/network/groups/opencode",
            {"document": document, "baseHash": envelope["hash"]},
        )
        assert saved.status_code == 200, saved.text

        file_text = (core.data_dir / "demo-library" / "groups" / "opencode.yaml").read_text(
            encoding="utf-8"
        )
        assert "Комментарий обновлён приёмкой (демо)." in file_text
        assert "# ДЕМО: сетевая группа агента OpenCode" in file_text  # комментарии файла целы
        assert "hosts:\n  - opencode.demo:443" in file_text  # данные не потеряны
        assert (
            core.get("/api/v1/network/groups/opencode").json()["document"]["comment"]
            == "Комментарий обновлён приёмкой (демо)."
        )
    finally:
        core.stop()
        assert core.result["code"] == 0


# --- пункты 3 и 6: проверка образа с ожидаемыми ошибками ----------------------


def test_demo_image_checks_end_with_expected_errors(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core = _DemoCore(tmp_path, monkeypatch, asset_seconds=0.05)
    try:
        # Проверка библиотеки: ровно две намеренные проблемы сломанного образа.
        submitted = core.post("/api/v1/library/check")
        assert submitted.status_code == 202
        card = _wait_terminal(core, submitted.json()["id"])
        assert card["status"] == "failed"
        assert card["error"]["code"] == "render.library_invalid"
        assert {issue["code"] for issue in card["error"]["details"]} == {
            "group.not_found",
            "host.scheme",
        }

        # Проверка сломанного образа падает на несуществующей группе.
        card = _wait_terminal(core, core.post("/api/v1/images/broken-demo/validate").json()["id"])
        assert card["status"] == "failed"
        assert card["error"]["code"] == "file.not_found"
        assert card["error"]["params"]["file"] == "groups/no-such-group.yaml"

        # Исправный образ проверку проходит; сбой по сценарию даёт карточку ошибки.
        card = _wait_terminal(core, core.post("/api/v1/images/demo-shell/validate").json()["id"])
        assert card["status"] == "succeeded", json.dumps(card, ensure_ascii=False)
        card = _wait_terminal(core, core.post("/api/v1/images/demo-asset-fail/render").json()["id"])
        assert card["status"] == "failed"
        assert card["error"]["code"] == DEMO_ASSET_FAIL_CODE
        assert card["error"]["params"]["image"] == "demo-asset-fail"
    finally:
        core.stop()
        assert core.result["code"] == 0


# --- пункт 4: рендер и идемпотентность повторного рендера ---------------------


def test_demo_render_is_idempotent(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    core = _DemoCore(tmp_path, monkeypatch, asset_seconds=0.05)
    try:
        first = core.post("/api/v1/images/demo-provider-cert/render")
        assert first.status_code == 202
        card = _wait_terminal(core, first.json()["id"])
        assert card["status"] == "succeeded", json.dumps(card, ensure_ascii=False)
        manifest = core.get("/api/v1/images/demo-provider-cert/render").json()
        assert manifest["image"]["name"] == "demo-provider-cert"
        # Ассет выпуска агента и сертификат образа — тоже ассет кита.
        assert len(manifest["assets"]) == 2

        kit = core.data_dir / "demo-library" / ".studio" / "images" / "demo-provider-cert" / "kit"
        assert (kit / "kit.yaml").is_file()
        assert (kit / "agent" / "opencode.json").is_file()  # конфигурация агента из провайдера
        assert (kit / "assets" / "opencode-linux-x64-baseline.tar.gz").is_file()
        assert (kit / "assets" / "certs" / "demo-ca.pem").is_file()  # сертификат скопирован
        before = _kit_hashes(kit)

        second = core.post("/api/v1/images/demo-provider-cert/render")
        card = _wait_terminal(core, second.json()["id"])
        assert card["status"] == "succeeded", json.dumps(card, ensure_ascii=False)
        assert _kit_hashes(kit) == before, "re-render changed files"
        re_log = core.get(f"/api/v1/operations/{second.json()['id']}/log").json()
        assert any("no file changed" in line["text"] for line in re_log["lines"]), re_log
    finally:
        core.stop()
        assert core.result["code"] == 0


# --- пункт 5: длительная операция с живым журналом и отменой ------------------


def test_demo_long_render_streams_log_and_cancels_within_five_seconds(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core = _DemoCore(tmp_path, monkeypatch, asset_seconds=2.0)
    try:
        started = core.post("/api/v1/images/demo-agent-tools/render")
        assert started.status_code == 202
        op_id = started.json()["id"]

        async def watch_and_cancel() -> None:
            ws_url = f"ws://127.0.0.1:{core.port}/api/v1/events"
            async with websockets.connect(
                ws_url, additional_headers={"Cookie": f"{SESSION_COOKIE}={core.cookie}"}
            ) as ws:
                await ws.send(json.dumps({"type": "subscribe", "topics": ["op.log"]}))
                await ws.send(json.dumps({"type": "subscribe", "topics": ["op.updated"]}))
                seen_lines: list[str] = []
                statuses: list[str] = []
                deadline = time.monotonic() + 10.0
                while time.monotonic() < deadline and len(seen_lines) < 2:
                    message = json.loads(await asyncio.wait_for(ws.recv(), timeout=10))
                    if message.get("kind") == "op.log":
                        seen_lines.extend(line["text"] for line in message["data"]["lines"])
                    if message.get("kind") == "op.updated":
                        statuses.append(message["data"]["operation"]["status"])
                assert len(seen_lines) >= 2, f"log did not stream live: {seen_lines}"
                assert "running" in statuses, statuses

            cancel_sent = time.monotonic()
            cancelled = core.post(f"/api/v1/operations/{op_id}/cancel")
            assert cancelled.status_code == 200, cancelled.text
            card = _wait_terminal(core, op_id, timeout=5.0)
            elapsed = time.monotonic() - cancel_sent
            assert card["status"] == "interrupted", json.dumps(card, ensure_ascii=False)
            assert elapsed <= 5.0, f"cancel took {elapsed:.1f}s"

        asyncio.run(watch_and_cancel())
        log = core.get(f"/api/v1/operations/{op_id}/log").json()
        texts = "".join(line["text"] for line in log["lines"])
        assert "asset" in texts  # строки имитации загрузки попали в журнал
    finally:
        core.stop()
        assert core.result["code"] == 0


# --- пункт 6: история переживает перезапуск -----------------------------------


def test_demo_restart_preserves_history(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    core = _DemoCore(tmp_path, monkeypatch, asset_seconds=2.0)
    started = core.post("/api/v1/images/demo-agent-tools/render")
    op_id = started.json()["id"]
    cancelled = core.post(f"/api/v1/operations/{op_id}/cancel")
    assert cancelled.status_code == 200
    card = _wait_terminal(core, op_id, timeout=5.0)
    assert card["status"] == "interrupted"  # отмена перед остановкой — «прервано»
    core.stop()
    assert core.result["code"] == 0

    restarted = _DemoCore(tmp_path, monkeypatch)
    try:
        operations = restarted.get("/api/v1/operations").json()["items"]
        assert op_id in [item["id"] for item in operations]
        restored = next(item for item in operations if item["id"] == op_id)
        assert restored["status"] == "interrupted"
        assert restored["error"]["code"] == "op.cancelled"
        assert restarted.get(f"/api/v1/operations/{op_id}/log").status_code == 200
    finally:
        restarted.stop()
        assert restarted.result["code"] == 0
