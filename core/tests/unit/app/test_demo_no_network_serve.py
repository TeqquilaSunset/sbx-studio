"""NFR-PKG-05 на настоящем `serve`: демо-режим не создаёт HTTP-клиент и не запускает процессы.

Требования: NFR-PKG-05, FR-GEN-14 — локальные операции работают без сети.

Шпион на `platform.http.create_client` и `ProcessRunner.start`/`run` держит
всю службу: старт, статус, рендер с «загрузкой» ассета, опрос песочниц,
остановка. Ядро служится с корнем композиции без подмен — демо-ветка собирает
`FakeSbx` на записях сама. Настоящий `sbx` не вызывается вовсе (10.12).
"""

from __future__ import annotations

import json
import socket
import threading
import time
from pathlib import Path
from typing import Any

import httpx
import pytest

from sbx_studio.app.config import BOOTSTRAP_ENV, AppConfig
from sbx_studio.app.demo import DEMO_ASSET_SECONDS
from sbx_studio.app.lifecycle import serve
from sbx_studio.platform import http
from sbx_studio.platform.processes import ProcessRunner

BOOTSTRAP = "b" * 43
READY_TIMEOUT_SEC = 15.0


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def test_demo_serve_never_creates_http_client_or_process(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Полный цикл демо-ядра под шпионами сети и процессов — ни одного вызова."""

    def forbidden_client(*args: Any, **kwargs: Any) -> None:
        raise AssertionError("demo mode created an HTTP client")

    def forbidden_process(*args: Any, **kwargs: Any) -> None:
        raise AssertionError("demo mode started a process")

    monkeypatch.setattr(http, "create_client", forbidden_client)
    monkeypatch.setattr(ProcessRunner, "start", forbidden_process)
    monkeypatch.setattr(ProcessRunner, "run", forbidden_process)
    # Имитация загрузки — заметная, чтобы операция была долгой под шпионами.
    monkeypatch.setattr("sbx_studio.app.demo.DEMO_ASSET_SECONDS", 0.3)

    data_dir = tmp_path / "data"
    port = _free_port()
    monkeypatch.setenv(BOOTSTRAP_ENV, BOOTSTRAP)
    config = AppConfig.create(data_dir=data_dir, port=port, demo=True)
    ready = threading.Event()
    ready_payload: dict[str, Any] = {}
    result: dict[str, int] = {}

    def emit(payload: dict[str, Any]) -> None:
        ready_payload.update(payload)
        ready.set()

    def run() -> None:
        from sbx_studio.app.composition import compose

        result["code"] = serve(config, emit_ready=emit, compose=compose)

    thread = threading.Thread(target=run, name="sbx-serve-demo-nfr", daemon=True)
    thread.start()
    assert ready.wait(READY_TIMEOUT_SEC), "ready line never appeared"
    assert ready_payload["demo"] is True

    client = httpx.Client(base_url=f"http://127.0.0.1:{port}", timeout=10.0)
    try:
        headers = {"X-Sbx-Studio": "1", "X-Sbx-Studio-Bootstrap": BOOTSTRAP}
        ticket = client.post("/api/v1/auth/tickets", headers=headers).json()["ticket"]
        assert (
            client.post(
                "/api/v1/auth/session", json={"ticket": ticket}, headers={"X-Sbx-Studio": "1"}
            ).status_code
            == 204
        )
        common = {"X-Sbx-Studio": "1"}

        # Статус окружения: демо и сведения о «sbx» из записей, без процессов.
        status = client.get("/api/v1/system/status", headers=common).json()
        assert status["demo"] is True
        assert status["sbx"]["clientVersion"] == "v0.56.0"

        # Рендер с «загрузкой» ассета и опрос песочниц — всё под шпионами.
        submitted = client.post("/api/v1/images/demo-provider-cert/render", headers=common)
        assert submitted.status_code == 202
        op_id = submitted.json()["id"]
        deadline = time.monotonic() + 30.0
        card: dict[str, Any] = {}
        while time.monotonic() < deadline:
            card = client.get(f"/api/v1/operations/{op_id}", headers=common).json()
            if card["status"] in ("succeeded", "failed", "interrupted"):
                break
            time.sleep(0.05)
        assert card["status"] == "succeeded", json.dumps(card, ensure_ascii=False)
        assert client.get("/api/v1/network/groups", headers=common).status_code == 200

        exit_response = client.post(
            "/api/v1/system/exit",
            headers={"X-Sbx-Studio": "1", "X-Sbx-Studio-Bootstrap": BOOTSTRAP},
        )
        assert exit_response.status_code == 202
    finally:
        thread.join(READY_TIMEOUT_SEC)
        client.close()
    assert result["code"] == 0
    assert not (data_dir / "run" / "instance.json").exists()
    # Демо-библиотека на месте: копия создана при старте без сети.
    assert (data_dir / "demo-library" / "library.yaml").is_file()
    assert DEMO_ASSET_SECONDS > 0  # константа не тронута самим ядром
