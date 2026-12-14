"""Общая оснастка тестов API: фабрики состояния службы и каркаса с подставными службами."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient

from sbx_studio.api.app import create_app
from sbx_studio.api.security import SecurityPolicy
from sbx_studio.app.auth import AuthService
from sbx_studio.app.config import AppConfig
from sbx_studio.app.state import AppState
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

# Тестовый пропуск запуска и порт; адрес всегда петлевой.
BOOTSTRAP = "b" * 43
PORT = 8123


@pytest.fixture
def make_state(tmp_path_factory: pytest.TempPathFactory) -> Callable[..., AppState]:
    """Фабрика состояния службы: каталог данных во временном каталоге."""

    def factory(**overrides: Any) -> AppState:
        data_dir = overrides.pop("data_dir", None) or tmp_path_factory.mktemp("data")
        port = overrides.pop("port", PORT)
        dev_origin = overrides.pop("dev_origin", None)
        auth: AuthService | None = overrides.pop("auth", None)
        scrubber = overrides.pop("scrubber", None) or SecretScrubber()
        if auth is None:
            auth = AuthService(BOOTSTRAP, scrubber=scrubber)
        config = AppConfig.create(data_dir=data_dir, dev_origin=dev_origin)
        return AppState(
            version="0.1.0.dev0",
            config=config,
            settings=overrides.pop("settings", None) or SettingsStore(data_dir / "settings.json"),
            auth=auth,
            scrubber=scrubber,
            policy=SecurityPolicy(port=port, dev_origin=dev_origin),
            port=port,
            started_at=utcnow(),
            webui_dir=overrides.pop("webui_dir", None) or data_dir / "webui",
        )

    return factory


@pytest.fixture
def make_client() -> Callable[..., TestClient]:
    """Фабрика TestClient с петлевым адресом, чтобы Host совпадал с политикой."""

    def factory(state: AppState, *, extra_routers: Any = ()) -> TestClient:
        app = create_app(state, extra_routers=extra_routers)
        return TestClient(app, base_url=f"http://127.0.0.1:{state.port}")

    return factory
