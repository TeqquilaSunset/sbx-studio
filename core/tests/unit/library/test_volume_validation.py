"""Проверка томов образа (FR-VOL-01): путь, дубликаты, размер, права и предупреждение."""

from __future__ import annotations

from pathlib import Path

import pytest

from sbx_studio.library.service import LibraryService
from sbx_studio.library.validate import (
    WARNING_CODES,
    validate_library,
    volume_path_problem,
)
from sbx_studio.shared.problems import CodeError
from sbx_studio.store.settings import SettingsStore


def make_image_library(tmp_path: Path, volumes_yaml: str) -> Path:
    root = tmp_path / "lib"
    (root / "images").mkdir(parents=True)
    (root / "library.yaml").write_text("schema: 1\ntitle: Test\n", encoding="utf-8")
    (root / "images" / "app.yaml").write_text(
        f"schema: 1\ntitle: App\nversion: '1.0.0'\nagent:\n  kind: shell\nvolumes:\n{volumes_yaml}",
        encoding="utf-8",
    )
    return root


def test_valid_volumes_and_size_mode_variants(tmp_path: Path) -> None:
    root = make_image_library(
        tmp_path,
        "  - path: /srv/data\n"
        "  - path: /srv/cache\n"
        "    size: 1.5 GB\n"
        "    mode: '1777'\n"
        "    tmpfs: true\n"
        "  - path: /srv/other\n"
        "    size: 512mb\n"
        "    mode: '755'\n",
    )
    result = validate_library(root)
    assert result.ok, [issue.model_dump() for issue in result.issues]
    assert result.issues == []
    assert result.warnings == []


@pytest.mark.parametrize(
    ("path", "expected"),
    [
        ("/srv/data", None),
        ("/home/agent/.local/share", None),
        ("/home/agent", None),
        ("relative/path", "not_absolute"),
        ("C:/data", "not_absolute"),
        ("/", "root"),
        ("//", "root"),
        ("/.", "root"),
        ("/srv/../etc", "parent_reference"),
        ("/var/lib/docker", "docker_data_dir"),
        ("/var/lib/docker/volumes/x", "docker_data_dir"),
        ("/var/lib/docker2/volumes", None),
    ],
)
def test_volume_path_problem_rules(path: str, expected: str | None) -> None:
    assert volume_path_problem(path) == expected


def test_invalid_volumes_report_codes_keys_and_lines(tmp_path: Path) -> None:
    root = make_image_library(
        tmp_path,
        "  - path: relative/path\n"
        "  - path: /srv/../etc\n"
        "  - path: /var/lib/docker/volumes/x\n"
        "  - path: /srv/data\n"
        "  - path: /srv/data\n"
        "    size: big\n"
        "    mode: '8888'\n",
    )
    result = validate_library(root)
    assert not result.ok
    issues = result.issues
    path_issues = [issue for issue in issues if issue.code == "volume.path_invalid"]
    assert [issue.key for issue in path_issues] == [
        "volumes[0].path",
        "volumes[1].path",
        "volumes[2].path",
    ]
    assert all(issue.line is not None for issue in path_issues)
    duplicate = [issue for issue in issues if issue.code == "volume.duplicate"]
    assert len(duplicate) == 1
    assert duplicate[0].key == "volumes[4].path"
    assert duplicate[0].params == {"value": "/srv/data", "firstAt": "volumes[3].path"}
    size_issue = next(issue for issue in issues if issue.code == "volume.size_invalid")
    assert size_issue.key == "volumes[4].size"
    assert size_issue.params == {"value": "big"}
    mode_issue = next(issue for issue in issues if issue.code == "volume.mode_invalid")
    assert mode_issue.key == "volumes[4].mode"
    assert mode_issue.params == {"value": "8888"}


def test_size_and_mode_patterns_are_strict(tmp_path: Path) -> None:
    root = make_image_library(
        tmp_path,
        "  - path: /srv/one\n    size: 2 gb\n    mode: '0755'\n"
        "  - path: /srv/two\n    size: '2gbx'\n    mode: '07555'\n"
        "  - path: /srv/three\n    size: '1.5.2g'\n    mode: '75'\n",
    )
    result = validate_library(root)
    size_issues = [issue for issue in result.issues if issue.code == "volume.size_invalid"]
    mode_issues = [issue for issue in result.issues if issue.code == "volume.mode_invalid"]
    assert [issue.params["value"] for issue in size_issues] == ["2gbx", "1.5.2g"]
    assert [issue.params["value"] for issue in mode_issues] == ["07555", "75"]


def test_zero_volume_size_is_invalid_and_root_path_rejected(tmp_path: Path) -> None:
    root = make_image_library(
        tmp_path,
        "  - path: /srv/zero-b\n    size: 0b\n"
        "  - path: /srv/zero-gb\n    size: '0.0gb'\n"
        "  - path: /srv/zero-space\n    size: '0 B'\n"
        "  - path: /srv/fraction\n    size: '0.5 GB'\n"
        "  - path: /\n",
    )
    result = validate_library(root)
    assert not result.ok
    size_issues = [issue for issue in result.issues if issue.code == "volume.size_invalid"]
    assert [issue.key for issue in size_issues] == [
        "volumes[0].size",
        "volumes[1].size",
        "volumes[2].size",
    ]
    assert [issue.params["value"] for issue in size_issues] == ["0b", "0.0gb", "0 B"]
    path_issue = next(issue for issue in result.issues if issue.code == "volume.path_invalid")
    assert path_issue.key == "volumes[4].path"
    assert path_issue.params == {"value": "/"}


def test_volume_inside_agent_home_is_warning_only(tmp_path: Path) -> None:
    root = make_image_library(
        tmp_path,
        "  - path: /home/agent/workspace/data\n"
        "  - path: /home/agent/.local/share\n"
        "  - path: /home/agent\n"
        "  - path: /opt/data\n",
    )
    result = validate_library(root)
    assert result.ok
    assert result.issues == []
    assert "volume.inside_workspace" in WARNING_CODES
    assert [issue.code for issue in result.warnings] == [
        "volume.inside_workspace",
        "volume.inside_workspace",
        "volume.inside_workspace",
    ]
    assert [issue.key for issue in result.warnings] == [
        "volumes[0].path",
        "volumes[1].path",
        "volumes[2].path",
    ]


def test_save_with_invalid_volume_fails_validation(tmp_path: Path) -> None:
    settings = SettingsStore(tmp_path / "settings.json")
    service = LibraryService(settings)
    service.create_library(tmp_path / "lib")
    library = service.current()
    document = library.read_document("image", "opencode")
    data = document.document_json()
    data["volumes"] = [{"path": "/srv/../etc"}]
    with pytest.raises(CodeError) as caught:
        library.write_document("image", "opencode", data, document.hash)
    assert caught.value.body.code == "library.validation_failed"
    assert any(
        issue.code == "volume.path_invalid" and issue.key == "volumes[0].path"
        for issue in caught.value.body.details
    )


def test_save_with_volume_warning_succeeds_and_returns_warnings(tmp_path: Path) -> None:
    settings = SettingsStore(tmp_path / "settings.json")
    service = LibraryService(settings)
    service.create_library(tmp_path / "lib")
    library = service.current()
    document = library.read_document("image", "opencode")
    data = document.document_json()
    data["volumes"] = [{"path": "/home/agent/.local/share", "size": "2g", "mode": "0755"}]
    saved = library.write_document("image", "opencode", data, document.hash)
    assert [issue.code for issue in saved.warnings] == ["volume.inside_workspace"]
    assert saved.document_json()["volumes"] == [
        {"path": "/home/agent/.local/share", "size": "2g", "mode": "0755", "tmpfs": False}
    ]
