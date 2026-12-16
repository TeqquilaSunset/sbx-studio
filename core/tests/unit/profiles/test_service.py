"""Служба профилей: живые факты песочниц, пароль сервера и его сокрытие."""

from __future__ import annotations

import logging
import re
from pathlib import Path

import pytest

from sbx_studio.platform.credentials import server_password_key
from sbx_studio.profiles.models import (
    ProfileRequest,
    ProfileSandbox,
    ProfileServer,
)
from sbx_studio.profiles.service import ProfileService
from sbx_studio.profiles.store import ProfileStore
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError
from sbx_studio.store.settings import LibraryRef, Settings, SettingsStore

from .fakes import FakeCredentials, StubSbx, make_profile, port, summary


def make_service(
    tmp_path: Path,
    *,
    client: StubSbx | None = None,
    credentials: FakeCredentials | None = None,
) -> tuple[ProfileService, ProfileStore, SettingsStore]:
    data_dir = tmp_path / "data"
    settings = SettingsStore(data_dir / "settings.json")
    store = ProfileStore(data_dir)
    service = ProfileService(
        store=store,
        settings=settings,
        client=client.as_api() if client is not None else None,
        credentials=credentials.as_store() if credentials is not None else None,
    )
    return service, store, settings


def test_views_live_facts_running_stopped_missing_and_single_list_call(tmp_path: Path) -> None:
    stub = StubSbx(
        sandboxes=[
            summary("sbx1", status="running", agent="opencode"),
            summary("sbx2", status="stopped", agent="shell"),
        ],
        ports={
            "sbx1": [port(host=18080, sandbox=4096)],
            "sbx2": [port(host=18081, sandbox=4096)],
        },
    )
    service, store, _settings = make_service(tmp_path, client=stub)
    store.create(make_profile("one", sandbox_name="sbx1", server_port=4096))
    store.create(make_profile("two", sandbox_name="sbx2", server_port=4096))
    store.create(make_profile("three", sandbox_name="sbx-missing", server_port=4096))

    views = service.views()

    assert [view.profile.id for view in views] == ["one", "three", "two"]
    one, two, three = views[0], views[2], views[1]
    assert one.sandbox is not None
    assert one.sandbox.model_dump() == {
        "name": "sbx1",
        "state": "running",
        "agent": "opencode",
    }
    assert one.address == "http://127.0.0.1:18080"
    assert two.sandbox is not None
    assert two.sandbox.state == "stopped"
    assert two.address is None
    assert three.sandbox is None
    assert three.address is None
    assert stub.list_sandboxes_calls == 1


def test_view_single_and_port_errors(tmp_path: Path) -> None:
    stub = StubSbx(sandboxes=[summary("sbx1")], ports={"sbx1": [port(host=18080)]})
    service, store, _settings = make_service(tmp_path, client=stub)
    store.create(make_profile("one", sandbox_name="sbx1", server_port=4096))

    view = service.view("one")
    assert view.address == "http://127.0.0.1:18080"

    stub.ports_error = SbxError("sbx.command_failed", {"args": [], "exitCode": 1}, "ports failed")
    broken = service.view("one")
    assert broken.sandbox is not None and broken.sandbox.state == "running"
    assert broken.address is None

    with pytest.raises(CodeError) as missing:
        service.view("nope")
    assert missing.value.body.code == "profile.not_found"
    assert missing.value.body.params["id"] == "nope"


def test_views_without_client_and_with_cli_error(tmp_path: Path) -> None:
    service, store, _settings = make_service(tmp_path)
    store.create(make_profile("one", sandbox_name="sbx1"))
    view = service.views()[0]
    assert view.sandbox is None
    assert view.address is None

    stub = StubSbx()
    stub.list_error = SbxError("sbx.command_failed", {"args": [], "exitCode": 1}, "ls failed")
    service2, store2, _settings2 = make_service(tmp_path / "second", client=stub)
    store2.create(make_profile("one", sandbox_name="sbx1"))
    views = service2.views()
    assert len(views) == 1
    assert views[0].sandbox is None
    assert views[0].address is None


def test_address_requires_running_sandbox_and_matching_port(tmp_path: Path) -> None:
    stub = StubSbx(
        sandboxes=[summary("sbx1", status="running")],
        ports={"sbx1": [port(host=18080, sandbox=8080)]},
    )
    service, store, _settings = make_service(tmp_path, client=stub)
    store.create(make_profile("one", sandbox_name="sbx1", server_port=4096))

    view = service.view("one")

    assert view.sandbox is not None
    assert view.address is None


def test_create_uses_current_library_and_update_preserves_created_at(tmp_path: Path) -> None:
    service, store, settings = make_service(tmp_path)
    library = LibraryRef(id="lib-12345678", name="Test", path="C:/lib")

    def attach_library(data: Settings) -> None:
        data.libraries = [library]
        data.current_library = library.id

    settings.update(attach_library)
    request = ProfileRequest(
        id="demo",
        image="opencode",
        sandbox=ProfileSandbox(name="sbx1", mode="server"),
    )

    created = service.create(request)

    assert created.profile.library == "lib-12345678"
    assert store.get("demo") is not None
    request_update = ProfileRequest(
        id="demo",
        title="New title",
        image="opencode",
        sandbox=ProfileSandbox(name="sbx1", mode="terminal"),
    )
    updated = service.update(request_update)
    assert updated.profile.title == "New title"
    assert updated.profile.created_at == created.profile.created_at
    assert updated.profile.updated_at is not None
    assert created.profile.updated_at is not None
    assert updated.profile.updated_at >= created.profile.updated_at


def test_create_rejects_empty_and_invalid_id(tmp_path: Path) -> None:
    service, _store, _settings = make_service(tmp_path)

    with pytest.raises(CodeError) as empty:
        service.create(ProfileRequest(image="opencode"))
    assert empty.value.body.code == "profile.id_invalid"
    assert empty.value.body.params["reason"] == "required"

    with pytest.raises(CodeError) as invalid:
        service.create(ProfileRequest(id="Bad_ID", image="opencode"))
    assert invalid.value.body.code == "profile.id_invalid"
    assert invalid.value.body.params["id"] == "Bad_ID"


def test_password_keyring_generate_show_and_second_ensure(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    service, store, _settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("demo", sandbox_name="sbx1", credential_ref="keyring"))

    info = service.ensure_password("demo")

    assert info.source == "keyring"
    assert info.generated is True
    assert info.warning is None
    value = service.show_password("demo")
    assert value.source == "keyring"
    assert len(value.value) == 32
    assert re.fullmatch(r"[A-Za-z0-9]{32}", value.value)
    key = server_password_key("sbx1")
    assert credentials.data[key] == value.value
    assert value.value not in (tmp_path / "data" / "profiles" / "demo.yaml").read_text(
        encoding="utf-8"
    )

    second = service.ensure_password("demo")
    assert second.source == "keyring"
    assert second.generated is False
    assert service.show_password("demo").value == value.value


def test_password_memory_source(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    service, store, _settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("demo", sandbox_name="sbx1", credential_ref="memory"))

    info = service.ensure_password("demo")

    assert info.source == "memory"
    assert info.generated is True
    assert info.warning is None
    assert credentials.data == {}
    assert service.show_password("demo").source == "memory"
    assert len(service.show_password("demo").value) == 32
    assert service.ensure_password("demo").generated is False


def test_password_file_source_writes_profile_file(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    service, store, _settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("demo", sandbox_name="sbx1", credential_ref="file"))

    info = service.ensure_password("demo")

    assert info.source == "file"
    assert info.generated is True
    assert credentials.data == {}
    value = service.show_password("demo")
    assert value.source == "file"
    text = (tmp_path / "data" / "profiles" / "demo.yaml").read_text(encoding="utf-8")
    assert value.value in text
    loaded = store.get("demo")
    assert loaded is not None
    assert loaded.server.password == value.value
    assert service.ensure_password("demo").generated is False


@pytest.mark.parametrize("credentials_state", ["missing", "unavailable"])
def test_keyring_unavailable_keeps_password_in_memory_with_warning(
    tmp_path: Path, credentials_state: str
) -> None:
    credentials = FakeCredentials(available=False) if credentials_state == "unavailable" else None
    service, store, _settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("demo", sandbox_name="sbx1", credential_ref="keyring"))

    info = service.ensure_password("demo")

    assert info.source == "memory"
    assert info.generated is True
    assert info.warning is not None
    assert info.warning.code == "profile.keyring_unavailable"
    shown = service.show_password("demo")
    assert shown.source == "memory"
    assert len(shown.value) == 32
    assert service.ensure_password("demo").warning is not None
    yaml_text = (tmp_path / "data" / "profiles" / "demo.yaml").read_text(encoding="utf-8")
    assert shown.value not in yaml_text
    if credentials is not None:
        assert credentials.data == {}


def test_show_password_missing(tmp_path: Path) -> None:
    service, store, _settings = make_service(tmp_path)
    store.create(make_profile("demo", sandbox_name="sbx1"))

    with pytest.raises(CodeError) as missing:
        service.show_password("demo")
    assert missing.value.body.code == "profile.password_missing"
    assert missing.value.body.params == {"id": "demo"}


def test_replace_password_removes_old_from_other_places(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    service, store, _settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("demo", sandbox_name="sbx1", credential_ref="keyring"))
    service.ensure_password("demo")
    old = service.show_password("demo").value
    marker = "new-MARKER-password-0123456789"

    info = service.replace_password("demo", marker)

    assert info.source == "keyring"
    assert info.generated is False
    assert info.warning is None
    assert credentials.data[server_password_key("sbx1")] == marker
    assert old != marker
    assert service.show_password("demo").value == marker

    # Файл: старое значение из файла и stale-копия в keyring стираются.
    store.create(make_profile("filedemo", sandbox_name="sbx2", credential_ref="file"))
    service.ensure_password("filedemo")
    old_file = service.show_password("filedemo").value
    credentials.data[server_password_key("sbx2")] = "stale-keyring-MARKER"
    file_marker = "file-MARKER-password-0123456789"

    file_info = service.replace_password("filedemo", file_marker)

    assert file_info.source == "file"
    assert file_info.generated is False
    text = (tmp_path / "data" / "profiles" / "filedemo.yaml").read_text(encoding="utf-8")
    assert file_marker in text
    assert old_file not in text
    assert server_password_key("sbx2") not in credentials.data
    assert service.show_password("filedemo").value == file_marker


def test_replace_password_clears_memory_fallback_when_keyring_returns(tmp_path: Path) -> None:
    credentials = FakeCredentials(available=False)
    service, store, _settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("demo", sandbox_name="sbx1", credential_ref="keyring"))
    service.ensure_password("demo")
    assert service.show_password("demo").source == "memory"

    credentials.available_flag = True
    marker = "fresh-MARKER-password-0123456789"
    info = service.replace_password("demo", marker)

    assert info.source == "keyring"
    assert info.generated is False
    assert credentials.data[server_password_key("sbx1")] == marker
    credentials.available_flag = False
    with pytest.raises(CodeError) as missing:
        service.show_password("demo")
    assert missing.value.body.code == "profile.password_missing"
    credentials.available_flag = True
    assert service.show_password("demo").value == marker


def test_replace_password_generates_when_value_is_none(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    service, store, _settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("demo", sandbox_name="sbx1"))

    info = service.replace_password("demo", None)

    assert info.generated is True
    assert len(service.show_password("demo").value) == 32


def test_delete_removes_saved_password(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    service, store, _settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("demo", sandbox_name="sbx1"))
    service.ensure_password("demo")
    assert credentials.data

    assert service.delete("demo") is True

    assert credentials.data == {}
    assert store.get("demo") is None
    with pytest.raises(CodeError) as missing:
        service.delete("demo")
    assert missing.value.body.code == "profile.not_found"


def test_password_marker_not_leaked_keyring_mode(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    credentials = FakeCredentials()
    service, _store, _settings = make_service(tmp_path, credentials=credentials)
    marker = "SECRET-MARKER-a1b2c3d4e5f6a7b8"
    spy_profile = ProfileRequest(
        id="demo",
        image="opencode",
        sandbox=ProfileSandbox(name="sbx1"),
        server=ProfileServer(credential_ref="keyring", password=marker),
    )

    with caplog.at_level(logging.DEBUG):
        service.create(spy_profile)
        info = service.ensure_password("demo")
        generated = service.show_password("demo").value
        service.replace_password("demo", marker)
        assert service.show_password("demo").value == marker

    assert info.source == "keyring"
    assert credentials.data[server_password_key("sbx1")] == marker
    logs = "\n".join(record.getMessage() for record in caplog.records)
    assert marker not in logs
    assert generated not in logs
    data_dir = tmp_path / "data"
    for path in data_dir.rglob("*"):
        if path.is_file():
            content = path.read_text(encoding="utf-8", errors="replace")
            assert marker not in content, path
            assert generated not in content, path
    history = data_dir / "history" / "operations.jsonl"
    if history.exists():
        assert marker not in history.read_text(encoding="utf-8")


def test_password_marker_not_leaked_file_mode_only_in_profile(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    credentials = FakeCredentials()
    service, store, _settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("demo", sandbox_name="sbx1", credential_ref="file"))
    marker = "SECRET-MARKER-f0e1d2c3b4a59687"

    with caplog.at_level(logging.DEBUG):
        service.ensure_password("demo")
        generated = service.show_password("demo").value
        service.replace_password("demo", marker)

    data_dir = tmp_path / "data"
    files = [path for path in data_dir.rglob("*") if path.is_file()]
    containing = [
        path for path in files if marker in path.read_text(encoding="utf-8", errors="replace")
    ]
    assert containing == [data_dir / "profiles" / "demo.yaml"]
    for path in files:
        content = path.read_text(encoding="utf-8", errors="replace")
        assert generated not in content, path
    logs = "\n".join(record.getMessage() for record in caplog.records)
    assert marker not in logs
    assert generated not in logs
    assert credentials.data == {}
