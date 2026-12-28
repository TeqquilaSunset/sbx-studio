"""Контракт маршрутов профилей запуска через приложение: статусы, тело, пароль.

Приложение собирается как настоящее: каркас API с проверкой сеанса и заголовка
`X-Sbx-Studio`, служба профилей на заглушках клиента и хранилища учётных данных.
Тело пароля отдаётся только маршрутом `GET /profiles/{id}/password` и не попадает
в прочие ответы.
"""

from __future__ import annotations

from copy import deepcopy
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
from sbx_studio.library.service import LibraryService
from sbx_studio.profiles.service import ProfileService
from sbx_studio.profiles.store import ProfileStore
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shell.shortcuts import ShortcutService, profiles_title_lookup
from sbx_studio.store.settings import SettingsStore

BOOTSTRAP = "b" * 43
PORT = 8123
PREFIX = "/api/v1"
STATE_HEADER_ONLY = {STATE_HEADER: STATE_HEADER_VALUE}
BOOTSTRAP_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}
MARKER = "SECRET-MARKER-contract-1234567890"


class Harness:
    """Каркас API и служба профилей на заглушках."""

    def __init__(
        self,
        tmp_path: Path,
        *,
        client: StubSbx | None = None,
        with_library: bool = True,
    ) -> None:
        self.data_dir = tmp_path / "data"
        self.credentials = FakeCredentials()
        self.client_stub = client or StubSbx()
        self.store = ProfileStore(self.data_dir)
        self.settings = SettingsStore(self.data_dir / "settings.json")
        self.library = LibraryService(self.settings)
        self.library_id: str | None = None
        if with_library:
            self.library_id = self.library.create_library(tmp_path / "lib").id
        service = ProfileService(
            store=self.store,
            settings=self.settings,
            client=self.client_stub.as_api(),
            credentials=self.credentials.as_store(),
            library=self.library,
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
        shortcut_service = ShortcutService(
            desktop_executable=None,
            desktop_args=[],
            profile_title=profiles_title_lookup(service),
        )
        versioned = APIRouter()
        versioned.include_router(build_profiles_router(service, shortcut_service), prefix=PREFIX)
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
        "server": {"port": 4096},
    }
    body.update(overrides)
    return body


def test_create_list_read_update_delete_contract(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert h.http.get(f"{PREFIX}/profiles").json() == {
            "profiles": [],
            "unreadableFiles": [],
        }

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
        assert [item["profile"]["id"] for item in listed.json()["profiles"]] == ["demo"]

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


def test_unreadable_profile_file_keeps_remaining_list(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        created = h.http.post(f"{PREFIX}/profiles", json=profile_body(), headers=STATE_HEADER_ONLY)
        assert created.status_code == 201
        (h.data_dir / "profiles" / "broken.yaml").write_text(
            "schema: 1\n  bad: [\n", encoding="utf-8"
        )

        listed = h.http.get(f"{PREFIX}/profiles")

        assert listed.status_code == 200
        body = listed.json()
        assert [item["profile"]["id"] for item in body["profiles"]] == ["demo"]
        assert body["unreadableFiles"] == [{"file": "broken.yaml", "code": "profile.file_invalid"}]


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


def test_live_facts_without_explicit_server_port_contract(tmp_path: Path) -> None:
    stub = StubSbx(
        sandboxes=[summary("sbx1", status="running", agent="opencode")],
        ports={"sbx1": [port(host=18080, sandbox=4096)]},
    )
    with Harness(tmp_path, client=stub) as h:
        body = profile_body()
        body.pop("server")
        created = h.http.post(f"{PREFIX}/profiles", json=body, headers=STATE_HEADER_ONLY)
        assert created.status_code == 201
        view = created.json()
        assert view["profile"]["server"] == {"port": None}
        assert view["address"] == "http://127.0.0.1:18080"

        listed = h.http.get(f"{PREFIX}/profiles").json()
        assert listed["profiles"][0]["address"] == "http://127.0.0.1:18080"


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


def test_duplicate_route_contract(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        # Файл профиля — место хранения пароля сервера (настройка приложения)
        h.settings.update(lambda data: setattr(data, "server_password_store", "file"))
        created = h.http.post(
            f"{PREFIX}/profiles",
            json=profile_body(
                "demo",
                server={"port": 4096},
            ),
            headers=STATE_HEADER_ONLY,
        )
        assert created.status_code == 201
        replaced = h.http.post(
            f"{PREFIX}/profiles/demo/password",
            json={"value": MARKER},
            headers=STATE_HEADER_ONLY,
        )
        assert replaced.status_code == 200

        duplicated = h.http.post(
            f"{PREFIX}/profiles/demo/duplicate",
            json={"id": "copy", "title": "Копия"},
            headers=STATE_HEADER_ONLY,
        )
        assert duplicated.status_code == 201
        body = duplicated.json()
        assert body["profile"]["id"] == "copy"
        assert body["profile"]["title"] == "Копия"
        # Имя песочницы не копируется: по умолчанию — имя образа.
        assert body["profile"]["sandbox"]["name"] == "opencode"
        assert body["profile"]["createdAt"].endswith("Z")
        assert MARKER not in duplicated.text

        kept = h.http.post(
            f"{PREFIX}/profiles/demo/duplicate",
            json={"id": "copy2"},
            headers=STATE_HEADER_ONLY,
        )
        assert kept.status_code == 201
        assert kept.json()["profile"]["title"] == "Demo profile"

        # Пароль не копируется: у копии его нет.
        password = h.http.get(f"{PREFIX}/profiles/copy/password")
        assert password.status_code == 404
        assert password.json()["error"]["code"] == "profile.password_missing"

        empty = h.http.post(
            f"{PREFIX}/profiles/demo/duplicate",
            json={"id": ""},
            headers=STATE_HEADER_ONLY,
        )
        assert empty.status_code == 400
        assert empty.json()["error"]["code"] == "profile.id_invalid"
        assert empty.json()["error"]["params"]["reason"] == "required"

        invalid = h.http.post(
            f"{PREFIX}/profiles/demo/duplicate",
            json={"id": "Bad_ID"},
            headers=STATE_HEADER_ONLY,
        )
        assert invalid.status_code == 400
        assert invalid.json()["error"]["code"] == "profile.id_invalid"

        occupied = h.http.post(
            f"{PREFIX}/profiles/demo/duplicate",
            json={"id": "copy"},
            headers=STATE_HEADER_ONLY,
        )
        assert occupied.status_code == 409
        assert occupied.json()["error"]["code"] == "profile.already_exists"

        missing = h.http.post(
            f"{PREFIX}/profiles/missing/duplicate",
            json={"id": "copy3"},
            headers=STATE_HEADER_ONLY,
        )
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "profile.not_found"


def test_sbxenv_route_contract(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        # Файл профиля — место хранения пароля сервера (настройка приложения)
        h.settings.update(lambda data: setattr(data, "server_password_store", "file"))
        created = h.http.post(
            f"{PREFIX}/profiles",
            json=profile_body(
                "demo",
                server={"port": 4096},
            ),
            headers=STATE_HEADER_ONLY,
        )
        assert created.status_code == 201
        h.http.post(
            f"{PREFIX}/profiles/demo/password",
            json={"value": MARKER},
            headers=STATE_HEADER_ONLY,
        )

        exported = h.http.post(
            f"{PREFIX}/profiles/demo/sbxenv",
            headers=STATE_HEADER_ONLY,
        )
        assert exported.status_code == 200
        body = exported.json()
        assert set(body) == {"yaml", "limitations"}
        yaml = body["yaml"]
        assert "schemaVersion: '1'" in yaml
        assert "name: sbx1" in yaml
        assert "agent: opencode" in yaml
        assert "workspace: C:/work/demo" in yaml
        assert "template: docker.io/library/opencode:0.1.0" in yaml
        assert "pullPolicy: never" in yaml
        assert "NO_PROXY:" in yaml
        assert "sandbox: 4096" in yaml
        assert MARKER not in exported.text
        assert "password" not in yaml.lower()
        assert "network" not in yaml.lower()
        limitation_codes = [item["code"] for item in body["limitations"]]
        assert "profile.sbxenv.limit.password" in limitation_codes
        assert "profile.sbxenv.limit.ports" in limitation_codes
        assert "profile.sbxenv.limit.provider" not in limitation_codes

        missing = h.http.post(
            f"{PREFIX}/profiles/missing/sbxenv",
            headers=STATE_HEADER_ONLY,
        )
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "profile.not_found"

        invalid = h.http.post(
            f"{PREFIX}/profiles/Bad_ID/sbxenv",
            headers=STATE_HEADER_ONLY,
        )
        assert invalid.status_code == 400
        assert invalid.json()["error"]["code"] == "profile.id_invalid"

        h.http.post(
            f"{PREFIX}/profiles",
            json=profile_body("no-image", image="no-such-image"),
            headers=STATE_HEADER_ONLY,
        )
        image_missing = h.http.post(
            f"{PREFIX}/profiles/no-image/sbxenv",
            headers=STATE_HEADER_ONLY,
        )
        assert image_missing.status_code == 404
        assert image_missing.json()["error"]["code"] == "render.image_not_found"

    with Harness(tmp_path / "no-library", with_library=False) as h:
        h.http.post(f"{PREFIX}/profiles", json=profile_body("demo"), headers=STATE_HEADER_ONLY)
        no_library = h.http.post(
            f"{PREFIX}/profiles/demo/sbxenv",
            headers=STATE_HEADER_ONLY,
        )
        assert no_library.status_code == 409
        assert no_library.json()["error"]["code"] == "library.no_current"


def test_export_and_import_routes_contract(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        # Файл профиля — место хранения пароля сервера (настройка приложения)
        h.settings.update(lambda data: setattr(data, "server_password_store", "file"))
        created = h.http.post(
            f"{PREFIX}/profiles",
            json=profile_body(
                "demo",
                server={"port": 4096},
            ),
            headers=STATE_HEADER_ONLY,
        )
        assert created.status_code == 201
        h.http.post(
            f"{PREFIX}/profiles/demo/password",
            json={"value": MARKER},
            headers=STATE_HEADER_ONLY,
        )

        exported = h.http.get(f"{PREFIX}/profiles/demo/export")
        assert exported.status_code == 200
        document = exported.json()
        assert set(document) == {"schema", "exportedAt", "appVersion", "library", "profile"}
        assert document["schema"] == 1
        assert document["exportedAt"].endswith("Z")
        assert document["library"]["id"] == h.library_id
        assert document["library"]["name"] == "lib"
        assert document["profile"]["id"] == "demo"
        # Место хранения пароля — настройка приложения: профиль его не называет
        assert set(document["profile"]["server"]) == {"port"}
        assert MARKER not in exported.text
        assert "password" not in exported.text

        missing_export = h.http.get(f"{PREFIX}/profiles/missing/export")
        assert missing_export.status_code == 404
        assert missing_export.json()["error"]["code"] == "profile.not_found"

        imported = h.http.post(
            f"{PREFIX}/profiles/import",
            json={"document": document, "id": "imported"},
            headers=STATE_HEADER_ONLY,
        )
        assert imported.status_code == 201
        result = imported.json()
        assert set(result) == {"view", "warnings"}
        assert result["warnings"] == []
        assert result["view"]["profile"]["id"] == "imported"
        assert result["view"]["profile"]["title"] == "Demo profile"
        assert result["view"]["profile"]["library"] == h.library_id
        assert result["view"]["profile"]["sandbox"]["name"] == "sbx1"

        occupied = h.http.post(
            f"{PREFIX}/profiles/import",
            json={"document": document, "id": "imported"},
            headers=STATE_HEADER_ONLY,
        )
        assert occupied.status_code == 409
        assert occupied.json()["error"]["code"] == "profile.already_exists"

        warned_doc = deepcopy(document)
        warned_doc["profile"]["id"] = "foreign"
        warned_doc["profile"]["image"] = "no-such-image"
        warned_doc["library"] = {"id": "lib-deadbeef", "name": "Чужая библиотека"}
        warned = h.http.post(
            f"{PREFIX}/profiles/import",
            json={"document": warned_doc},
            headers=STATE_HEADER_ONLY,
        )
        assert warned.status_code == 201
        warned_body = warned.json()
        assert [item["code"] for item in warned_body["warnings"]] == [
            "profile.import.library_missing",
            "profile.import.image_missing",
        ]
        assert warned_body["warnings"][0]["params"] == {"name": "Чужая библиотека"}
        assert warned_body["warnings"][1]["params"] == {"name": "no-such-image"}
        assert warned_body["view"]["profile"]["id"] == "foreign"
        assert warned_body["view"]["profile"]["library"] is None

        bad_schema = deepcopy(document)
        bad_schema["schema"] = 2
        bad_schema["profile"]["id"] = "bad-schema"
        invalid = h.http.post(
            f"{PREFIX}/profiles/import",
            json={"document": bad_schema},
            headers=STATE_HEADER_ONLY,
        )
        assert invalid.status_code == 400
        error = invalid.json()["error"]
        assert error["code"] == "profile.export_invalid"
        assert error["details"][0]["code"] == "profile.export.schema"
        assert error["details"][0]["key"] == "schema"

        malformed = h.http.post(
            f"{PREFIX}/profiles/import",
            json={"document": {"profile": {}}},
            headers=STATE_HEADER_ONLY,
        )
        assert malformed.status_code == 400
        assert malformed.json()["error"]["code"] == "request.invalid"
