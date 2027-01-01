"""Служба профилей: живые факты песочниц, пароль сервера и его сокрытие."""

from __future__ import annotations

import logging
import re
import threading
import time
from pathlib import Path

import pytest

from sbx_studio.library.service import LibraryService
from sbx_studio.platform.credentials import server_password_key
from sbx_studio.profiles import service as service_module
from sbx_studio.profiles.models import (
    CredentialRef,
    Profile,
    ProfilePort,
    ProfileRequest,
    ProfileSandbox,
    ProfileServer,
    ProfileView,
)
from sbx_studio.profiles.service import ProfileService
from sbx_studio.profiles.store import ProfileStore
from sbx_studio.sbx.models import PortMapping, SandboxSummary
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.store.settings import LibraryRef, Settings, SettingsStore

from .fakes import FakeCredentials, StubSbx, make_profile, port, summary

MARKER = "LEGACY-MARKER-0123456789abcdef"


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


def use_store(settings: SettingsStore, store: str) -> None:
    """Выбирает место хранения пароля сервера настройкой приложения."""
    settings.update(lambda data: setattr(data, "server_password_store", store))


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

    listed = service.views()
    views = listed.profiles

    assert listed.unreadable_files == []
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
    # Новый экземпляр службы — без кэша портов, чтобы проверить сбой CLI.
    broken_service, _broken_store, _broken_settings = make_service(tmp_path, client=stub)
    broken = broken_service.view("one")
    assert broken.sandbox is not None and broken.sandbox.state == "running"
    assert broken.address is None

    with pytest.raises(CodeError) as missing:
        service.view("nope")
    assert missing.value.body.code == "profile.not_found"
    assert missing.value.body.params["id"] == "nope"


def test_views_without_client_and_with_cli_error(tmp_path: Path) -> None:
    service, store, _settings = make_service(tmp_path)
    store.create(make_profile("one", sandbox_name="sbx1"))
    view = service.views().profiles[0]
    assert view.sandbox is None
    assert view.address is None

    stub = StubSbx()
    stub.list_error = SbxError("sbx.command_failed", {"args": [], "exitCode": 1}, "ls failed")
    service2, store2, _settings2 = make_service(tmp_path / "second", client=stub)
    store2.create(make_profile("one", sandbox_name="sbx1"))
    views = service2.views().profiles
    assert len(views) == 1
    assert views[0].sandbox is None
    assert views[0].address is None


def test_views_broken_profile_keeps_readable_one_and_names_file(tmp_path: Path) -> None:
    """Битый YAML не роняет список: остальные профили читаются, файл в перечне."""
    service, store, _settings = make_service(tmp_path)
    store.create(make_profile("one", sandbox_name="sbx1"))
    (tmp_path / "data" / "profiles" / "broken.yaml").write_text(
        "schema: 1\n  bad: [\n", encoding="utf-8"
    )

    listed = service.views()

    assert [view.profile.id for view in listed.profiles] == ["one"]
    assert [item.model_dump() for item in listed.unreadable_files] == [
        {"file": "broken.yaml", "code": "profile.file_invalid"}
    ]
    assert service.count() == 1


def test_views_one_profile_live_facts_error_does_not_drop_others(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stub = StubSbx(sandboxes=[summary("sbx1", status="running")])
    service, store, _settings = make_service(tmp_path, client=stub)
    store.create(make_profile("good", sandbox_name="sbx1"))
    store.create(make_profile("broken", sandbox_name="sbx1"))
    original = service._view_of

    def flaky(profile: Profile, sandboxes: dict[str, SandboxSummary]) -> ProfileView:
        if profile.id == "broken":
            raise RuntimeError("live facts failed")
        return original(profile, sandboxes)

    monkeypatch.setattr(service, "_view_of", flaky)

    views = {view.profile.id: view for view in service.views().profiles}

    assert set(views) == {"good", "broken"}
    assert views["good"].sandbox is not None
    assert views["broken"].sandbox is None
    assert views["broken"].address is None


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


def make_service_with_library(
    tmp_path: Path, client: StubSbx
) -> tuple[ProfileService, ProfileStore, SettingsStore]:
    data_dir = tmp_path / "data"
    settings = SettingsStore(data_dir / "settings.json")
    store = ProfileStore(data_dir)
    library = LibraryService(settings)
    library.create_library(tmp_path / "lib")
    service = ProfileService(
        store=store,
        settings=settings,
        client=client.as_api(),
        library=library,
    )
    return service, store, settings


def test_facts_use_agent_default_port_when_profile_port_is_not_set(tmp_path: Path) -> None:
    stub = StubSbx(
        sandboxes=[summary("sbx1", status="running", agent="opencode")],
        ports={"sbx1": [port(host=18080, sandbox=4096)]},
    )
    service, _store, _settings = make_service_with_library(tmp_path, stub)

    created = service.create(
        ProfileRequest(
            id="demo",
            image="opencode",
            sandbox=ProfileSandbox(name="sbx1"),
        )
    )

    assert created.profile.server.port is None
    assert created.address == "http://127.0.0.1:18080"
    assert service.view("demo").address == "http://127.0.0.1:18080"


def test_facts_without_library_use_agent_name_as_default_port(tmp_path: Path) -> None:
    stub = StubSbx(
        sandboxes=[summary("sbx1", status="running", agent="opencode")],
        ports={"sbx1": [port(host=18080, sandbox=4096)]},
    )
    service, store, _settings = make_service(tmp_path, client=stub)
    store.create(make_profile("demo", image="opencode", sandbox_name="sbx1", server_port=None))

    assert service.view("demo").address == "http://127.0.0.1:18080"

    shell_store = store.create(
        make_profile("shell-demo", image="shell", sandbox_name="sbx1", server_port=None)
    )
    assert shell_store.server.port is None
    assert service.view("shell-demo").address is None


def test_facts_use_explicit_profile_port_without_catalog_fallback(tmp_path: Path) -> None:
    stub = StubSbx(
        sandboxes=[summary("sbx1", status="running", agent="opencode")],
        ports={"sbx1": [port(host=18081, sandbox=4100)]},
    )
    service, _store, _settings = make_service_with_library(tmp_path, stub)

    created = service.create(
        ProfileRequest(
            id="demo",
            image="opencode",
            sandbox=ProfileSandbox(name="sbx1"),
            server=ProfileServer(port=4100),
        )
    )

    assert created.address == "http://127.0.0.1:18081"


def test_shell_agent_keeps_old_address_behavior(tmp_path: Path) -> None:
    stub = StubSbx(
        sandboxes=[summary("sbx1", status="running", agent="shell")],
        ports={"sbx1": [port(host=18080, sandbox=4096)]},
    )
    service, _store, _settings = make_service_with_library(tmp_path, stub)
    (tmp_path / "lib" / "images" / "shell.yaml").write_text(
        'schema: 1\ntitle: "Shell"\nversion: "1.0.0"\nagent:\n  kind: shell\n',
        encoding="utf-8",
    )

    without_port = service.create(
        ProfileRequest(
            id="no-port",
            image="shell",
            sandbox=ProfileSandbox(name="sbx1"),
        )
    )
    with_port = service.create(
        ProfileRequest(
            id="with-port",
            image="shell",
            sandbox=ProfileSandbox(name="sbx1"),
            server=ProfileServer(port=4096),
        )
    )

    assert without_port.address is None
    assert with_port.address == "http://127.0.0.1:18080"


def test_views_shares_ports_snapshot_and_caches_it_briefly(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stub = StubSbx(
        sandboxes=[
            summary("sbx1", status="running"),
            summary("sbx2", status="running"),
        ],
        ports={
            "sbx1": [port(host=18080, sandbox=4096)],
            "sbx2": [port(host=18081, sandbox=4096)],
        },
    )
    service, store, _settings = make_service(tmp_path, client=stub)
    store.create(make_profile("one", sandbox_name="sbx1", server_port=4096))
    store.create(make_profile("two", sandbox_name="sbx1", server_port=4096))
    store.create(make_profile("three", sandbox_name="sbx2", server_port=4096))
    moment = 1000.0
    monkeypatch.setattr(service_module, "monotonic", lambda: moment)

    first = service.views()

    addresses = {view.profile.id: view.address for view in first.profiles}
    assert addresses == {
        "one": "http://127.0.0.1:18080",
        "two": "http://127.0.0.1:18080",
        "three": "http://127.0.0.1:18081",
    }
    assert stub.list_ports_calls == ["sbx1", "sbx2"]

    second = service.views()
    assert [view.address for view in second.profiles] == [view.address for view in first.profiles]
    assert stub.list_ports_calls == ["sbx1", "sbx2"]

    moment = 1002.1
    service.views()
    assert stub.list_ports_calls == ["sbx1", "sbx2", "sbx1", "sbx2"]


def test_concurrent_views_do_not_duplicate_port_call(tmp_path: Path) -> None:
    class SlowSbx(StubSbx):
        def list_ports(self, name: str, *, on_output: object = None) -> list[PortMapping]:
            del on_output
            self.list_ports_calls.append(name)
            time.sleep(0.05)
            return list(self.ports.get(name, []))

    stub = SlowSbx(
        sandboxes=[summary("sbx1", status="running")],
        ports={"sbx1": [port(host=18080, sandbox=4096)]},
    )
    service, store, _settings = make_service(tmp_path, client=stub)
    store.create(make_profile("one", sandbox_name="sbx1", server_port=4096))
    results: list[str | None] = []
    barrier = threading.Barrier(2)

    def read() -> None:
        barrier.wait()
        results.append(service.view("one").address)

    threads = [threading.Thread(target=read) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert results == ["http://127.0.0.1:18080", "http://127.0.0.1:18080"]
    assert stub.list_ports_calls == ["sbx1"]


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
    store.create(make_profile("demo", sandbox_name="sbx1"))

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
    service, store, settings = make_service(tmp_path, credentials=credentials)
    use_store(settings, "memory")
    store.create(make_profile("demo", sandbox_name="sbx1"))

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
    service, store, settings = make_service(tmp_path, credentials=credentials)
    use_store(settings, "file")
    store.create(make_profile("demo", sandbox_name="sbx1"))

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


def test_store_is_one_setting_for_all_profiles(tmp_path: Path) -> None:
    """Место пароля — свойство машины: настройка приложения действует на все профили."""
    credentials = FakeCredentials()
    service, store, settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("one", sandbox_name="sbx1"))
    store.create(make_profile("two", sandbox_name="sbx2"))

    first = service.ensure_password("one")
    value = service.show_password("one").value
    use_store(settings, "memory")
    second = service.ensure_password("two")

    assert (first.source, second.source) == ("keyring", "memory")
    # Уже сохранённый пароль при смене настройки переносится в новое место:
    # тёплый запуск песочницы не получит «пароль не совпал»
    moved = service.ensure_password("one")
    assert moved.source == "memory"
    assert moved.generated is False
    assert credentials.data == {}
    assert service.show_password("one").value == value
    # Профиль в ответах не называет места хранения — оно общее
    dumped = service.view("one").profile.model_dump(mode="json", by_alias=True)
    assert dumped["server"] == {"port": 4096}


@pytest.mark.parametrize("credentials_state", ["missing", "unavailable"])
@pytest.mark.parametrize("legacy", [None, "keyring"], ids=["new-profile", "legacy-profile"])
def test_keyring_unavailable_keeps_password_in_memory_with_warning(
    tmp_path: Path, credentials_state: str, legacy: CredentialRef | None
) -> None:
    """Прежние профили несут устаревшее `credentialRef: keyring`: недоступное
    хранилище не роняет обращение к паролю и там, и в новых профилях."""
    credentials = FakeCredentials(available=False) if credentials_state == "unavailable" else None
    service, store, _settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("demo", sandbox_name="sbx1", credential_ref=legacy))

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
    assert "credentialRef" not in yaml_text


def test_unreadable_previous_place_does_not_block_the_password(tmp_path: Path) -> None:
    """Прежнее место не читается (хранилище ОС отвечает ошибкой): пароль берётся
    из следующего места или создаётся заново — обращение не падает."""

    class ErroringCredentials(FakeCredentials):
        def get(self, key: str) -> str | None:
            raise CodeError(
                ErrorBody(code="credentials.store_failed", params={"op": "get", "reason": "Locked"})
            )

    credentials = ErroringCredentials()
    service, store, settings = make_service(tmp_path, credentials=credentials)
    use_store(settings, "memory")
    store.create(make_profile("demo", sandbox_name="sbx1", credential_ref="keyring", password=None))

    info = service.ensure_password("demo")

    assert (info.source, info.generated) == ("memory", True)
    assert info.warning is None
    assert "credentialRef" not in profile_text(tmp_path)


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
    store.create(make_profile("demo", sandbox_name="sbx1"))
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
    use_store(_settings, "file")
    store.create(make_profile("filedemo", sandbox_name="sbx2"))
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
    # Устаревшее поле и пароль в теле запроса не принимаются: место пароля —
    # настройка приложения, новый профиль всегда начинается без пароля
    spy_profile = ProfileRequest(
        id="demo",
        image="opencode",
        sandbox=ProfileSandbox(name="sbx1"),
        server=ProfileServer(credential_ref="file", password=marker),
    )

    with caplog.at_level(logging.DEBUG):
        service.create(spy_profile)
        created = service.view("demo").profile
        assert created.server.credential_ref is None
        assert created.server.password is None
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
    service, store, settings = make_service(tmp_path, credentials=credentials)
    use_store(settings, "file")
    store.create(make_profile("demo", sandbox_name="sbx1"))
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


def profile_text(tmp_path: Path, profile_id: str = "demo") -> str:
    return (tmp_path / "data" / "profiles" / f"{profile_id}.yaml").read_text(encoding="utf-8")


# --- профили прежних версий: место пароля было записано в профиле -------------


def test_legacy_file_password_moves_to_setting_place(tmp_path: Path) -> None:
    """Прежние версии писали место пароля в профиль; теперь его выбирает настройка."""
    credentials = FakeCredentials()
    service, store, _settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("demo", sandbox_name="sbx1", credential_ref="file", password=MARKER))
    assert "credentialRef: file" in profile_text(tmp_path)

    info = service.ensure_password("demo")

    assert (info.source, info.generated) == ("keyring", False)
    assert credentials.data[server_password_key("sbx1")] == MARKER
    # Пароль тёплой песочницы не меняется, из файла он ушёл вместе с устаревшим полем
    assert service.show_password("demo").value == MARKER
    text = profile_text(tmp_path)
    assert MARKER not in text
    assert "credentialRef" not in text
    loaded = store.get("demo")
    assert loaded is not None
    assert loaded.server.credential_ref is None
    assert loaded.server.password is None


def test_legacy_keyring_password_moves_to_file_store(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    service, store, settings = make_service(tmp_path, credentials=credentials)
    use_store(settings, "file")
    store.create(make_profile("demo", sandbox_name="sbx1", credential_ref="keyring"))
    credentials.data[server_password_key("sbx1")] = MARKER

    info = service.ensure_password("demo")

    assert (info.source, info.generated) == ("file", False)
    assert MARKER in profile_text(tmp_path)
    assert "credentialRef" not in profile_text(tmp_path)
    assert credentials.data == {}
    assert service.show_password("demo").value == MARKER


def test_legacy_place_equal_to_setting_only_drops_the_field(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    service, store, _settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("demo", sandbox_name="sbx1", credential_ref="keyring"))
    credentials.data[server_password_key("sbx1")] = MARKER

    info = service.ensure_password("demo")

    assert (info.source, info.generated) == ("keyring", False)
    assert credentials.data[server_password_key("sbx1")] == MARKER
    assert "credentialRef" not in profile_text(tmp_path)
    # Второе обращение ничего не переписывает
    before = store.path_for("demo").read_bytes()
    service.ensure_password("demo")
    assert store.path_for("demo").read_bytes() == before


def test_setting_place_wins_over_legacy_place(tmp_path: Path) -> None:
    """Пока в месте из настроек есть пароль, он и остаётся — песочница его уже знает."""
    credentials = FakeCredentials()
    service, store, _settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("demo", sandbox_name="sbx1", credential_ref="file", password=MARKER))
    credentials.data[server_password_key("sbx1")] = "keyring-MARKER-0123456789abcdef"

    info = service.ensure_password("demo")

    assert info.generated is False
    assert service.show_password("demo").value == "keyring-MARKER-0123456789abcdef"
    assert credentials.data[server_password_key("sbx1")] == "keyring-MARKER-0123456789abcdef"
    assert MARKER not in profile_text(tmp_path)
    assert "credentialRef" not in profile_text(tmp_path)


def test_edit_before_move_keeps_legacy_password(tmp_path: Path) -> None:
    """Пароль в ответах не показывается: правка профиля до переноса не теряет его."""
    credentials = FakeCredentials()
    service, store, _settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("demo", sandbox_name="sbx1", credential_ref="file", password=MARKER))

    service.update(
        ProfileRequest(
            id="demo",
            image="opencode",
            sandbox=ProfileSandbox(name="sbx1"),
            server=ProfileServer(port=4096),
            title="New",
        )
    )

    assert "credentialRef: file" in profile_text(tmp_path)
    assert MARKER in profile_text(tmp_path)
    edited = service.view("demo").profile
    assert edited.title == "New"
    # В ответах — ни пароля, ни устаревшего поля
    assert edited.model_dump(mode="json", by_alias=True)["server"] == {"port": 4096}
    assert service.ensure_password("demo").generated is False
    assert service.show_password("demo").value == MARKER
    assert MARKER not in profile_text(tmp_path)
    assert "credentialRef" not in profile_text(tmp_path)


def test_failed_move_keeps_legacy_file_for_retry(tmp_path: Path) -> None:
    class FailingCredentials(FakeCredentials):
        def set(self, key: str, value: str) -> None:
            raise CodeError(
                ErrorBody(code="credentials.store_failed", params={"op": "set", "reason": "Locked"})
            )

    credentials = FailingCredentials()
    service, store, _settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("demo", sandbox_name="sbx1", credential_ref="file", password=MARKER))

    with pytest.raises(CodeError) as failed:
        service.ensure_password("demo")
    assert failed.value.body.code == "credentials.store_failed"

    assert "credentialRef: file" in profile_text(tmp_path)
    assert MARKER in profile_text(tmp_path)


def test_update_keeps_file_password_when_file_is_the_store(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    service, store, settings = make_service(tmp_path, credentials=credentials)
    use_store(settings, "file")
    store.create(make_profile("demo", sandbox_name="sbx1"))
    service.ensure_password("demo")
    value = service.show_password("demo").value

    service.update(
        ProfileRequest(
            id="demo",
            image="opencode",
            sandbox=ProfileSandbox(name="sbx1"),
            server=ProfileServer(port=4096),
            title="New",
        )
    )

    assert value in profile_text(tmp_path)
    assert service.show_password("demo").value == value


def test_update_ignores_password_unless_file_is_the_store(tmp_path: Path) -> None:
    """Пароль из тела правки не попадает в файл профиля, пока файл — не место хранения."""
    credentials = FakeCredentials()
    service, store, _settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("demo", sandbox_name="sbx1"))

    service.update(
        ProfileRequest(
            id="demo",
            image="opencode",
            sandbox=ProfileSandbox(name="sbx1"),
            server=ProfileServer(port=4096, password=MARKER),
        )
    )

    assert MARKER not in profile_text(tmp_path)
    assert MARKER not in credentials.data.values()
    with pytest.raises(CodeError) as missing:
        service.show_password("demo")
    assert missing.value.body.code == "profile.password_missing"


def test_file_password_waits_for_keyring(tmp_path: Path) -> None:
    """Постоянный пароль файла не переезжает в память, пока хранилище ОС недоступно:
    память живёт до перезапуска ядра — после него песочница получила бы другой пароль."""
    credentials = FakeCredentials(available=False)
    service, store, _settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("demo", sandbox_name="sbx1", credential_ref="file", password=MARKER))

    info = service.ensure_password("demo")

    assert (info.source, info.generated, info.warning) == ("file", False, None)
    assert service.show_password("demo").value == MARKER
    assert MARKER in profile_text(tmp_path)
    assert "credentialRef: file" in profile_text(tmp_path)

    # Перезапуск ядра: память службы пуста, пароль по-прежнему в файле
    restarted, _restarted_store, _restarted_settings = make_service(
        tmp_path, credentials=credentials
    )
    again = restarted.ensure_password("demo")
    assert (again.source, again.generated) == ("file", False)
    assert restarted.show_password("demo").value == MARKER

    # Хранилище доступно — пароль переносится, файл очищается
    credentials.available_flag = True
    moved = restarted.ensure_password("demo")
    assert (moved.source, moved.generated) == ("keyring", False)
    assert credentials.data[server_password_key("sbx1")] == MARKER
    assert MARKER not in profile_text(tmp_path)
    assert "credentialRef" not in profile_text(tmp_path)


def test_failed_move_keeps_previous_place(tmp_path: Path) -> None:
    """Сбой записи в новое место не стирает пароль из прежнего: повтор переносит его же."""

    class LockedThenOpened(FakeCredentials):
        locked = True

        def set(self, key: str, value: str) -> None:
            if self.locked:
                raise CodeError(
                    ErrorBody(
                        code="credentials.store_failed",
                        params={"op": "set", "reason": "Locked"},
                    )
                )
            super().set(key, value)

    credentials = LockedThenOpened()
    service, store, settings = make_service(tmp_path, credentials=credentials)
    use_store(settings, "memory")
    store.create(make_profile("demo", sandbox_name="sbx1"))
    service.ensure_password("demo")
    value = service.show_password("demo").value

    use_store(settings, "keyring")
    with pytest.raises(CodeError) as failed:
        service.ensure_password("demo")
    assert failed.value.body.code == "credentials.store_failed"

    # Хранилище поддалось: перенесён тот же пароль, а не сгенерирован новый
    credentials.locked = False
    retried = service.ensure_password("demo")
    assert (retried.source, retried.generated) == ("keyring", False)
    assert service.show_password("demo").value == value


def test_failed_file_write_keeps_keyring_password(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    credentials = FakeCredentials()
    service, store, settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("demo", sandbox_name="sbx1"))
    service.ensure_password("demo")
    value = service.show_password("demo").value
    use_store(settings, "file")
    real_update = store.update

    def full_disk(profile: Profile) -> Profile:
        raise OSError("disk full")

    monkeypatch.setattr(store, "update", full_disk)
    with pytest.raises(OSError):
        service.ensure_password("demo")
    # Прежнее место не тронуто
    assert credentials.data[server_password_key("sbx1")] == value

    monkeypatch.setattr(store, "update", real_update)
    moved = service.ensure_password("demo")
    assert (moved.source, moved.generated) == ("file", False)
    assert value in profile_text(tmp_path)
    assert credentials.data == {}


def test_replaced_password_wins_when_keyring_returns(tmp_path: Path) -> None:
    """Пароль, заменённый, пока хранилище ОС было недоступно, не уступает
    устаревшему значению, которое осталось в хранилище."""
    credentials = FakeCredentials()
    service, store, _settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("demo", sandbox_name="sbx1"))
    service.ensure_password("demo")
    old = service.show_password("demo").value
    credentials.available_flag = False
    marker = "fresh-MARKER-password-0123456789"

    info = service.replace_password("demo", marker)

    assert (info.source, info.generated) == ("memory", False)
    credentials.available_flag = True
    shown = service.show_password("demo")
    assert (shown.source, shown.value) == ("keyring", marker)
    assert credentials.data[server_password_key("sbx1")] == marker
    assert old != marker


def test_explicit_memory_store_takes_file_password(tmp_path: Path) -> None:
    """Явно выбранная память — место хранения по воле пользователя: пароль файла
    переезжает в неё, а не ждёт хранилища ОС."""
    service, store, settings = make_service(tmp_path)
    use_store(settings, "memory")
    store.create(make_profile("demo", sandbox_name="sbx1", credential_ref="file", password=MARKER))

    info = service.ensure_password("demo")

    assert (info.source, info.generated) == ("memory", False)
    assert service.show_password("demo").value == MARKER
    assert MARKER not in profile_text(tmp_path)


def test_unremoved_keyring_value_does_not_win(tmp_path: Path) -> None:
    """Хранилище ОС не даёт стереть старое значение: оно не читается и не побеждает замену."""

    class FailingRead(FakeCredentials):
        failing = False

        def get(self, key: str) -> str | None:
            if self.failing:
                raise CodeError(
                    ErrorBody(
                        code="credentials.store_failed",
                        params={"op": "get", "reason": "Locked"},
                    )
                )
            return super().get(key)

    credentials = FailingRead()
    service, store, settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("demo", sandbox_name="sbx1"))
    service.ensure_password("demo")
    old = service.show_password("demo").value
    use_store(settings, "memory")
    # Хранилище отвечает ошибкой на чтение и удаление: стереть старое значение нельзя
    credentials.failing = True
    marker = "replaced-MARKER-password-0123456789"

    assert service.replace_password("demo", marker).source == "memory"
    use_store(settings, "keyring")
    shown = service.show_password("demo")

    assert (shown.source, shown.value) == ("keyring", marker)
    assert old != marker


def test_shared_sandbox_name_keeps_password_for_other_profile(tmp_path: Path) -> None:
    """Ключ пароля общий у профилей с одним именем песочницы: удаление одного
    профиля не стирает пароль другого."""
    credentials = FakeCredentials()
    service, store, _settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("one", sandbox_name="sbx1"))
    store.create(make_profile("two", sandbox_name="sbx1"))
    service.ensure_password("one")
    value = service.show_password("one").value

    assert service.delete("one") is True

    assert service.show_password("two").value == value
    assert credentials.data[server_password_key("sbx1")] == value


def test_shared_password_moves_to_each_profile_file(tmp_path: Path) -> None:
    """При хранении в файле каждый профиль забирает общее значение в свой файл;
    общая запись стирается, когда последний её забрал."""
    credentials = FakeCredentials()
    service, store, settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("one", sandbox_name="sbx1"))
    store.create(make_profile("two", sandbox_name="sbx1"))
    service.ensure_password("one")
    value = service.show_password("one").value
    use_store(settings, "file")

    service.ensure_password("one")
    # Второй профиль ещё не забрал значение — общая запись на месте
    assert credentials.data[server_password_key("sbx1")] == value

    info = service.ensure_password("two")

    assert (info.source, info.generated) == ("file", False)
    assert credentials.data == {}
    for profile_id in ("one", "two"):
        assert value in profile_text(tmp_path, profile_id)


def test_password_from_update_body_replaces_other_copies(tmp_path: Path) -> None:
    """Пароль из тела правки (файл — место хранения) — как замена: копия в
    хранилище ОС стирается и не возвращается при смене настройки."""
    credentials = FakeCredentials()
    service, store, settings = make_service(tmp_path, credentials=credentials)
    store.create(make_profile("demo", sandbox_name="sbx1"))
    service.ensure_password("demo")
    old = service.show_password("demo").value
    use_store(settings, "file")
    marker = "body-MARKER-password-0123456789"

    service.update(
        ProfileRequest(
            id="demo",
            image="opencode",
            sandbox=ProfileSandbox(name="sbx1"),
            server=ProfileServer(port=4096, password=marker),
        )
    )

    assert marker in profile_text(tmp_path)
    assert credentials.data == {}
    use_store(settings, "keyring")
    assert service.show_password("demo").value == marker
    assert old != marker


def test_deleted_password_is_erased_when_keyring_returns(tmp_path: Path) -> None:
    """Профиль удалён, пока хранилище ОС было недоступно: оставшееся значение не
    достаётся новому профилю с тем же именем песочницы."""
    credentials = FakeCredentials(available=False)
    service, store, _settings = make_service(tmp_path, credentials=credentials)
    credentials.available_flag = True
    store.create(make_profile("gone", sandbox_name="sbx1"))
    service.ensure_password("gone")
    old = service.show_password("gone").value
    credentials.available_flag = False

    assert service.delete("gone") is True
    assert credentials.data[server_password_key("sbx1")] == old

    credentials.available_flag = True
    store.create(make_profile("fresh", sandbox_name="sbx1"))
    info = service.ensure_password("fresh")

    assert info.generated is True
    assert credentials.data[server_password_key("sbx1")] != old


def test_move_without_file_changes_does_not_rewrite_profile(tmp_path: Path) -> None:
    """Перенос из памяти в хранилище ОС не трогает файл профиля."""
    credentials = FakeCredentials()
    service, store, settings = make_service(tmp_path, credentials=credentials)
    use_store(settings, "memory")
    store.create(make_profile("demo", sandbox_name="sbx1"))
    service.ensure_password("demo")
    before = store.path_for("demo").read_bytes()
    use_store(settings, "keyring")

    moved = service.ensure_password("demo")

    assert (moved.source, moved.generated) == ("keyring", False)
    assert store.path_for("demo").read_bytes() == before


# --- данные «Доктора»: порты профилей и пароль сервера (T-3.14.19) ------------


def _doctor_service(
    tmp_path: Path, *, credentials: FakeCredentials | None = None
) -> tuple[ProfileService, ProfileStore, SettingsStore, FakeCredentials]:
    data_dir = tmp_path / "data"
    settings = SettingsStore(data_dir / "settings.json")
    library = LibraryService(settings)
    library.create_library(tmp_path / "lib", "Тест")
    root = library.current().root
    (root / "images").mkdir(exist_ok=True)
    (root / "images" / "opencode.yaml").write_text(
        "schema: 1\ntitle: OpenCode\nversion: '1.0.0'\nagent:\n  kind: opencode\n",
        encoding="utf-8",
    )
    (root / "images" / "shell.yaml").write_text(
        "schema: 1\ntitle: Shell\nversion: '1.0.0'\nagent:\n  kind: shell\n",
        encoding="utf-8",
    )
    store = ProfileStore(data_dir)
    fake = credentials if credentials is not None else FakeCredentials()
    service = ProfileService(
        store=store, settings=settings, credentials=fake.as_store(), library=library
    )
    return service, store, settings, fake


def test_port_plans_follow_launch_rules(tmp_path: Path) -> None:
    service, store, _settings, _credentials = _doctor_service(tmp_path)
    store.create(make_profile("default-port", sandbox_name="oc1", server_port=None))
    mapped = make_profile("mapped", sandbox_name="oc2", server_port=None)
    mapped = mapped.model_copy(
        update={
            "sandbox": mapped.sandbox.model_copy(
                update={
                    "ports": [
                        ProfilePort(sandbox=4096, host=14096),
                        ProfilePort(sandbox=80, host=18080),
                    ]
                }
            )
        }
    )
    store.create(mapped)
    explicit = make_profile("explicit", sandbox_name="oc3", server_port=5000)
    explicit = explicit.model_copy(
        update={
            "sandbox": explicit.sandbox.model_copy(
                update={"ports": [ProfilePort(sandbox=5000, host=15000)]}
            )
        }
    )
    store.create(explicit)
    store.create(make_profile("shell", image="shell", sandbox_name="sh", server_port=None))

    plans = {plan.sandbox: plan for plan in service.port_plans()}

    # Запуск публикует порт сервера по умолчанию и для образа без агента — как launch.plan.
    assert set(plans) == {"oc1", "oc2", "oc3", "sh"}
    assert plans["oc1"].ports == (4096,)
    assert plans["oc2"].ports == (14096, 18080)
    assert plans["oc2"].profile == "Profile mapped"
    assert plans["oc3"].ports == (15000,)
    assert plans["sh"].ports == (4096,)


def test_password_stored_for_keyring_and_memory(tmp_path: Path) -> None:
    service, store, settings, credentials = _doctor_service(tmp_path)
    store.create(make_profile("oc", sandbox_name="oc-sbx", server_port=None))
    store.create(make_profile("second", sandbox_name="oc-sbx", server_port=None))
    use_store(settings, "keyring")
    # Внешний пароль приложением не сохранён
    assert service.password_stored_for("oc-sbx") is False
    assert service.profile_id_for_sandbox("oc-sbx") == "oc"
    assert service.profile_id_for_sandbox("missing") is None

    # Хранилище ОС: ключ песочницы
    credentials.data[server_password_key("oc-sbx")] = "secret"
    assert service.password_stored_for("oc-sbx") is True
    # Песочница без профиля: значение ищется по тому же ключу
    assert service.password_stored_for("no-profile") is False
    credentials.data[server_password_key("no-profile")] = "secret"
    assert service.password_stored_for("no-profile") is True

    # Память ядра
    credentials.data.clear()
    use_store(settings, "memory")
    assert service.password_stored_for("oc-sbx") is False
    service.ensure_password("oc")
    assert service.password_stored_for("oc-sbx") is True


def test_password_stored_for_file_and_missing_profile(tmp_path: Path) -> None:
    service, store, settings, _credentials = _doctor_service(tmp_path)
    use_store(settings, "file")
    store.create(make_profile("file-profile", sandbox_name="file-sbx", server_port=None))
    assert service.password_stored_for("file-sbx") is False
    service.replace_password("file-profile", "file-secret")
    assert service.password_stored_for("file-sbx") is True
    assert service.password_stored_for("other-sbx") is False


def test_password_stored_for_keyring_unavailable_fallbacks(tmp_path: Path) -> None:
    credentials = FakeCredentials(available=False)
    service, store, settings, _fake = _doctor_service(tmp_path, credentials=credentials)
    use_store(settings, "keyring")
    store.create(make_profile("oc", sandbox_name="oc-sbx", server_port=None))
    assert service.password_stored_for("oc-sbx") is False

    # Запасная память службы при недоступном хранилище ОС
    service.ensure_password("oc")
    assert service.password_stored_for("oc-sbx") is True
    assert service.password_stored_for("no-profile") is False

    # Постоянный пароль в файле при недоступном хранилище ОС не теряется
    use_store(settings, "file")
    store.create(make_profile("file-profile", sandbox_name="file-sbx", server_port=None))
    service.replace_password("file-profile", "file-secret")
    use_store(settings, "keyring")
    assert service.password_stored_for("file-sbx") is True
