"""Старт ядра в режиме сотрудника: стартовая библиотека создаётся сама (T-3.14.3, FR-ONB-12)."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

from fastapi.testclient import TestClient

from sbx_studio.api.security import BOOTSTRAP_HEADER, STATE_HEADER, STATE_HEADER_VALUE
from sbx_studio.app.composition import compose
from sbx_studio.app.state import AppState
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore

BOOTSTRAP = "b" * 43
FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"
STATE_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}


async def test_startup_creates_employee_starter_library(
    make_state: Callable[..., AppState],
    make_client: Callable[..., TestClient],
) -> None:
    state = make_state()
    state.settings.update(lambda data: setattr(data, "simple_interface", True))
    composition = compose(
        state,
        sbx_api=FakeSbx(RecordStore(FIXTURES)),
        network_ports=False,
    )
    await composition.startup()
    try:
        root = state.config.data_dir / "library"
        assert (root / "library.yaml").is_file()
        refs = state.settings.data.libraries
        assert len(refs) == 1
        assert refs[0].path == str(root)
        assert state.settings.data.current_library == refs[0].id

        with make_client(state, extra_routers=composition.routers) as client:
            ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
            session = client.post(
                "/api/v1/auth/session",
                json={"ticket": ticket},
                headers=STATE_HEADERS,
            )
            assert session.status_code == 204
            response = client.get("/api/v1/onboarding")
            assert response.status_code == 200
            body = response.json()
            assert [step["id"] for step in body["steps"]] == [
                "sbx",
                "install",
                "login",
                "store",
                "key",
            ]
            by_id = {step["id"]: step for step in body["steps"]}
            assert by_id["store"]["data"] == {"count": 0}
    finally:
        await composition.shutdown()


async def test_startup_creates_employee_library_when_wizard_completed(
    make_state: Callable[..., AppState],
) -> None:
    state = make_state()
    state.settings.update(lambda data: setattr(data, "simple_interface", True))
    state.settings.update(
        lambda data: setattr(
            data,
            "onboarding",
            {
                "started": True,
                "completed": True,
                "completedAt": "2027-01-01T10:00:00.000Z",
                "steps": {},
            },
        )
    )
    composition = compose(
        state,
        sbx_api=FakeSbx(RecordStore(FIXTURES)),
        network_ports=False,
    )
    await composition.startup()
    try:
        root = state.config.data_dir / "library"
        assert (root / "library.yaml").is_file()
        assert [ref.path for ref in state.settings.data.libraries] == [str(root)]
    finally:
        await composition.shutdown()


async def test_startup_full_mode_does_not_create_starter_library(
    make_state: Callable[..., AppState],
) -> None:
    state = make_state()
    # Полный режим — существующая установка (чистая установка даёт режим сотрудника, T-3.14.1).
    state.settings.update(lambda data: setattr(data, "simple_interface", False))
    composition = compose(
        state,
        sbx_api=FakeSbx(RecordStore(FIXTURES)),
        network_ports=False,
    )
    await composition.startup()
    try:
        assert not (state.config.data_dir / "library").exists()
        assert state.settings.data.libraries == []
    finally:
        await composition.shutdown()


async def test_startup_employee_mode_failed_library_creation_does_not_fail(
    make_state: Callable[..., AppState],
) -> None:
    state = make_state()
    # Каталог данных недоступен для библиотеки: на месте папки — файл
    data_dir = state.config.data_dir
    data_dir.mkdir(parents=True, exist_ok=True)
    (data_dir / "library").write_text("not a directory", encoding="utf-8")
    state.settings.update(lambda data: setattr(data, "simple_interface", True))
    composition = compose(
        state,
        sbx_api=FakeSbx(RecordStore(FIXTURES)),
        network_ports=False,
    )
    await composition.startup()
    try:
        assert state.settings.data.libraries == []
        assert state.settings.data.current_library is None
    finally:
        await composition.shutdown()
