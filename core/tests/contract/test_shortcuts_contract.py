"""Контракт маршрутов ярлыков профиля через приложение (T-3.4.1, FR-PRF-09).

Приложение собирается как настоящее: каркас API с проверкой сеанса и заголовка
`X-Sbx-Studio`, служба профилей на заглушках и служба ярлыков с каталогами
рабочего стола и «Программ» во временном каталоге. Настоящий рабочий стол
не трогается.
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi import APIRouter
from fastapi.testclient import TestClient
from unit.profiles.fakes import FakeCredentials, StubSbx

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
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shell import shortcuts as shell_shortcuts
from sbx_studio.shell.shortcuts import ShortcutService, profiles_title_lookup
from sbx_studio.store.settings import SettingsStore

BOOTSTRAP = "b" * 43
PORT = 8123
PREFIX = "/api/v1"
STATE_HEADER_ONLY = {STATE_HEADER: STATE_HEADER_VALUE}
BOOTSTRAP_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}


class Harness:
    """Каркас API, служба профилей на заглушках и служба ярлыков."""

    def __init__(
        self,
        tmp_path: Path,
        *,
        desktop_executable: str | None = "C:/Program Files/sbx-studio/sbx-studio.exe",
        desktop_args: list[str] | None = None,
        shortcuts: ShortcutService | None = None,
    ) -> None:
        self.data_dir = tmp_path / "data"
        self.store = ProfileStore(self.data_dir)
        self.settings = SettingsStore(self.data_dir / "settings.json")
        service = ProfileService(
            store=self.store,
            settings=self.settings,
            client=StubSbx().as_api(),
            credentials=FakeCredentials().as_store(),
        )
        shortcut_service = shortcuts or ShortcutService(
            desktop_executable=desktop_executable,
            desktop_args=desktop_args or [],
            profile_title=profiles_title_lookup(service),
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


class FakeShortcuts:
    """Подмена платформенного локатора и создания ярлыка во временных каталогах."""

    def __init__(self, root: Path) -> None:
        self.desktop = root / "Desktop"
        self.programs = root / "Programs"
        self.desktop.mkdir(parents=True, exist_ok=True)
        self.programs.mkdir(parents=True, exist_ok=True)
        self.calls: list[dict[str, Any]] = []

    def locations(self) -> dict[str, Path]:
        return {"desktop": self.desktop, "programs": self.programs}

    def create(
        self,
        *,
        target: str,
        arguments: list[str],
        shortcut_path: Path,
        description: str,
        working_dir: str | None = None,
    ) -> None:
        self.calls.append(
            {
                "target": target,
                "arguments": arguments,
                "shortcut_path": shortcut_path,
                "description": description,
                "working_dir": working_dir,
            }
        )
        Path(shortcut_path).write_bytes(b"lnk")


@pytest.fixture
def fake_shortcuts(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> FakeShortcuts:
    fake = FakeShortcuts(tmp_path)
    monkeypatch.setattr(shell_shortcuts, "shortcut_locations", fake.locations)
    monkeypatch.setattr(shell_shortcuts, "create_shortcut", fake.create)
    return fake


def profile_body(profile_id: str = "demo", title: str = "Demo profile") -> dict[str, object]:
    return {
        "id": profile_id,
        "title": title,
        "image": "opencode",
        "sandbox": {
            "name": profile_id,
            "mode": "server",
            "workspaces": {"primary": "C:/work/demo"},
        },
        "server": {"port": 4096, "credentialRef": "keyring"},
    }


def create_profile(http: TestClient, profile_id: str = "demo", title: str = "Demo profile") -> None:
    created = http.post(
        f"{PREFIX}/profiles", json=profile_body(profile_id, title), headers=STATE_HEADER_ONLY
    )
    assert created.status_code == 201


def test_create_list_delete_shortcut_contract(
    tmp_path: Path, fake_shortcuts: FakeShortcuts
) -> None:
    with Harness(tmp_path) as h:
        create_profile(h.http)

        created = h.http.post(
            f"{PREFIX}/profiles/demo/shortcut",
            json={"location": "desktop"},
            headers=STATE_HEADER_ONLY,
        )
        assert created.status_code == 201
        desktop_path = fake_shortcuts.desktop / "sbx-studio Demo profile.lnk"
        assert created.json() == {"location": "desktop", "path": str(desktop_path)}
        assert desktop_path.is_file()
        assert fake_shortcuts.calls[0]["arguments"] == ["--launch-profile=demo"]

        start_menu = h.http.post(
            f"{PREFIX}/profiles/demo/shortcut",
            json={"location": "start_menu"},
            headers=STATE_HEADER_ONLY,
        )
        assert start_menu.status_code == 201
        programs_path = fake_shortcuts.programs / "sbx-studio Demo profile.lnk"
        assert start_menu.json() == {"location": "start_menu", "path": str(programs_path)}

        listed = h.http.get(f"{PREFIX}/profiles/demo/shortcuts")
        assert listed.status_code == 200
        assert listed.json() == [
            {"location": "desktop", "path": str(desktop_path)},
            {"location": "start_menu", "path": str(programs_path)},
        ]

        deleted = h.http.delete(
            f"{PREFIX}/profiles/demo/shortcut",
            params={"location": "desktop"},
            headers=STATE_HEADER_ONLY,
        )
        assert deleted.status_code == 204
        assert deleted.content == b""
        assert not desktop_path.exists()
        assert programs_path.is_file()

        again = h.http.delete(
            f"{PREFIX}/profiles/demo/shortcut",
            params={"location": "desktop"},
            headers=STATE_HEADER_ONLY,
        )
        assert again.status_code == 204

        listed = h.http.get(f"{PREFIX}/profiles/demo/shortcuts")
        assert listed.json() == [{"location": "start_menu", "path": str(programs_path)}]


def test_shortcut_routes_errors_400_404_409(
    tmp_path: Path,
    fake_shortcuts: FakeShortcuts,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    del fake_shortcuts  # каталоги ярлыков подменены фикстурой
    with Harness(tmp_path) as h:
        create_profile(h.http)

        invalid_body = h.http.post(
            f"{PREFIX}/profiles/demo/shortcut",
            json={"location": "home"},
            headers=STATE_HEADER_ONLY,
        )
        assert invalid_body.status_code == 400

        missing_profile = h.http.post(
            f"{PREFIX}/profiles/missing/shortcut",
            json={"location": "desktop"},
            headers=STATE_HEADER_ONLY,
        )
        assert missing_profile.status_code == 404
        assert missing_profile.json()["error"]["code"] == "profile.not_found"

        missing_list = h.http.get(f"{PREFIX}/profiles/missing/shortcuts")
        assert missing_list.status_code == 404
        assert missing_list.json()["error"]["code"] == "profile.not_found"

        missing_delete = h.http.delete(
            f"{PREFIX}/profiles/missing/shortcut",
            params={"location": "desktop"},
            headers=STATE_HEADER_ONLY,
        )
        assert missing_delete.status_code == 404
        assert missing_delete.json()["error"]["code"] == "profile.not_found"

        bad_id = h.http.post(
            f"{PREFIX}/profiles/Bad_ID/shortcut",
            json={"location": "desktop"},
            headers=STATE_HEADER_ONLY,
        )
        assert bad_id.status_code == 400
        assert bad_id.json()["error"]["code"] == "profile.id_invalid"

        # Ошибка платформы создания — 409 с телом кодированной ошибки.
        def failing_create(**kwargs: Any) -> None:
            del kwargs
            raise CodeError(ErrorBody(code="shortcut.create_failed", technical="tail"))

        monkeypatch.setattr(shell_shortcuts, "create_shortcut", failing_create)
        failed = h.http.post(
            f"{PREFIX}/profiles/demo/shortcut",
            json={"location": "desktop"},
            headers=STATE_HEADER_ONLY,
        )
        assert failed.status_code == 409
        assert failed.json()["error"]["code"] == "shortcut.create_failed"


def test_shortcut_requires_desktop_app_and_unsupported_platform(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with Harness(tmp_path, desktop_executable=None) as h:
        create_profile(h.http)
        requires = h.http.post(
            f"{PREFIX}/profiles/demo/shortcut",
            json={"location": "desktop"},
            headers=STATE_HEADER_ONLY,
        )
        assert requires.status_code == 409
        error = requires.json()["error"]
        assert error["code"] == "shortcut.requires_desktop_app"
        assert error["hints"] == ["shortcut.hint.desktop_app"]

    # Чужая платформа: платформенный модуль отвечает shortcut.unsupported_platform.
    with Harness(tmp_path / "linux") as h:
        create_profile(h.http)
        monkeypatch.setattr(sys, "platform", "linux")
        response = h.http.post(
            f"{PREFIX}/profiles/demo/shortcut",
            json={"location": "desktop"},
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "shortcut.unsupported_platform"


def test_shortcut_routes_require_session(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        create_profile(h.http)
        logged_out = h.http.post(f"{PREFIX}/auth/logout", headers=STATE_HEADER_ONLY)
        assert logged_out.status_code == 204

        assert h.http.get(f"{PREFIX}/profiles/demo/shortcuts").status_code == 401
        assert (
            h.http.post(
                f"{PREFIX}/profiles/demo/shortcut",
                json={"location": "desktop"},
                headers=STATE_HEADER_ONLY,
            ).status_code
            == 401
        )
        assert (
            h.http.delete(
                f"{PREFIX}/profiles/demo/shortcut",
                params={"location": "desktop"},
                headers=STATE_HEADER_ONLY,
            ).status_code
            == 401
        )
