"""Служба ярлыков профилей запуска (``shell/shortcuts.py``, T-3.4.1, FR-PRF-09).

Каталоги рабочего стола и «Программ» и создание ярлыка подменяются
заглушками: настоящие файлы рабочего стола не трогаются.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shell import shortcuts as shell_shortcuts
from sbx_studio.shell.shortcuts import ShortcutInfo, ShortcutService


class FakeLocations:
    """Подмена каталогов и создания ярлыка в ``shell.shortcuts``."""

    def __init__(self, root: Path, *, fail_create: bool = False) -> None:
        self.desktop = root / "Desktop"
        self.programs = root / "Programs"
        self.desktop.mkdir(parents=True, exist_ok=True)
        self.programs.mkdir(parents=True, exist_ok=True)
        self.calls: list[dict[str, Any]] = []
        self.fail_create = fail_create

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
        if self.fail_create:
            raise CodeError(
                ErrorBody(code="shortcut.create_failed", technical="fake create failure")
            )
        Path(shortcut_path).write_bytes(b"lnk")


@pytest.fixture
def fake(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> FakeLocations:
    fake = FakeLocations(tmp_path)
    monkeypatch.setattr(shell_shortcuts, "shortcut_locations", fake.locations)
    monkeypatch.setattr(shell_shortcuts, "create_shortcut", fake.create)
    return fake


def make_service(
    *,
    executable: str | None = "C:/Program Files/sbx-studio/sbx-studio.exe",
    args: list[str] | None = None,
    titles: dict[str, str] | None = None,
) -> ShortcutService:
    table = titles if titles is not None else {"demo": "Demo profile"}
    return ShortcutService(
        desktop_executable=executable,
        desktop_args=args if args is not None else [],
        profile_title=lambda profile_id: table.get(profile_id),
    )


def test_create_desktop_shortcut_uses_executable_and_launch_argument(
    fake: FakeLocations,
) -> None:
    service = make_service(args=["--hidden"])

    info = service.create("demo", "desktop")

    expected_path = fake.desktop / "sbx-studio Demo profile.lnk"
    assert info == ShortcutInfo(location="desktop", path=str(expected_path))
    assert expected_path.is_file()
    call = fake.calls[0]
    assert call["target"] == "C:/Program Files/sbx-studio/sbx-studio.exe"
    assert call["arguments"] == ["--hidden", "--launch-profile=demo"]
    assert call["shortcut_path"] == expected_path
    assert call["description"] == "sbx-studio: Demo profile"
    assert call["working_dir"] == str(Path("C:/Program Files/sbx-studio/sbx-studio.exe").parent)


def test_create_start_menu_shortcut_uses_programs_directory(fake: FakeLocations) -> None:
    service = make_service(args=["C:/app"])

    info = service.create("demo", "start_menu")

    expected_path = fake.programs / "sbx-studio Demo profile.lnk"
    assert info == ShortcutInfo(location="start_menu", path=str(expected_path))
    assert expected_path.is_file()
    assert fake.calls[0]["arguments"] == ["C:/app", "--launch-profile=demo"]


def test_create_requires_known_desktop_app(fake: FakeLocations) -> None:
    service = make_service(executable=None)
    with pytest.raises(CodeError) as raised:
        service.create("demo", "desktop")
    assert raised.value.body.code == "shortcut.requires_desktop_app"
    assert raised.value.body.hints == ["shortcut.hint.desktop_app"]
    assert fake.calls == []

    blank = make_service(executable="   ")
    with pytest.raises(CodeError) as raised_blank:
        blank.create("demo", "desktop")
    assert raised_blank.value.body.code == "shortcut.requires_desktop_app"


def test_create_unknown_profile_and_invalid_id(fake: FakeLocations) -> None:
    service = make_service()
    with pytest.raises(CodeError) as missing:
        service.create("missing", "desktop")
    assert missing.value.body.code == "profile.not_found"
    assert missing.value.body.params == {"id": "missing"}

    with pytest.raises(CodeError) as invalid:
        service.create("Bad_ID", "desktop")
    assert invalid.value.body.code == "profile.id_invalid"


def test_list_returns_only_existing_shortcuts(fake: FakeLocations) -> None:
    service = make_service()
    assert service.list("demo") == []

    service.create("demo", "start_menu")
    listed = service.list("demo")
    assert [item.location for item in listed] == ["start_menu"]
    assert listed[0].path == str(fake.programs / "sbx-studio Demo profile.lnk")

    service.create("demo", "desktop")
    assert [item.location for item in service.list("demo")] == ["desktop", "start_menu"]

    # Файл пропал вне приложения — в перечне его нет.
    (fake.desktop / "sbx-studio Demo profile.lnk").unlink()
    assert [item.location for item in service.list("demo")] == ["start_menu"]


def test_delete_removes_existing_shortcut_and_reports_presence(fake: FakeLocations) -> None:
    service = make_service()
    assert service.delete("demo", "desktop") is False

    service.create("demo", "desktop")
    service.create("demo", "start_menu")
    assert service.delete("demo", "desktop") is True
    assert not (fake.desktop / "sbx-studio Demo profile.lnk").exists()
    assert (fake.programs / "sbx-studio Demo profile.lnk").is_file()
    assert service.delete("demo", "desktop") is False
    assert service.delete("demo", "start_menu") is True
    assert service.list("demo") == []


def test_delete_unknown_profile(fake: FakeLocations) -> None:
    service = make_service()
    with pytest.raises(CodeError) as missing:
        service.delete("missing", "desktop")
    assert missing.value.body.code == "profile.not_found"


def test_list_unknown_profile_and_invalid_id(fake: FakeLocations) -> None:
    service = make_service()
    with pytest.raises(CodeError) as missing:
        service.list("missing")
    assert missing.value.body.code == "profile.not_found"
    with pytest.raises(CodeError) as invalid:
        service.list("Bad_ID")
    assert invalid.value.body.code == "profile.id_invalid"


def test_create_propagates_platform_failure(fake: FakeLocations) -> None:
    fake.fail_create = True
    service = make_service()
    with pytest.raises(CodeError) as raised:
        service.create("demo", "desktop")
    assert raised.value.body.code == "shortcut.create_failed"
