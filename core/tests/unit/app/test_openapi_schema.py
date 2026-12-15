"""Зафиксированная схема API `schemas/openapi.json` совпадает с генерируемой побайтово.

Схему читает интерфейс (`pnpm gen:api` → `web/src/shared/api/schema.d.ts`),
поэтому расхождение с маршрутами ядра ловится здесь, а не в браузере.
"""

from __future__ import annotations

import importlib.util
import json
from collections.abc import Callable
from pathlib import Path
from types import ModuleType
from typing import Any

from fastapi.testclient import TestClient

from sbx_studio.api.security import BOOTSTRAP_HEADER, STATE_HEADER, STATE_HEADER_VALUE
from sbx_studio.app.composition import compose
from sbx_studio.app.state import AppState
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore

REPO_ROOT = Path(__file__).resolve().parents[4]
SCHEMA_PATH = REPO_ROOT / "schemas" / "openapi.json"
FIXTURES = REPO_ROOT / "fixtures" / "sbx"
BOOTSTRAP = "b" * 43


def _tool() -> ModuleType:
    spec = importlib.util.spec_from_file_location(
        "gen_schemas", REPO_ROOT / "tools" / "gen_schemas.py"
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_openapi_schema_file_matches_generated_bytes() -> None:
    assert SCHEMA_PATH.is_file(), "schemas/openapi.json is missing, run tools/gen_schemas.py"
    generated: bytes = _tool().openapi_bytes()
    assert SCHEMA_PATH.read_bytes() == generated, (
        "schemas/openapi.json is stale, run tools/gen_schemas.py"
    )


def test_openapi_schema_is_stable_across_builds() -> None:
    """Порядок маршрутов и имена операций не зависят от прогона."""
    first: bytes = _tool().openapi_bytes()
    second: bytes = _tool().openapi_bytes()
    assert first == second


def test_served_schema_equals_committed_file(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    """Ядро с корнем композиции раздаёт ту же схему, что зафиксирована в репозитории."""
    state = make_state()
    composition = compose(state, sbx_api=FakeSbx(RecordStore(FIXTURES)), network_ports=False)
    client = make_client(state, extra_routers=composition.routers)
    ticket = client.post(
        "/api/v1/auth/tickets",
        headers={STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP},
    ).json()["ticket"]
    assert (
        client.post(
            "/api/v1/auth/session",
            json={"ticket": ticket},
            headers={STATE_HEADER: STATE_HEADER_VALUE},
        ).status_code
        == 204
    )

    served: dict[str, Any] = client.get("/api/v1/openapi.json").json()
    committed: dict[str, Any] = json.loads(SCHEMA_PATH.read_bytes())
    assert served == committed
