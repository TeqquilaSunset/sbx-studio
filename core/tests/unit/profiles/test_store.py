"""Хранилище профилей: файл с шапкой, порядок полей, байты, ошибки и пароль."""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

import pytest
from pydantic import ValidationError

from sbx_studio.profiles import store as store_module
from sbx_studio.profiles.models import (
    Profile,
    ProfileRequest,
    ProfileServer,
    UnreadableProfileFile,
)
from sbx_studio.profiles.store import ProfileStore
from sbx_studio.shared.problems import CodeError

from .fakes import make_profile

FIXED = datetime(2026, 12, 16, 10, 0, 0, 500000, tzinfo=UTC)


def test_create_writes_header_and_fields_in_table_order(tmp_path: Path) -> None:
    store = ProfileStore(tmp_path)
    profile = Profile.model_validate(
        {
            "id": "demo",
            "image": "opencode",
            "imageVersion": "1.0.0",
            "library": "lib-00000001",
            "sandbox": {
                "name": "sbx-demo",
                "mode": "terminal",
                "workspaces": {
                    "primary": "C:/work",
                    "additional": [{"path": "C:/extra", "target": "/extra", "readOnly": True}],
                },
                "resources": {"cpus": 2, "memory": "4096m"},
                "env": {"A": "1"},
                "ports": [{"sandbox": 4096, "host": 8080}],
                "skills": "readonly",
                "clone": True,
                "ephemeral": True,
            },
            "provider": "local",
            "launch": {
                "buildIfMissing": False,
                "openClient": "desktop_app",
                "desktopApp": {"exe": "code.exe", "args": ["--new"], "env": {"B": "2"}},
                "workspaceLink": False,
            },
            "server": {"port": 4096},
            "autostart": True,
        }
    )

    saved = store.create(profile)

    path = tmp_path / "profiles" / "demo.yaml"
    text = path.read_text(encoding="utf-8")
    assert text.startswith("# Профиль запуска")
    assert "файл этой машины" in text
    keys = (
        "schema:",
        "id:",
        "title:",
        "library:",
        "image:",
        "sandbox:",
        "provider:",
        "launch:",
        "server:",
        "autostart:",
        "createdAt:",
        "updatedAt:",
    )
    positions = [text.index(key) for key in keys]
    assert positions == sorted(positions)
    for key in (
        "imageVersion:",
        "readOnly: true",
        "buildIfMissing: false",
        "openClient: desktop_app",
        "workspaceLink: false",
    ):
        assert key in text
    assert saved.created_at is not None and saved.updated_at == saved.created_at
    loaded = store.get("demo")
    assert loaded is not None
    assert loaded.title == "demo"  # название по умолчанию равно id
    assert loaded.sandbox.name == "sbx-demo"
    assert loaded.created_at == saved.created_at
    assert loaded.updated_at == saved.updated_at
    assert loaded.launch.desktop_app is not None
    assert loaded.launch.desktop_app.exe == "code.exe"
    assert [item.id for item in store.list()] == ["demo"]


def test_rewrite_same_profile_gives_same_bytes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(store_module, "utcnow", lambda: FIXED)
    store = ProfileStore(tmp_path)
    created = store.create(make_profile("demo"))
    first = store.path_for("demo").read_bytes()

    store.update(created)

    assert store.path_for("demo").read_bytes() == first


def test_updated_at_changes_on_write_and_created_at_stays(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    moments = iter(
        [
            FIXED,
            datetime(2026, 12, 16, 11, 0, 0, 0, tzinfo=UTC),
        ]
    )
    monkeypatch.setattr(store_module, "utcnow", lambda: next(moments))
    store = ProfileStore(tmp_path)
    created = store.create(make_profile("demo"))

    updated = store.update(created.model_copy(update={"title": "New title"}))

    assert updated.created_at == created.created_at
    assert updated.updated_at == datetime(2026, 12, 16, 11, 0, 0, 0, tzinfo=UTC)
    assert updated.updated_at != updated.created_at
    loaded = store.get("demo")
    assert loaded is not None
    assert loaded.title == "New title"
    assert loaded.created_at == created.created_at


def test_defaults_title_and_sandbox_name(tmp_path: Path) -> None:
    store = ProfileStore(tmp_path)
    saved = store.create(Profile(id="demo", image="opencode"))
    assert saved.title == "demo"
    assert saved.sandbox.name == "opencode"
    assert saved.sandbox.mode == "server"
    assert saved.launch.open_client == "browser"
    assert saved.launch.build_if_missing is True
    assert saved.launch.workspace_link is True
    assert saved.server.credential_ref is None
    assert saved.autostart is False
    assert saved.schema == 1


def test_id_invalid_not_found_already_exists(tmp_path: Path) -> None:
    store = ProfileStore(tmp_path)

    with pytest.raises(CodeError) as bad:
        store.get("Bad_ID")
    assert bad.value.body.code == "profile.id_invalid"
    assert bad.value.body.params["id"] == "Bad_ID"

    with pytest.raises(CodeError) as create_bad:
        store.create(Profile.model_construct(id="Bad_ID"))
    assert create_bad.value.body.code == "profile.id_invalid"
    assert create_bad.value.body.params["id"] == "Bad_ID"

    assert store.get("missing") is None
    assert store.delete("missing") is False

    profile = make_profile("demo")
    store.create(profile)
    with pytest.raises(CodeError) as duplicate:
        store.create(profile)
    assert duplicate.value.body.code == "profile.already_exists"
    assert duplicate.value.body.params["id"] == "demo"

    with pytest.raises(CodeError) as missing:
        store.update(make_profile("missing"))
    assert missing.value.body.code == "profile.not_found"
    assert missing.value.body.params["id"] == "missing"


def test_broken_files_are_listed_as_unreadable(tmp_path: Path) -> None:
    store = ProfileStore(tmp_path)
    store.create(make_profile("demo"))
    profiles = tmp_path / "profiles"
    (profiles / "broken.yaml").write_text("schema: 1\n  bad: [\n", encoding="utf-8")
    (profiles / "wrong.yaml").write_text("schema: 1\nsandbox:\n  mode: unknown\n", encoding="utf-8")
    (profiles / "mismatch.yaml").write_text(
        "schema: 1\nid: other\nimage: opencode\n", encoding="utf-8"
    )

    for name in ("broken", "wrong", "mismatch"):
        with pytest.raises(CodeError) as caught:
            store.get(name)
        assert caught.value.body.code == "profile.file_invalid"
        assert caught.value.body.params["id"] == name
        assert caught.value.body.params["reason"]

    scanned = store.scan()
    assert [item.id for item in scanned.profiles] == ["demo"]
    assert scanned.unreadable == [
        UnreadableProfileFile(file="broken.yaml", code="profile.file_invalid"),
        UnreadableProfileFile(file="mismatch.yaml", code="profile.file_invalid"),
        UnreadableProfileFile(file="wrong.yaml", code="profile.file_invalid"),
    ]
    assert [item.id for item in store.list()] == ["demo"]


def test_delete_removes_file(tmp_path: Path) -> None:
    store = ProfileStore(tmp_path)
    store.create(make_profile("demo"))
    path = store.path_for("demo")
    assert path.is_file()

    assert store.delete("demo") is True
    assert store.get("demo") is None
    assert not path.exists()


def test_open_client_terminal_reads_and_writes_camel_case(tmp_path: Path) -> None:
    request = ProfileRequest.model_validate(
        {"id": "demo", "image": "opencode", "launch": {"openClient": "terminal"}}
    )
    assert request.launch.open_client == "terminal"
    dumped = request.model_dump(by_alias=True)
    assert dumped["launch"]["openClient"] == "terminal"
    assert "open_client" not in dumped["launch"]

    store = ProfileStore(tmp_path)
    store.create(
        Profile.model_validate(
            {"id": "demo", "image": "opencode", "launch": {"openClient": "terminal"}}
        )
    )
    text = (tmp_path / "profiles" / "demo.yaml").read_text(encoding="utf-8")
    assert "openClient: terminal" in text
    loaded = store.get("demo")
    assert loaded is not None
    assert loaded.launch.open_client == "terminal"


def test_open_client_unknown_value_is_rejected() -> None:
    with pytest.raises(ValidationError):
        ProfileRequest.model_validate(
            {"id": "demo", "image": "opencode", "launch": {"openClient": "telnet"}}
        )


def test_password_and_legacy_field_follow_the_model(tmp_path: Path) -> None:
    """Хранилище пишет пароль и устаревшее `credentialRef` ровно как в модели:
    когда файл — место хранения пароля, решает служба по настройке приложения."""
    store = ProfileStore(tmp_path)
    marker = "MARKER-only-file-mode-0123456789"

    store.create(Profile(id="plain-demo", image="opencode", server=ProfileServer(port=4096)))
    plain_text = (tmp_path / "profiles" / "plain-demo.yaml").read_text(encoding="utf-8")
    assert marker not in plain_text
    assert "credentialRef" not in plain_text
    assert "password" not in plain_text

    # Пароль в файле — место хранения по настройке приложения; поля о месте нет
    store.create(
        Profile(
            id="stored-demo",
            image="opencode",
            server=ProfileServer(port=4096, password=marker),
        )
    )
    stored_text = (tmp_path / "profiles" / "stored-demo.yaml").read_text(encoding="utf-8")
    assert marker in stored_text
    assert "credentialRef" not in stored_text
    loaded_stored = store.get("stored-demo")
    assert loaded_stored is not None
    assert loaded_stored.server.password == marker

    # Файл прежней версии читается и переписывается как есть — до переноса пароля
    store.create(
        Profile(
            id="legacy-demo",
            image="opencode",
            server=ProfileServer(credential_ref="file", password=marker),
        )
    )
    legacy_text = (tmp_path / "profiles" / "legacy-demo.yaml").read_text(encoding="utf-8")
    assert "credentialRef: file" in legacy_text
    assert marker in legacy_text
    loaded_legacy = store.get("legacy-demo")
    assert loaded_legacy is not None
    assert loaded_legacy.server.credential_ref == "file"
    assert loaded_legacy.server.password == marker
