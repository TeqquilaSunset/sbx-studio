"""Контракт маршрута оповещений обзора (FR-DASH-04, T-3.6.13, SC-01).

Приложение собрано с настоящим корнем композиции: библиотека со стартовым
набором, профиль в хранилище, подделка ``sbx`` на записях репозитория.
"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from sbx_studio.alerts.service import AlertsView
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
from sbx_studio.library.service import LibraryService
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


def test_get_alerts_returns_valid_view(harness: Harness) -> None:
    store = ProfileStore(harness.data_dir)
    (harness.data_dir / "profiles").mkdir(parents=True, exist_ok=True)
    store.create(Profile(id="demo-profile", title="Профиль", image="opencode"))

    response = harness.http.get(f"{PREFIX}/alerts")

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"items", "unchecked", "checkedAt"}
    view = AlertsView.model_validate(body)
    assert view.checked_at is not None
    assert isinstance(view.items, list)
    assert isinstance(view.unchecked, list)
    # Стартовый образ opencode: нет ни шаблона в записях, ни тара в библиотеке.
    profile_alerts = [item for item in view.items if item.kind == "profile_without_artifact"]
    assert [item.action.params for item in profile_alerts] == [{"image": "opencode"}]
    assert profile_alerts[0].message.params == {
        "profile": "demo-profile",
        "image": "opencode",
        "version": "0.1.0",
    }


def test_alerts_route_is_in_openapi(harness: Harness) -> None:
    schema = harness.http.get(f"{PREFIX}/openapi.json")

    assert schema.status_code == 200
    paths = schema.json()["paths"]
    assert f"{PREFIX}/alerts" in paths
    assert "get" in paths[f"{PREFIX}/alerts"]
