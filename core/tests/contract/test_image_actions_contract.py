"""Контрактные тесты маршрутов состояния и действий образа через приложение.

Приложение собрано с настоящим корнем композиции (`compose`): библиотека,
профили, раздача и действия образа работают по-настоящему; клиент `sbx` —
подделка на записях репозитория. Проверяются маршруты состояния, дублирования,
переименования (файл, каталог, тары, профили) и удаления с отказом по ссылкам.
"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from sbx_studio.api.app import create_app
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.composition import compose
from sbx_studio.app.config import AppConfig
from sbx_studio.app.state import AppState
from sbx_studio.distribution.passport import (
    checksum_path_for,
    passport_path_for,
    write_checksum,
    write_passport,
)
from sbx_studio.library.service import LibraryService
from sbx_studio.pipeline.models import TarPassport
from sbx_studio.profiles.models import Profile
from sbx_studio.profiles.store import ProfileStore
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

REPO_ROOT = Path(__file__).resolve().parents[3]
FIXTURES = REPO_ROOT / "fixtures" / "sbx"
BOOTSTRAP = "b" * 43
PORT = 8123
PREFIX = "/api/v1"
STATE_HEADER_ONLY = {STATE_HEADER: STATE_HEADER_VALUE}
BOOTSTRAP_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}


class Harness:
    """Приложение с корнем композиции и библиотекой со стартовым набором."""

    def __init__(self, tmp_path: Path) -> None:
        self.data_dir = tmp_path / "data"
        scrubber = SecretScrubber()
        settings = SettingsStore(self.data_dir / "settings.json")
        self.state = AppState(
            version="0.1.0.dev0",
            config=AppConfig.create(data_dir=self.data_dir),
            settings=settings,
            auth=AuthService(BOOTSTRAP, scrubber=scrubber),
            scrubber=scrubber,
            policy=SecurityPolicy(port=PORT),
            port=PORT,
            started_at=utcnow(),
            webui_dir=self.data_dir / "webui",
        )
        self.library = LibraryService(settings)
        self.library.create_library(tmp_path / "lib", "Тест")
        self.root = self.library.current().root
        self.composition = compose(
            self.state,
            sbx_api=FakeSbx(RecordStore(FIXTURES)),
            network_ports=False,
        )
        self._client = TestClient(
            create_app(self.state, extra_routers=self.composition.routers),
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


@pytest.fixture()
def harness(tmp_path: Path) -> Iterator[Harness]:
    env = Harness(tmp_path)
    with env:
        yield env


def add_profile(data_dir: Path, profile_id: str, image: str) -> ProfileStore:
    store = ProfileStore(data_dir)
    (data_dir / "profiles").mkdir(parents=True, exist_ok=True)
    store.create(Profile(id=profile_id, title="Профиль", image=image))
    return store


def add_tar(root: Path, name: str, image: str, version: str) -> None:
    folder = root / ".studio" / "dist"
    folder.mkdir(parents=True, exist_ok=True)
    tar_path = folder / name
    tar_path.write_bytes(b"tar-payload")
    write_checksum(checksum_path_for(tar_path), "a" * 64, tar_path.name)
    passport = TarPassport(
        schema=1,
        image=image,
        version=version,
        title="Demo",
        agent_kind="shell",
        agent_release=None,
        server_port=None,
        network_allow=[],
        env=[],
        provider=None,
        certificates=[],
        sbx_version=None,
        library_schema=1,
        created_at=utcnow(),
        size=0,
        sha256="a" * 64,
        template=f"docker.io/library/{image}:{version}",
        tar=tar_path.name,
    )
    write_passport(passport_path_for(tar_path), passport)


def test_image_state_routes(harness: Harness) -> None:
    states = harness.http.get(f"{PREFIX}/images/states")
    assert states.status_code == 200
    items = states.json()
    assert [item["id"] for item in items] == ["opencode"]
    first = items[0]
    assert set(first) == {
        "id",
        "version",
        "built",
        "outdated",
        "changedInputs",
        "lastBuiltAt",
        "report",
        "references",
    }
    assert first["version"] == "0.1.0"
    assert first["built"] is False and first["outdated"] is False
    assert first["changedInputs"] == []
    assert first["lastBuiltAt"] is None and first["report"] is None
    assert first["references"] == {"profiles": [], "sandboxes": [], "tars": [], "templates": []}

    single = harness.http.get(f"{PREFIX}/images/opencode/state")
    assert single.status_code == 200
    assert single.json() == first

    missing = harness.http.get(f"{PREFIX}/images/ghost/state")
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "render.image_not_found"


def test_duplicate_route_and_errors(harness: Harness) -> None:
    response = harness.http.post(
        f"{PREFIX}/images/opencode/duplicate",
        json={"id": "copy", "title": "Копия"},
        headers=STATE_HEADER_ONLY,
    )
    assert response.status_code == 201
    body = response.json()
    assert body["document"]["title"] == "Копия"
    assert body["document"]["version"] == "0.1.0"
    assert (harness.root / "images" / "copy.yaml").is_file()
    assert not (harness.root / ".studio" / "images" / "copy").exists()

    again = harness.http.post(
        f"{PREFIX}/images/opencode/duplicate",
        json={"id": "copy"},
        headers=STATE_HEADER_ONLY,
    )
    assert again.status_code == 409
    assert again.json()["error"]["code"] == "image.already_exists"

    invalid = harness.http.post(
        f"{PREFIX}/images/opencode/duplicate",
        json={"id": "bad_name"},
        headers=STATE_HEADER_ONLY,
    )
    assert invalid.status_code == 400
    assert invalid.json()["error"]["code"] == "image.name_invalid"

    missing = harness.http.post(
        f"{PREFIX}/images/ghost/duplicate",
        json={"id": "fresh"},
        headers=STATE_HEADER_ONLY,
    )
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "render.image_not_found"


def test_rename_moves_directory_tar_and_profile(harness: Harness) -> None:
    kit = harness.root / ".studio" / "images" / "opencode" / "kit"
    kit.mkdir(parents=True)
    (kit / "kit.yaml").write_text("# kit\n", encoding="utf-8")
    store = add_profile(harness.data_dir, "p1", "opencode")
    add_tar(harness.root, "opencode-0.1.0.tar", "opencode", "0.1.0")

    response = harness.http.post(
        f"{PREFIX}/images/opencode/rename",
        json={"id": "renamed"},
        headers=STATE_HEADER_ONLY,
    )

    assert response.status_code == 200
    assert response.json()["document"]["version"] == "0.1.0"
    assert not (harness.root / "images" / "opencode.yaml").exists()
    assert (harness.root / "images" / "renamed.yaml").is_file()
    assert (harness.root / ".studio" / "images" / "renamed" / "kit" / "kit.yaml").is_file()
    assert not (harness.root / ".studio" / "images" / "opencode").exists()
    assert not (harness.root / ".studio" / "dist" / "opencode-0.1.0.tar").exists()
    new_tar = harness.root / ".studio" / "dist" / "renamed-0.1.0.tar"
    assert new_tar.is_file()
    checksum = checksum_path_for(new_tar).read_text(encoding="utf-8")
    assert checksum == f"{'a' * 64}  renamed-0.1.0.tar\n"
    assert not checksum_path_for(harness.root / ".studio" / "dist" / "opencode-0.1.0.tar").exists()
    passport_text = passport_path_for(new_tar).read_text(encoding="utf-8")
    assert '"image": "renamed"' in passport_text or '"image":"renamed"' in passport_text
    assert "renamed-0.1.0.tar" in passport_text
    assert not passport_path_for(harness.root / ".studio" / "dist" / "opencode-0.1.0.tar").exists()
    profile = store.get("p1")
    assert profile is not None and profile.image == "renamed"

    state = harness.http.get(f"{PREFIX}/images/renamed/state").json()
    assert state["references"]["profiles"] == ["p1"]
    assert state["references"]["tars"] == ["renamed-0.1.0.tar"]
    old_state = harness.http.get(f"{PREFIX}/images/opencode/state")
    assert old_state.status_code == 404


def test_delete_route_blocked_by_profile_then_removes_directory(harness: Harness) -> None:
    kit = harness.root / ".studio" / "images" / "opencode" / "kit"
    kit.mkdir(parents=True)
    (kit / "kit.yaml").write_text("# kit\n", encoding="utf-8")
    store = add_profile(harness.data_dir, "p1", "opencode")

    blocked = harness.http.delete(f"{PREFIX}/images/opencode", headers=STATE_HEADER_ONLY)
    assert blocked.status_code == 409
    error = blocked.json()["error"]
    assert error["code"] == "image.in_use"
    assert error["params"] == {"name": "opencode", "profiles": 1, "sandboxes": 0}
    assert error["hints"] == ["image.hint.in_use"]
    assert [(item["code"], item["params"]) for item in error["details"]] == [
        ("image.in_use.profile", {"name": "p1"})
    ]
    assert (harness.root / "images" / "opencode.yaml").is_file()

    store.delete("p1")
    removed = harness.http.delete(f"{PREFIX}/images/opencode", headers=STATE_HEADER_ONLY)
    assert removed.status_code == 204
    assert not (harness.root / "images" / "opencode.yaml").exists()
    assert not (harness.root / ".studio" / "images" / "opencode").exists()
    missing = harness.http.delete(f"{PREFIX}/images/opencode", headers=STATE_HEADER_ONLY)
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "render.image_not_found"


def test_delete_route_with_references_confirmed(harness: Harness) -> None:
    kit = harness.root / ".studio" / "images" / "opencode" / "kit"
    kit.mkdir(parents=True)
    (kit / "kit.yaml").write_text("# kit\n", encoding="utf-8")
    store = add_profile(harness.data_dir, "p1", "opencode")

    confirmed = harness.http.delete(
        f"{PREFIX}/images/opencode",
        params={"confirmReferences": "true"},
        headers=STATE_HEADER_ONLY,
    )

    assert confirmed.status_code == 204
    assert not (harness.root / "images" / "opencode.yaml").exists()
    assert not (harness.root / ".studio" / "images" / "opencode").exists()
    assert store.get("p1") is not None


def test_rename_missing_and_invalid_request(harness: Harness) -> None:
    missing = harness.http.post(
        f"{PREFIX}/images/ghost/rename",
        json={"id": "fresh"},
        headers=STATE_HEADER_ONLY,
    )
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "render.image_not_found"

    invalid = harness.http.post(
        f"{PREFIX}/images/opencode/rename",
        json={},
        headers=STATE_HEADER_ONLY,
    )
    assert invalid.status_code == 400
    assert invalid.json()["error"]["code"] == "request.invalid"
