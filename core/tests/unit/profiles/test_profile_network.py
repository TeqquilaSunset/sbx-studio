"""Дополнительные разрешения сети профиля `network.extraAllow` (T-3.14.14, FR-PRF-15).

Проверяются: значение по умолчанию и чтение старых файлов без блока, правила
записи хостов (как у списков библиотеки), сохранение и правка через службу
профилей, экспорт и импорт без потери поля.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from pydantic import ValidationError

from sbx_studio.profiles.models import (
    Profile,
    ProfileExport,
    ProfileNetwork,
    ProfileRequest,
)
from sbx_studio.profiles.service import ProfileService
from sbx_studio.profiles.store import ProfileStore
from sbx_studio.store.settings import SettingsStore


def make_service(tmp_path: Path) -> tuple[ProfileService, ProfileStore]:
    data_dir = tmp_path / "data"
    settings = SettingsStore(data_dir / "settings.json")
    store = ProfileStore(data_dir)
    service = ProfileService(store=store, settings=settings)
    return service, store


def test_missing_network_block_reads_as_empty(tmp_path: Path) -> None:
    store = ProfileStore(tmp_path / "data")
    profiles_dir = tmp_path / "data" / "profiles"
    profiles_dir.mkdir(parents=True)
    # Файл прежней версии: блока network ещё не было
    (profiles_dir / "old.yaml").write_text(
        "schema: 1\nid: old\nimage: opencode\nsandbox:\n  name: old\n", encoding="utf-8"
    )

    profile = store.get("old")

    assert profile is not None
    assert profile.network.extra_allow == []
    assert Profile.model_validate({"id": "old", "image": "opencode"}).network == ProfileNetwork()


@pytest.mark.parametrize(
    "host",
    [
        "api.example.com",
        "api.example.com:443",
        "*.example.com",
        "**.example.com:8443",
        "127.0.0.1:8080",
        "::1",
        "10.0.0.0/8",
    ],
)
def test_extra_allow_accepts_valid_hosts(host: str) -> None:
    request = ProfileRequest.model_validate(
        {"id": "demo", "image": "opencode", "network": {"extraAllow": [host]}}
    )
    assert request.network.extra_allow == [host]


@pytest.mark.parametrize(
    "host",
    [
        "",
        " api.example.com",
        "https://api.example.com",
        "api.example.com/path",
        "API.example.com",
        "exa mple.com",
        "api.*.example.com",
        "api.example.com:99999",
    ],
)
def test_extra_allow_rejects_invalid_hosts(host: str) -> None:
    with pytest.raises(ValidationError):
        ProfileRequest.model_validate(
            {"id": "demo", "image": "opencode", "network": {"extraAllow": [host]}}
        )


def test_service_saves_reads_and_updates_extra_allow(tmp_path: Path) -> None:
    service, store = make_service(tmp_path)
    request = ProfileRequest.model_validate(
        {
            "id": "demo",
            "title": "Демо",
            "image": "opencode",
            "network": {"extraAllow": ["api.example.com:443"]},
        }
    )

    created = service.create(request)
    assert created.profile.network.extra_allow == ["api.example.com:443"]
    text = (tmp_path / "data" / "profiles" / "demo.yaml").read_text(encoding="utf-8")
    assert "network:" in text and "extraAllow:" in text and "api.example.com:443" in text

    saved = store.get("demo")
    assert saved is not None and saved.network.extra_allow == ["api.example.com:443"]

    updated = service.update(
        ProfileRequest.model_validate(
            {
                "id": "demo",
                "title": "Демо",
                "image": "opencode",
                "network": {"extraAllow": ["api.example.com:443", "cdn.example.com"]},
            }
        )
    )
    assert updated.profile.network.extra_allow == [
        "api.example.com:443",
        "cdn.example.com",
    ]

    exported = service.export("demo")
    assert exported.profile.network.extra_allow == [
        "api.example.com:443",
        "cdn.example.com",
    ]
    # Экспорт без блока network читается как пустой список; импорт сохраняет поле
    export_data = exported.model_dump(mode="json", by_alias=True)
    export_data["profile"]["id"] = "imported"
    imported = service.import_document(ProfileExport.model_validate(export_data))
    assert imported.view.profile.network.extra_allow == [
        "api.example.com:443",
        "cdn.example.com",
    ]
    old_export = export_data.copy()
    old_export["profile"] = {
        key: value for key, value in export_data["profile"].items() if key != "network"
    }
    old_export["profile"]["id"] = "legacy"
    legacy = service.import_document(ProfileExport.model_validate(old_export))
    assert legacy.view.profile.network.extra_allow == []


def test_invalid_host_in_import_file_is_rejected() -> None:
    with pytest.raises(ValidationError):
        ProfileExport.model_validate(
            {
                "schema": 1,
                "exportedAt": "2026-12-16T10:00:00Z",
                "appVersion": "0.2.0",
                "profile": {
                    "id": "demo",
                    "image": "opencode",
                    "network": {"extraAllow": ["https://bad.example.com"]},
                },
            }
        )
