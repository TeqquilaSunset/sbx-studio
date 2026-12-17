"""Чтение записей fixtures/sbx (10.5.5) и поиск по аргументам и вариантам."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from sbx_studio.sbx.fixtures import RecordStore, load_record
from sbx_studio.sbx.parsers import SbxError

FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"


def _write_record(directory: Path, name: str, args: list[str], **overrides: object) -> None:
    document: dict[str, object] = {
        "tool": "sbx",
        "version": "v0.56.0",
        "args": args,
        "exitCode": 0,
        "durationMs": 100,
        "stdout": "{}",
        "stderr": "",
        "recordedAt": "2026-12-14T16:00:00Z",
        "redactions": [],
    }
    document.update(overrides)
    (directory / name).write_text(
        json.dumps(document, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
    )


def test_repository_records_are_loadable() -> None:
    """Записи репозитория — контракт адаптера: все читаются и несут аргументы."""
    store = RecordStore(FIXTURES)

    assert store.count() >= 11
    version = store.find(["version", "--json"])
    assert version is not None
    assert version.version == "v0.56.0"
    assert version.exit_code == 0
    assert "client" in version.stdout
    # При двух базовых записях с одними аргументами берётся основная (короче имя).
    skills = store.find(["skills", "ls", "--format", "json"])
    assert skills is not None
    assert skills.source.name == "skills-ls.json"
    assert "pdf" in skills.stdout


def test_load_record_reads_all_fields() -> None:
    record = load_record(FIXTURES / "ls.json")

    assert record.args == ("ls", "--format", "json")
    assert record.exit_code == 0
    assert record.duration_ms >= 0
    assert record.recorded_at.startswith("2026-")
    assert "dotnet10" in record.stdout
    assert record.source.name == "ls.json"


def test_load_record_rejects_file_without_args(tmp_path: Path) -> None:
    bad = tmp_path / "bad.json"
    bad.write_text(json.dumps({"tool": "sbx", "stdout": ""}), encoding="utf-8")

    with pytest.raises(SbxError) as excinfo:
        load_record(bad)

    assert excinfo.value.body.code == "sbx.parse_failed"
    assert excinfo.value.body.params["file"] == "bad.json"


def test_variant_file_is_found_by_variant_name(tmp_path: Path) -> None:
    _write_record(tmp_path, "ls.json", ["ls", "--format", "json"], stdout='["base"]')
    _write_record(tmp_path, "ls--exit125.json", ["ls", "--format", "json"], exitCode=125)

    store = RecordStore(tmp_path)

    base = store.find(["ls", "--format", "json"])
    variant = store.find(["ls", "--format", "json"], variant="exit125")
    assert base is not None and '["base"]' in base.stdout
    assert variant is not None and variant.exit_code == 125
    assert store.find(["ls", "--format", "json"], variant="missing") is None


def test_first_record_wins_without_variant(tmp_path: Path) -> None:
    _write_record(tmp_path, "ls.json", ["ls"], stdout="1")
    _write_record(tmp_path, "ls--alt.json", ["ls"], stdout="2")

    store = RecordStore(tmp_path)

    record = store.find(["ls"])
    assert record is not None and record.stdout == "1"


def test_missing_directory_yields_empty_store(tmp_path: Path) -> None:
    store = RecordStore(tmp_path / "nope")

    assert store.count() == 0
    assert store.find(["ls"]) is None
