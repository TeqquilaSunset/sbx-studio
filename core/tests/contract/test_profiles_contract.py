"""Контракт маршрутов профилей запуска через приложение: статусы, тело, пароль.

Приложение собирается как настоящее: каркас API с проверкой сеанса и заголовка
`X-Sbx-Studio`, служба профилей на заглушках клиента и хранилища учётных данных.
Тело пароля отдаётся только маршрутом `GET /profiles/{id}/password` и не попадает
в прочие ответы.
"""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter
from fastapi.testclient import TestClient
from unit.profiles.fakes import FakeCredentials, StubSbx, port, summary

from sbx_studio.api.app import create_app
from sbx_studio.api.profiles import build_profiles_router
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.config import AppConfig
from sbx_studio.app.state import AppState
from sbx_studio.profiles.service import ProfileService
from sbx_studio.profiles.store import ProfileStore
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

BOOTSTRAP = "b" * 43
PORT = 8123
PREFIX = "/api/v1"
STATE_HEADER_ONLY = {STATE_HEADER: STATE_HEADER_VALUE}
BOOTSTRAP_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}
MARKER = "SECRET-MARKER-contract-1234567890"


class Harness:
    """Каркас API и служба профилей на заглушках."""

    def __init__(self, tmp_path: Path, *, client: StubSbx | None = None) -> None:
        self.data_dir = tmp_path / "data"
        self.credentials = FakeCredentials()
        self.client_stub = client or StubSbx()
        self.store = ProfileStore(self.data_dir)
        self.settings = SettingsStore(self.data_dir / "settings.json")
        service = ProfileService(
            store=self.store,
            settings=self.settings,
            client=self.client_stub.as_api(),
            credentials=self.credentials.as_store(),
        )
        scrubber = SecretScrubber()
        self.state = AppState(
            version="0.1.0.dev0",
            config=AppConfig.create(data_dir=self.data_dir, port=PORT),
            settings=self.settings,
            auth=AuthService(BOOTSTRAP, scrubber=scrubber),
            scrubber=scrubber,
            policy=SecurityPolicy(port=PORT),
            port=PORT,
            started_at=utcnow(),
            webui_dir=self.data_dir / "webui",
        )
        versioned = APIRouter()
        versioned.include_router(build_profiles_router(service), prefix=PREFIX)
        self._client = TestClient(
            create_app(self.state, extra_routers=[versioned]),
            base_url=f"http://127.0.0.1:{PORT}",
        )
        self.http: TestClient = self._client

    def __enter__(self) -> Harness:
        self.http = self._client.__enter__()
        ticket = self.http.post(f"{PREFIX}/auth/tickets", headers=BOOTSTRAP_HEADERS).json()[
            "ticket"
        ]
        exchanged = self.http.post(
            f"{PREFIX}/auth/session",
            json={"ticket": ticket},
            headers=STATE_HEADER_ONLY,
        )
        assert exchanged.status_code == 204
        return self

    def __exit__(self, *exc: object) -> None:
        self._client.__exit__(*exc)


def profile_body(profile_id: str = "demo", **overrides: object) -> dict[str, object]:
    body: dict[str, object] = {
        "id": profile_id,
        "title": "Demo profile",
        "image": "opencode",
        "sandbox": {
            "name": "sbx1",
            "mode": "server",
            "workspaces": {"primary": "C:/work/demo"},
        },
        "server": {"port": 4096, "credentialRef": "keyring"},
    }
    body.update(overrides)
    return body


def test_create_list_read_update_delete_contract(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert h.http.get(f"{PREFIX}/profiles").json() == []

        created = h.http.post(f"{PREFIX}/profiles", json=profile_body(), headers=STATE_HEADER_ONLY)
        assert created.status_code == 201
        body = created.json()
        assert set(body) == {"profile", "sandbox", "address"}
        assert body["profile"]["id"] == "demo"
        assert body["profile"]["title"] == "Demo profile"
        assert body["profile"]["image"] == "opencode"
        assert body["profile"]["sandbox"]["name"] == "sbx1"
        assert body["profile"]["createdAt"].endswith("Z")
        assert body["profile"]["updatedAt"].endswith("Z")
        assert body["sandbox"] is None
        assert body["address"] is None

        listed = h.http.get(f"{PREFIX}/profiles")
        assert listed.status_code == 200
        assert [item["profile"]["id"] for item in listed.json()] == ["demo"]

        read = h.http.get(f"{PREFIX}/profiles/demo")
        assert read.status_code == 200
        assert read.json()["profile"]["id"] == "demo"

        updated_body = profile_body(title="Updated", sandbox={"name": "sbx1", "mode": "terminal"})
        updated = h.http.put(
            f"{PREFIX}/profiles/demo", json=updated_body, headers=STATE_HEADER_ONLY
        )
        assert updated.status_code == 200
        updated_json = updated.json()["profile"]
        assert updated_json["title"] == "Updated"
        assert updated_json["sandbox"]["mode"] == "terminal"
        assert updated_json["createdAt"] == body["profile"]["createdAt"]

        deleted = h.http.delete(f"{PREFIX}/profiles/demo", headers=STATE_HEADER_ONLY)
        assert deleted.status_code == 204
        assert deleted.content == b""
        assert h.http.get(f"{PREFIX}/profiles/demo").status_code == 404


def test_errors_400_404_409(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        empty_id = h.http.post(
            f"{PREFIX}/profiles",
            json=profile_body(""),
            headers=STATE_HEADER_ONLY,
        )
        assert empty_id.status_code == 400
        error = empty_id.json()["error"]
        assert error["code"] == "profile.id_invalid"
        assert error["params"]["reason"] == "required"

        bad_id = h.http.post(
            f"{PREFIX}/profiles",
            json=profile_body("Bad_ID"),
            headers=STATE_HEADER_ONLY,
        )
        assert bad_id.status_code == 400
        assert bad_id.json()["error"]["code"] == "profile.id_invalid"

        created = h.http.post(f"{PREFIX}/profiles", json=profile_body(), headers=STATE_HEADER_ONLY)
        assert created.status_code == 201

        duplicate = h.http.post(
            f"{PREFIX}/profiles", json=profile_body(), headers=STATE_HEADER_ONLY
        )
        assert duplicate.status_code == 409
        assert duplicate.json()["error"]["code"] == "profile.already_exists"

        missing = h.http.get(f"{PREFIX}/profiles/missing")
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "profile.not_found"

        mismatch = h.http.put(
            f"{PREFIX}/profiles/demo",
            json=profile_body("other"),
            headers=STATE_HEADER_ONLY,
        )
        assert mismatch.status_code == 400
        assert mismatch.json()["error"]["code"] == "profile.id_invalid"

        wrong_update = h.http.put(
            f"{PREFIX}/profiles/missing",
            json=profile_body("missing"),
            headers=STATE_HEADER_ONLY,
        )
        assert wrong_update.status_code == 404
        assert wrong_update.json()["error"]["code"] == "profile.not_found"

        delete_missing = h.http.delete(f"{PREFIX}/profiles/missing", headers=STATE_HEADER_ONLY)
        assert delete_missing.status_code == 404
        assert delete_missing.json()["error"]["code"] == "profile.not_found"


def test_live_facts_in_contract(tmp_path: Path) -> None:
    stub = StubSbx(
        sandboxes=[summary("sbx1", status="running", agent="opencode")],
        ports={"sbx1": [port(host=18080, sandbox=4096)]},
    )
    with Harness(tmp_path, client=stub) as h:
        created = h.http.post(f"{PREFIX}/profiles", json=profile_body(), headers=STATE_HEADER_ONLY)
        assert created.status_code == 201
        body = created.json()
        assert body["sandbox"] == {"name": "sbx1", "state": "running", "agent": "opencode"}
        assert body["address"] == "http://127.0.0.1:18080"


def test_password_routes_and_body_is_not_reflected(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        created = h.http.post(f"{PREFIX}/profiles", json=profile_body(), headers=STATE_HEADER_ONLY)
        assert created.status_code == 201
        assert MARKER not in created.text

        ensure = h.http.post(f"{PREFIX}/profiles/demo/password/ensure", headers=STATE_HEADER_ONLY)
        assert ensure.status_code == 200
        info = ensure.json()
        assert info["source"] == "keyring"
        assert info["generated"] is True
        assert info["warning"] is None
        assert "value" not in info

        shown = h.http.get(f"{PREFIX}/profiles/demo/password")
        assert shown.status_code == 200
        value = shown.json()
        assert value["source"] == "keyring"
        assert len(value["value"]) == 32
        generated_secret = value["value"]

        replaced = h.http.post(
            f"{PREFIX}/profiles/demo/password",
            json={"value": MARKER},
            headers=STATE_HEADER_ONLY,
        )
        assert replaced.status_code == 200
        assert replaced.json()["generated"] is False
        assert MARKER not in replaced.text
        assert generated_secret not in replaced.text

        after = h.http.get(f"{PREFIX}/profiles/demo/password")
        assert after.status_code == 200
        assert after.json() == {"value": MARKER, "source": "keyring"}

        # Значение не отражается в списке, карточке и других ответах.
        for response in (
            h.http.get(f"{PREFIX}/profiles"),
            h.http.get(f"{PREFIX}/profiles/demo"),
            h.http.put(
                f"{PREFIX}/profiles/demo",
                json=profile_body(title="Again"),
                headers=STATE_HEADER_ONLY,
            ),
        ):
            assert response.status_code in (200, 201)
            assert MARKER not in response.text
            assert generated_secret not in response.text
            assert "password" not in response.text

        h.http.post(
            f"{PREFIX}/profiles",
            json=profile_body("other", sandbox={"name": "sbx-other", "mode": "server"}),
            headers=STATE_HEADER_ONLY,
        )
        missing_password = h.http.get(f"{PREFIX}/profiles/other/password")
        assert missing_password.status_code == 404
        assert missing_password.json()["error"]["code"] == "profile.password_missing"

        missing_profile = h.http.get(f"{PREFIX}/profiles/missing/password")
        assert missing_profile.status_code == 404
        assert missing_profile.json()["error"]["code"] == "profile.not_found"
