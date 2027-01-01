"""Маршруты мастера первого запуска: контракт, заголовок состояния, ошибки."""

from __future__ import annotations

import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from sbx_studio.api.security import BOOTSTRAP_HEADER, STATE_HEADER, STATE_HEADER_VALUE
from sbx_studio.app.composition import compose
from sbx_studio.app.state import AppState
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.store.settings import SettingsStore

FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"
BOOTSTRAP = "b" * 43
STATE_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}
POST_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE}


@pytest.fixture
def client(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> Iterator[TestClient]:
    state = make_state()
    composition = compose(
        state,
        sbx_api=FakeSbx(RecordStore(FIXTURES)),
        network_ports=False,
    )
    with make_client(state, extra_routers=composition.routers) as built:
        ticket = built.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
        session = built.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)
        assert session.status_code == 204
        yield built


def test_get_onboarding_clean_install_defaults_to_employee_mode(client: TestClient) -> None:
    """Чистая установка включает режим сотрудника: пять шагов мастера (FR-APP-11)."""
    response = client.get("/api/v1/onboarding")
    assert response.status_code == 200
    body = response.json()
    assert body["state"]["started"] is False
    assert body["state"]["completed"] is False
    assert body["nextStep"] == "sbx"
    assert [step["id"] for step in body["steps"]] == [
        "sbx",
        "install",
        "login",
        "store",
        "key",
    ]
    by_id = {step["id"]: step for step in body["steps"]}
    assert by_id["store"]["status"] == "pending"
    assert by_id["store"]["data"] == {"count": 0}


def test_get_onboarding_full_mode_contract(client: TestClient) -> None:
    _enable_full_mode(client)
    response = client.get("/api/v1/onboarding")
    assert response.status_code == 200
    body = response.json()
    assert body["state"]["started"] is False
    assert body["state"]["completed"] is False
    assert body["state"]["completedAt"] is None
    assert body["nextStep"] == "sbx"
    assert [step["id"] for step in body["steps"]] == [
        "sbx",
        "install",
        "login",
        "ssh",
        "policy",
        "telemetry",
        "library",
        "image",
        "key",
        "profile",
    ]
    by_id = {step["id"]: step for step in body["steps"]}
    assert by_id["sbx"]["status"] == "pending"
    assert set(by_id["sbx"]["data"]) == {
        "found",
        "path",
        "clientVersion",
        "verified",
        "verifiedRange",
    }
    assert by_id["install"]["data"] is True
    assert by_id["login"]["data"] == "authenticated"
    assert by_id["ssh"]["data"] == {"configured": True}
    assert by_id["policy"]["data"] == "deny-all"
    assert by_id["telemetry"]["data"] == {"disabled": True}
    assert by_id["library"]["data"]["connected"] is False
    assert by_id["image"]["data"] == {"count": 0}
    assert by_id["key"]["data"] == {"providers": [], "total": 0, "withKey": 0}
    assert by_id["profile"]["data"] == {"profiles": 0, "images": 0}


def test_post_step_requires_state_header_and_updates_next(client: TestClient) -> None:
    no_header = client.post("/api/v1/onboarding/steps/sbx", json={"status": "done"})
    assert no_header.status_code == 403
    assert no_header.json()["error"]["code"] == "auth.state_header_required"

    response = client.post(
        "/api/v1/onboarding/steps/sbx",
        json={"status": "done"},
        headers=POST_HEADERS,
    )
    assert response.status_code == 200
    body = response.json()
    assert body["state"]["started"] is True
    assert body["state"]["steps"]["sbx"]["status"] == "done"
    assert body["steps"][0]["status"] == "done"
    assert body["nextStep"] == "install"

    skipped = client.post(
        "/api/v1/onboarding/steps/install",
        json={"status": "skipped"},
        headers=POST_HEADERS,
    )
    assert skipped.status_code == 200
    assert skipped.json()["nextStep"] == "login"


def test_post_step_unknown_is_404(client: TestClient) -> None:
    response = client.post(
        "/api/v1/onboarding/steps/nope",
        json={"status": "done"},
        headers=POST_HEADERS,
    )
    assert response.status_code == 404, f"{response.status_code} {response.text}"
    error = response.json()["error"]
    assert error["code"] == "onboarding.step_unknown"
    assert error["params"]["step"] == "nope"


def test_finish_skips_remaining_and_completes(client: TestClient) -> None:
    response = client.post(
        "/api/v1/onboarding/finish",
        json={"skipped": True},
        headers=POST_HEADERS,
    )
    assert response.status_code == 200
    body = response.json()
    assert body["state"]["started"] is True
    assert body["state"]["completed"] is True
    assert body["state"]["completedAt"] is not None
    assert body["nextStep"] is None
    assert all(step["status"] == "skipped" for step in body["steps"])


def test_onboarding_library_creates_current_and_rejects_non_empty(
    client: TestClient, tmp_path: Path
) -> None:
    target = tmp_path / "starter"
    response = client.post(
        "/api/v1/onboarding/library",
        json={"path": str(target)},
        headers=POST_HEADERS,
    )
    assert response.status_code == 201
    ref = response.json()
    assert ref["name"] == "starter"
    assert ref["path"] == str(target)
    assert (target / "library.yaml").is_file()

    current = client.get("/api/v1/library")
    assert current.status_code == 200
    assert current.json()["id"] == ref["id"]

    busy = tmp_path / "busy"
    busy.mkdir()
    (busy / "x.txt").write_text("x", encoding="utf-8")
    rejected = client.post(
        "/api/v1/onboarding/library",
        json={"path": str(busy)},
        headers=POST_HEADERS,
    )
    assert rejected.status_code == 409
    assert rejected.json()["error"]["code"] == "library.not_empty"


def test_onboarding_policy_submits_operation(client: TestClient) -> None:
    policy = client.post("/api/v1/onboarding/policy", headers=POST_HEADERS)
    assert policy.status_code == 202
    assert policy.json()["type"] == "policy.apply"
    assert policy.json()["queueClass"] == "policy"


def test_onboarding_telemetry_route_is_removed(client: TestClient) -> None:
    """Маршрут без вызывающей стороны убран (D-74, T-3.14.30).

    POST на снятый адрес попадает только в SPA-заглушку ``GET /{path:path}`` —
    метод не разрешён (405), маршрута мастера нет.
    """
    response = client.post("/api/v1/onboarding/telemetry", headers=POST_HEADERS)
    assert response.status_code == 405
    assert response.json()["error"]["code"] == "request.method_not_allowed"


def _wait_operation(client: TestClient, operation_id: str) -> dict[str, Any]:
    deadline = time.monotonic() + 5.0
    while time.monotonic() < deadline:
        response = client.get(f"/api/v1/operations/{operation_id}")
        if response.status_code == 200:
            body: dict[str, Any] = response.json()
            if body["status"] in ("succeeded", "failed", "interrupted"):
                return body
        time.sleep(0.02)
    raise AssertionError(f"operation {operation_id} did not finish")


def test_onboarding_ssh_submits_setup_and_remove_operations(client: TestClient) -> None:
    setup = client.post("/api/v1/onboarding/ssh", headers=POST_HEADERS)
    assert setup.status_code == 202
    setup_body = setup.json()
    assert setup_body["type"] == "system.ssh_setup"
    assert setup_body["queueClass"] == "settings"
    assert setup_body["title"]["code"] == "op.system.ssh_setup"
    assert _wait_operation(client, setup_body["id"])["status"] == "succeeded"

    remove = client.post("/api/v1/onboarding/ssh/remove", headers=POST_HEADERS)
    assert remove.status_code == 202
    remove_body = remove.json()
    assert remove_body["type"] == "system.ssh_remove"
    assert remove_body["queueClass"] == "settings"
    assert remove_body["title"]["code"] == "op.system.ssh_remove"
    assert _wait_operation(client, remove_body["id"])["status"] == "succeeded"


def test_onboarding_ssh_step_is_updated_like_other_steps(client: TestClient) -> None:
    _enable_full_mode(client)
    for step_id in ("sbx", "install", "login"):
        done = client.post(
            f"/api/v1/onboarding/steps/{step_id}",
            json={"status": "done"},
            headers=POST_HEADERS,
        )
        assert done.status_code == 200
    skipped = client.post(
        "/api/v1/onboarding/steps/ssh",
        json={"status": "skipped"},
        headers=POST_HEADERS,
    )
    assert skipped.status_code == 200
    body = skipped.json()
    assert body["state"]["steps"]["ssh"]["status"] == "skipped"
    assert body["nextStep"] == "policy"


def test_onboarding_key_step_is_done_and_skipped_like_other_steps(client: TestClient) -> None:
    # Шаг `key` необязательный (FR-ONB-09): статус ставится общим маршрутом.
    _enable_full_mode(client)
    for step_id in ("sbx", "install", "login", "ssh", "policy", "telemetry", "library", "image"):
        done = client.post(
            f"/api/v1/onboarding/steps/{step_id}",
            json={"status": "done"},
            headers=POST_HEADERS,
        )
        assert done.status_code == 200, step_id
    marked = client.post(
        "/api/v1/onboarding/steps/key",
        json={"status": "done"},
        headers=POST_HEADERS,
    )
    assert marked.status_code == 200
    body = marked.json()
    assert body["state"]["steps"]["key"]["status"] == "done"
    assert body["state"]["steps"]["key"]["at"] is not None
    assert body["nextStep"] == "profile"

    reset = client.post(
        "/api/v1/onboarding/steps/key",
        json={"status": "skipped"},
        headers=POST_HEADERS,
    )
    assert reset.status_code == 200
    body = reset.json()
    assert body["state"]["steps"]["key"]["status"] == "skipped"
    assert body["nextStep"] == "profile"


def test_onboarding_state_persists_across_store_restart(
    make_state: Callable[..., AppState],
    make_client: Callable[..., TestClient],
    tmp_path: Path,
) -> None:
    data_dir = tmp_path / "data"
    state = make_state(data_dir=data_dir)
    composition = compose(
        state,
        sbx_api=FakeSbx(RecordStore(FIXTURES)),
        network_ports=False,
    )
    built = make_client(state, extra_routers=composition.routers)
    ticket = built.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    built.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)
    built.post(
        "/api/v1/onboarding/steps/sbx",
        json={"status": "done"},
        headers=POST_HEADERS,
    )

    # Перезапуск: новый экземпляр хранилища читает тот же файл.
    reread = SettingsStore(data_dir / "settings.json")
    from sbx_studio.onboarding.state import next_step, parse_state

    restored = parse_state(reread.data.onboarding)
    assert restored.started is True
    assert restored.steps["sbx"].status == "done"
    assert next_step(restored) == "install"


def _enable_employee_mode(client: TestClient) -> None:
    response = client.patch(
        "/api/v1/settings",
        json={"simpleInterface": True},
        headers=POST_HEADERS,
    )
    assert response.status_code == 200


def _enable_full_mode(client: TestClient) -> None:
    response = client.patch(
        "/api/v1/settings",
        json={"simpleInterface": False},
        headers=POST_HEADERS,
    )
    assert response.status_code == 200


def test_onboarding_employee_mode_returns_five_steps(client: TestClient) -> None:
    _enable_employee_mode(client)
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
    assert body["nextStep"] == "sbx"
    by_id = {step["id"]: step for step in body["steps"]}
    assert by_id["store"]["status"] == "pending"
    assert by_id["store"]["data"] == {"count": 0}
    # Общий словарь состояния знает все шаги обоих режимов
    assert "store" in body["state"]["steps"]
    assert "ssh" in body["state"]["steps"]


def test_onboarding_store_step_is_marked_done_and_advances(client: TestClient) -> None:
    _enable_employee_mode(client)
    updated: dict[str, Any] = {}
    for step_id in ("sbx", "install", "login"):
        response = client.post(
            f"/api/v1/onboarding/steps/{step_id}",
            json={"status": "done"},
            headers=POST_HEADERS,
        )
        assert response.status_code == 200, step_id
        updated = response.json()
    assert updated["nextStep"] == "store"

    marked = client.post(
        "/api/v1/onboarding/steps/store",
        json={"status": "done"},
        headers=POST_HEADERS,
    )
    assert marked.status_code == 200
    body = marked.json()
    assert body["state"]["steps"]["store"]["status"] == "done"
    assert body["state"]["steps"]["store"]["at"] is not None
    assert body["nextStep"] == "key"


def test_onboarding_full_mode_skips_store_step_and_keeps_statuses(client: TestClient) -> None:
    _enable_employee_mode(client)
    for step_id in ("sbx", "install", "login", "store"):
        response = client.post(
            f"/api/v1/onboarding/steps/{step_id}",
            json={"status": "done"},
            headers=POST_HEADERS,
        )
        assert response.status_code == 200, step_id

    # Переключение в полный режим: состав прежний, шаг store не показывается,
    # а сохранённый статус остаётся в общем словаре
    disabled = client.patch(
        "/api/v1/settings",
        json={"simpleInterface": False},
        headers=POST_HEADERS,
    )
    assert disabled.status_code == 200
    full = client.get("/api/v1/onboarding")
    assert full.status_code == 200
    body = full.json()
    assert [step["id"] for step in body["steps"]] == [
        "sbx",
        "install",
        "login",
        "ssh",
        "policy",
        "telemetry",
        "library",
        "image",
        "key",
        "profile",
    ]
    assert body["nextStep"] == "ssh"
    assert body["state"]["steps"]["store"]["status"] == "done"

    # Обратно в режим сотрудника: шаг store уже выполнен, следующий — key
    _enable_employee_mode(client)
    back = client.get("/api/v1/onboarding").json()
    assert [step["id"] for step in back["steps"]] == [
        "sbx",
        "install",
        "login",
        "store",
        "key",
    ]
    assert back["nextStep"] == "key"


def _authorize(client: TestClient) -> None:
    ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    session = client.post(
        "/api/v1/auth/session",
        json={"ticket": ticket},
        headers=STATE_HEADERS,
    )
    assert session.status_code == 204


def test_get_onboarding_employee_mode_creates_starter_library(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    state.settings.update(lambda data: setattr(data, "simple_interface", True))
    composition = compose(
        state,
        sbx_api=FakeSbx(RecordStore(FIXTURES)),
        network_ports=False,
    )
    with make_client(state, extra_routers=composition.routers) as client:
        _authorize(client)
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

    root = state.config.data_dir / "library"
    assert (root / "library.yaml").is_file()
    refs = state.settings.data.libraries
    assert len(refs) == 1
    assert refs[0].path == str(root)
    assert state.settings.data.current_library == refs[0].id


def test_get_onboarding_full_mode_does_not_create_starter_library(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    # Полный режим — существующая установка (чистая установка даёт режим сотрудника, T-3.14.1).
    state.settings.update(lambda data: setattr(data, "simple_interface", False))
    composition = compose(
        state,
        sbx_api=FakeSbx(RecordStore(FIXTURES)),
        network_ports=False,
    )
    with make_client(state, extra_routers=composition.routers) as client:
        _authorize(client)
        response = client.get("/api/v1/onboarding")
        assert response.status_code == 200
        body = response.json()
        assert len(body["steps"]) == 10
        assert "store" not in {step["id"] for step in body["steps"]}

    assert not (state.config.data_dir / "library").exists()
    assert state.settings.data.libraries == []


def test_employee_mode_failed_library_creation_keeps_onboarding_and_store_error(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    # Каталог данных недоступен для библиотеки: на месте папки — файл
    (state.config.data_dir / "library").write_text("not a directory", encoding="utf-8")
    state.settings.update(lambda data: setattr(data, "simple_interface", True))
    composition = compose(
        state,
        sbx_api=FakeSbx(RecordStore(FIXTURES)),
        network_ports=False,
    )
    with make_client(state, extra_routers=composition.routers) as client:
        _authorize(client)
        onboarding = client.get("/api/v1/onboarding")
        assert onboarding.status_code == 200
        body = onboarding.json()
        assert [step["id"] for step in body["steps"]] == [
            "sbx",
            "install",
            "login",
            "store",
            "key",
        ]
        by_id = {step["id"]: step for step in body["steps"]}
        assert by_id["store"]["data"] == {"count": 0}

        saved = client.put(
            "/api/v1/stores/corp-nexus",
            json={
                "document": {
                    "schema": 1,
                    "title": "Корпоративный Nexus",
                    "kind": "oci",
                    "endpoint": "nexus.corp.local:8443",
                    "namespace": "sbx",
                    "auth": {"method": "anonymous"},
                }
            },
            headers=POST_HEADERS,
        )
        assert saved.status_code == 409
        assert saved.json()["error"]["code"] == "library.no_current"

    assert state.settings.data.libraries == []
