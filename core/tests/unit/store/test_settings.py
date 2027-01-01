import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from sbx_studio.store.settings import LibraryRef, Settings, SettingsStore, new_library_id


def _store(tmp_path: Path) -> SettingsStore:
    return SettingsStore(tmp_path / "data" / "settings.json")


def test_defaults_when_file_is_missing(tmp_path: Path) -> None:
    store = _store(tmp_path)

    assert store.data.accent == "blue"
    assert store.data.language == "auto"
    assert store.data.libraries == []


def test_simple_interface_defaults_on_clean_install(tmp_path: Path) -> None:
    """Режим сотрудника включается сам при чистой установке (FR-APP-11, T-3.14.1)."""
    assert Settings().simple_interface is False
    assert _store(tmp_path).data.simple_interface is True


def test_simple_interface_defaults_off_in_existing_file_without_key(tmp_path: Path) -> None:
    path = tmp_path / "data" / "settings.json"
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({"version": 1, "theme": "dark"}), encoding="utf-8")

    assert SettingsStore(path).data.simple_interface is False


@pytest.mark.parametrize("value", [True, False])
def test_simple_interface_read_from_file(tmp_path: Path, value: bool) -> None:
    path = tmp_path / "data" / "settings.json"
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({"version": 1, "simpleInterface": value}), encoding="utf-8")

    assert SettingsStore(path).data.simple_interface is value


def test_corrupt_file_defaults_to_full_interface(tmp_path: Path) -> None:
    store = _store(tmp_path)
    store.path.parent.mkdir(parents=True)
    store.path.write_text("{ not json", encoding="utf-8")

    data = SettingsStore(store.path).data

    assert data.simple_interface is False
    assert len(list(store.path.parent.glob("settings.json.corrupt-*"))) == 1


def test_update_is_validated_persisted_and_readable(tmp_path: Path) -> None:
    store = _store(tmp_path)
    first = LibraryRef(id=new_library_id(), name="Рабочая", path="C:/libs/work")

    def apply(s: Settings) -> None:
        s.libraries = [first]
        s.current_library = first.id
        s.theme = "dark"

    store.update(apply)

    on_disk = json.loads(store.path.read_text(encoding="utf-8"))
    reloaded = SettingsStore(store.path).data

    assert on_disk["currentLibrary"] == first.id
    assert on_disk["libraries"][0]["name"] == "Рабочая"
    assert reloaded.theme == "dark"
    assert reloaded.libraries == [first]
    assert store.path.read_bytes().endswith(b"\n")


def test_invalid_change_leaves_file_untouched(tmp_path: Path) -> None:
    store = _store(tmp_path)
    store.replace(Settings(theme="dark"))
    before = store.path.read_bytes()

    with pytest.raises(ValidationError):
        store.update(lambda s: setattr(s, "accent", "pink"))

    assert store.path.read_bytes() == before
    assert store.data.theme == "dark"


def test_corrupt_file_is_set_aside_and_defaults_used(tmp_path: Path) -> None:
    store = _store(tmp_path)
    store.path.parent.mkdir(parents=True)
    store.path.write_text("{ not json", encoding="utf-8")

    data = SettingsStore(store.path).data

    assert data == Settings()
    backups = list(store.path.parent.glob("settings.json.corrupt-*"))
    assert len(backups) == 1


def test_unknown_fields_and_newer_version_survive_writes(tmp_path: Path) -> None:
    """Файл более новой версии читается и переживает запись: после возврата к старой
    версии приложения и обратно ничего не теряется."""
    store_path = tmp_path / "data" / "settings.json"
    store_path.parent.mkdir(parents=True)
    future = {"deep": [1, 2]}
    store_path.write_text(
        json.dumps({"version": 2, "theme": "dark", "futureField": future}), encoding="utf-8"
    )
    store = SettingsStore(store_path)

    store.update(lambda s: setattr(s, "accent", "teal"))
    on_disk = json.loads(store.path.read_text(encoding="utf-8"))

    assert on_disk["version"] == 2
    assert on_disk["futureField"] == future
    assert on_disk["theme"] == "dark"
    assert on_disk["accent"] == "teal"
    assert store.data.theme == "dark"
    assert list(store.path.parent.glob("settings.json.corrupt-*")) == []


@pytest.mark.parametrize("version", [0, -1, "one", None])
def test_invalid_version_is_set_aside(tmp_path: Path, version: object) -> None:
    store = _store(tmp_path)
    store.path.parent.mkdir(parents=True)
    store.path.write_text(json.dumps({"version": version}), encoding="utf-8")
    assert SettingsStore(store.path).data == Settings()
    assert len(list(store.path.parent.glob("settings.json.corrupt-*"))) == 1


def test_non_object_file_is_set_aside(tmp_path: Path) -> None:
    store = _store(tmp_path)
    store.path.parent.mkdir(parents=True)
    store.path.write_text("[1, 2]", encoding="utf-8")
    assert SettingsStore(store.path).data == Settings()
    assert len(list(store.path.parent.glob("settings.json.corrupt-*"))) == 1


def test_old_file_without_shell_reads_default_shell_settings(tmp_path: Path) -> None:
    store_path = tmp_path / "data" / "settings.json"
    store_path.parent.mkdir(parents=True)
    store_path.write_text(
        json.dumps({"version": 1, "theme": "dark", "serverPort": 0}), encoding="utf-8"
    )

    data = SettingsStore(store_path).data

    assert data.theme == "dark"
    assert data.shell.autostart is False
    assert data.shell.close_to_tray is True


def test_shell_settings_round_trip(tmp_path: Path) -> None:
    store = _store(tmp_path)
    updated = store.update(lambda s: setattr(s, "shell", {"autostart": True, "closeToTray": False}))
    assert updated.shell.autostart is True
    assert updated.shell.close_to_tray is False

    raw = json.loads(store.path.read_text(encoding="utf-8"))
    assert raw["shell"] == {"autostart": True, "closeToTray": False}
    reloaded = SettingsStore(store.path).data
    assert reloaded.shell.autostart is True
    assert reloaded.shell.close_to_tray is False


def test_current_library_always_points_to_existing_entry(tmp_path: Path) -> None:
    store = _store(tmp_path)
    a = LibraryRef(id=new_library_id(), name="A", path="C:/a")
    b = LibraryRef(id=new_library_id(), name="B", path="C:/b")
    store.replace(Settings(libraries=[a, b], current_library=b.id))

    after_delete = store.update(lambda s: setattr(s, "libraries", [a]))

    assert after_delete.current_library == a.id
    assert store.update(lambda s: setattr(s, "libraries", [])).current_library is None


def test_listener_called_after_successful_update_and_replace(tmp_path: Path) -> None:
    """Слушатель настроек вызывается после update/replace, но не после отказа проверки."""
    store = _store(tmp_path)
    seen: list[str] = []
    store.add_listener(lambda settings: seen.append(settings.theme))

    store.update(lambda s: setattr(s, "theme", "dark"))
    assert seen[-1] == "dark"

    store.replace(Settings(theme="light"))
    assert seen[-1] == "light"

    with pytest.raises(ValidationError):
        store.update(lambda s: setattr(s, "accent", "pink"))
    assert len(seen) == 2


def test_listener_failure_does_not_break_saved_update(tmp_path: Path) -> None:
    store = _store(tmp_path)

    def broken(settings: Settings) -> None:
        del settings
        raise RuntimeError("listener failed")

    store.add_listener(broken)
    updated = store.update(lambda s: setattr(s, "theme", "dark"))

    assert updated.theme == "dark"
    assert store.data.theme == "dark"


def test_concurrent_updates_do_not_lose_writes(tmp_path: Path) -> None:
    import threading

    store = _store(tmp_path)
    barrier = threading.Barrier(8)

    def add(index: int) -> None:
        barrier.wait()
        store.update(lambda s: setattr(s, "onboarding", {**s.onboarding, f"step{index}": index}))

    threads = [threading.Thread(target=add, args=(i,)) for i in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert sorted(store.data.onboarding) == [f"step{i}" for i in range(8)]


def test_daemon_auto_start_default_is_on(tmp_path: Path) -> None:
    store = _store(tmp_path)

    assert store.data.daemon_auto_start is True
    # Старый файл без поля читается со значением по умолчанию (версия схемы та же).
    store_path = tmp_path / "data" / "settings.json"
    store_path.parent.mkdir(parents=True, exist_ok=True)
    store_path.write_text(json.dumps({"version": 1, "theme": "dark"}), encoding="utf-8")

    assert SettingsStore(store_path).data.daemon_auto_start is True


def test_daemon_auto_start_round_trip(tmp_path: Path) -> None:
    store = _store(tmp_path)
    updated = store.update(lambda s: setattr(s, "daemon_auto_start", False))

    assert updated.daemon_auto_start is False

    raw = json.loads(store.path.read_text(encoding="utf-8"))
    assert raw["daemonAutoStart"] is False
    assert SettingsStore(store.path).data.daemon_auto_start is False


def test_server_password_store_default_and_round_trip(tmp_path: Path) -> None:
    """Место пароля сервера агента (FR-PRF-06, T-3.11.14): хранилище ОС по умолчанию."""
    store = _store(tmp_path)
    assert store.data.server_password_store == "keyring"
    store_path = tmp_path / "data" / "settings.json"
    store_path.parent.mkdir(parents=True, exist_ok=True)
    store_path.write_text(json.dumps({"version": 1, "theme": "dark"}), encoding="utf-8")
    assert SettingsStore(store_path).data.server_password_store == "keyring"

    updated = store.update(lambda s: setattr(s, "server_password_store", "file"))

    assert updated.server_password_store == "file"
    raw = json.loads(store.path.read_text(encoding="utf-8"))
    assert raw["serverPasswordStore"] == "file"
    assert SettingsStore(store.path).data.server_password_store == "file"


def test_approval_system_notifications_default_is_off(tmp_path: Path) -> None:
    store = _store(tmp_path)

    assert store.data.approval_system_notifications is False
    # Старый файл без поля читается со значением по умолчанию (версия схемы та же).
    store_path = tmp_path / "data" / "settings.json"
    store_path.parent.mkdir(parents=True, exist_ok=True)
    store_path.write_text(json.dumps({"version": 1, "theme": "dark"}), encoding="utf-8")

    assert SettingsStore(store_path).data.approval_system_notifications is False


def test_approval_system_notifications_round_trip(tmp_path: Path) -> None:
    store = _store(tmp_path)
    updated = store.update(lambda s: setattr(s, "approval_system_notifications", True))

    assert updated.approval_system_notifications is True

    raw = json.loads(store.path.read_text(encoding="utf-8"))
    assert raw["approvalSystemNotifications"] is True
    assert SettingsStore(store.path).data.approval_system_notifications is True
