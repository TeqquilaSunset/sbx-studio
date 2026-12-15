"""CH-04: правка одного узла — меняется только этот узел, остальной текст на месте.

Каждый тест читает файл корпуса, меняет одно значение через `merge_map`
(как это делает форма при сохранении) и сверяет результат с исходными байтами,
в которых заменена ровно эта подстрока.
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

from sbx_studio.library.yaml_io import dump_bytes, load_bytes, merge_map, to_plain

REPO_ROOT = Path(__file__).resolve().parents[4]
CORPUS = REPO_ROOT / "fixtures" / "yaml-corpus"


def edited_bytes(path: Path, mutate: Callable[[dict[str, Any]], None]) -> tuple[bytes, bytes]:
    """Байты до и после правки одного узла через merge_map."""
    raw = path.read_bytes()
    node, formatting = load_bytes(raw)
    data = to_plain(node)
    assert isinstance(data, dict)
    mutate(data)
    merge_map(node, data)
    return raw, dump_bytes(node, formatting)


def test_group_title_change_keeps_quotes_and_comments() -> None:
    path = CORPUS / "app" / "group-nuget.yaml"
    raw, out = edited_bytes(path, lambda data: data.update(title="NuGet ops"))
    expected = raw.replace(b'title: "NuGet.org"', b'title: "NuGet ops"')
    assert out == expected


def test_group_host_change_replaces_only_the_host() -> None:
    path = CORPUS / "app" / "group-nuget.yaml"
    raw, out = edited_bytes(
        path,
        lambda data: data["hosts"].__setitem__(2, "*.nuget.example:443"),
    )
    expected = raw.replace(b'"*.nuget.org:443"', b'"*.nuget.example:443"')
    assert out == expected


def test_image_env_value_change() -> None:
    path = CORPUS / "app" / "image-dotnet.yaml"
    raw, out = edited_bytes(
        path,
        lambda data: data["env"].__setitem__("DOTNET_CLI_TELEMETRY_OPTOUT", "0"),
    )
    expected = raw.replace(b'DOTNET_CLI_TELEMETRY_OPTOUT: "1"', b'DOTNET_CLI_TELEMETRY_OPTOUT: "0"')
    assert out == expected


def test_image_version_change() -> None:
    path = CORPUS / "app" / "image-dotnet.yaml"
    raw, out = edited_bytes(path, lambda data: data.update(version="1.1.0"))
    expected = raw.replace(b'version: "1.0.0"', b'version: "1.1.0"')
    assert out == expected


def test_probe_change_on_crlf_file_keeps_line_endings() -> None:
    path = CORPUS / "manual" / "crlf.yaml"
    raw, out = edited_bytes(
        path,
        lambda data: data.update(probe="https://api.nuget.org/v3/catalog/index.json"),
    )
    expected = raw.replace(
        b"probe: https://api.nuget.org/v3/index.json",
        b"probe: https://api.nuget.org/v3/catalog/index.json",
    )
    assert out == expected
    assert b"\r\n" in out


def test_release_change_on_indent_4_file() -> None:
    path = CORPUS / "manual" / "indent-4.yaml"
    raw, out = edited_bytes(path, lambda data: data["agent"].update(release="2.6.0"))
    expected = raw.replace(b'release: "2.5.0"', b'release: "2.6.0"')
    assert out == expected


def test_manifest_title_change_plain_cyrillic() -> None:
    path = CORPUS / "app" / "manifest.yaml"
    raw, out = edited_bytes(path, lambda data: data.update(title="Другое название"))
    expected = raw.replace(
        "title: Основная библиотека".encode(),
        "title: Другое название".encode(),
    )
    assert out == expected


def test_removed_optional_key_leaves_rest_intact() -> None:
    path = CORPUS / "app" / "group-nuget.yaml"
    raw, out = edited_bytes(path, lambda data: data.update(probe=None))
    lines = raw.decode("utf-8").splitlines(keepends=True)
    probe_line = next(line for line in lines if line.startswith("probe:"))
    expected = raw.replace(probe_line.encode("utf-8"), b"")
    assert out == expected
