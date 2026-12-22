"""Дублирование профиля (FR-PRF-12): копия полей, новый id, без песочницы и пароля."""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

import pytest

from sbx_studio.profiles import store as store_module
from sbx_studio.profiles.models import (
    ProfilePort,
    ProfileSandbox,
    ProfileWorkspaces,
)
from sbx_studio.profiles.service import ProfileService
from sbx_studio.profiles.store import ProfileStore
from sbx_studio.shared.problems import CodeError
from sbx_studio.store.settings import SettingsStore

from .fakes import FakeCredentials, make_profile

MARKER = "SECRET-MARKER-duplicate-0123456789"


def make_service(
    tmp_path: Path,
    *,
    credentials: FakeCredentials | None = None,
) -> tuple[ProfileService, ProfileStore, SettingsStore]:
    data_dir = tmp_path / "data"
    settings = SettingsStore(data_dir / "settings.json")
    store = ProfileStore(data_dir)
    service = ProfileService(
        store=store,
        settings=settings,
        credentials=credentials.as_store() if credentials is not None else None,
    )
    return service, store, settings


def test_duplicate_copies_fields_with_new_id_title_and_fresh_timestamps(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    moments = iter(
        [
            datetime(2026, 12, 17, 10, 0, 0, tzinfo=UTC),
            datetime(2026, 12, 17, 10, 5, 0, tzinfo=UTC),
        ]
    )
    monkeypatch.setattr(store_module, "utcnow", lambda: next(moments))
    service, store, _settings = make_service(tmp_path)
    source = make_profile("source", image="opencode", sandbox_name="sbx-old")
    source = source.model_copy(
        update={
            "sandbox": ProfileSandbox(
                name="sbx-old",
                mode="terminal",
                workspaces=ProfileWorkspaces(primary="C:/work/demo"),
                env={"A": "1"},
                ports=[ProfilePort(sandbox=3000, host=3001)],
            ),
        }
    )
    saved = store.create(source)

    view = service.duplicate("source", "copy")

    assert view.profile.id == "copy"
    assert view.profile.title == saved.title
    # Имя песочницы сброшено к значению по умолчанию — имени образа.
    assert view.profile.sandbox.name == "opencode"
    assert view.profile.sandbox.name != "sbx-old"
    assert view.profile.sandbox.mode == "terminal"
    assert view.profile.sandbox.workspaces.primary == "C:/work/demo"
    assert view.profile.sandbox.env == {"A": "1"}
    assert [port.model_dump() for port in view.profile.sandbox.ports] == [
        {"sandbox": 3000, "host": 3001}
    ]
    assert view.profile.image == "opencode"
    assert view.profile.library == "lib-00000001"
    assert view.profile.created_at is not None
    assert view.profile.updated_at is not None
    assert saved.created_at is not None
    assert view.profile.created_at > saved.created_at
    assert store.get("copy") is not None
    assert store.get("source") is not None


def test_duplicate_uses_given_title_or_keeps_previous(tmp_path: Path) -> None:
    service, store, _settings = make_service(tmp_path)
    store.create(make_profile("source"))

    with_title = service.duplicate("source", "with-title", "Новое имя")
    assert with_title.profile.title == "Новое имя"

    kept = service.duplicate("source", "kept-title")
    assert kept.profile.title == "Profile source"

    empty = service.duplicate("source", "empty-title", "")
    assert empty.profile.title == "Profile source"


def test_duplicate_does_not_copy_password_and_generates_new_on_launch(
    tmp_path: Path,
) -> None:
    credentials = FakeCredentials()
    service, store, settings = make_service(tmp_path, credentials=credentials)
    # Пароль источника лежит в файле профиля — так выбрано настройкой приложения
    settings.update(lambda data: setattr(data, "server_password_store", "file"))
    store.create(
        make_profile(
            "source",
            sandbox_name="sbx1",
            password=MARKER,
        )
    )

    service.duplicate("source", "copy")

    copy = store.get("copy")
    assert copy is not None
    assert copy.server.credential_ref is None
    assert copy.server.password is None
    copy_file = tmp_path / "data" / "profiles" / "copy.yaml"
    assert MARKER not in copy_file.read_text(encoding="utf-8")
    with pytest.raises(CodeError) as missing:
        service.show_password("copy")
    assert missing.value.body.code == "profile.password_missing"

    info = service.ensure_password("copy")
    assert info.generated is True
    assert info.source == "file"
    shown = service.show_password("copy")
    assert len(shown.value) == 32
    assert shown.value != MARKER


def test_duplicate_errors(tmp_path: Path) -> None:
    service, store, _settings = make_service(tmp_path)
    store.create(make_profile("source"))

    with pytest.raises(CodeError) as missing:
        service.duplicate("absent", "copy")
    assert missing.value.body.code == "profile.not_found"
    assert missing.value.body.params["id"] == "absent"

    with pytest.raises(CodeError) as empty:
        service.duplicate("source", "")
    assert empty.value.body.code == "profile.id_invalid"
    assert empty.value.body.params["reason"] == "required"

    with pytest.raises(CodeError) as invalid:
        service.duplicate("source", "Bad_ID")
    assert invalid.value.body.code == "profile.id_invalid"
    assert invalid.value.body.params["id"] == "Bad_ID"

    service.duplicate("source", "copy")
    with pytest.raises(CodeError) as occupied:
        service.duplicate("source", "copy")
    assert occupied.value.body.code == "profile.already_exists"
    assert occupied.value.body.params["id"] == "copy"
