"""Команды обслуживания-чтения адаптера: разбор ``df``/``prune``/``log-level`` и подделка."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from sbx_studio.sbx.commands.maintenance_read import (
    PruneReport,
    daemon_log_level_args,
    daemon_log_level_set_args,
    df_args,
    parse_daemon_log_level,
    parse_df,
    parse_prune,
    prune_args,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import SbxError

FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"


def _fake() -> FakeSbx:
    return FakeSbx(RecordStore(FIXTURES))


def test_arg_builders_are_stable() -> None:
    """Аргументы команд — контракт с записями fixtures/sbx: не менять молча."""
    assert df_args() == ["df", "--format", "json"]
    assert prune_args(dry_run=True) == ["prune", "--dry-run", "--format", "json"]
    assert prune_args(dry_run=False) == ["prune", "--force"]
    assert daemon_log_level_args() == ["daemon", "log-level"]
    assert daemon_log_level_set_args("proxy", "debug") == [
        "daemon",
        "log-level",
        "set",
        "proxy",
        "debug",
    ]


def test_parse_df_from_record() -> None:
    """Запись df.json разбирается: сводки, образы, контейнеры, тома; null остаётся None."""
    record_path = FIXTURES / "df.json"
    payload = json.loads(record_path.read_text(encoding="utf-8"))
    report = parse_df(json.loads(payload["stdout"]), raw="")
    types = {item.type for item in report.summaries}
    assert types == {"Images", "Containers", "Local Volumes", "Kit Registry Cache"}
    volumes_summary = next(item for item in report.summaries if item.type == "Local Volumes")
    assert volumes_summary.size is not None and volumes_summary.size > 0
    assert report.images and report.containers and report.volumes
    sizes_without_measure = [item for item in report.images if item.size is None]
    assert sizes_without_measure  # неизвестные измерения — null в записи


def test_parse_df_tolerates_garbage() -> None:
    report = parse_df({"summaries": ["junk", {"type": "Images"}], "images": None}, raw="")
    assert [item.type for item in report.summaries] == ["Images"]
    assert report.images == []


def test_parse_prune_from_record() -> None:
    payload = json.loads((FIXTURES / "prune-dry-run.json").read_text(encoding="utf-8"))
    report = parse_prune(json.loads(payload["stdout"]), raw="")
    names = [item.name for item in report.would_remove]
    assert names == ["dotnet10", "sbx-kit-builder"]
    assert report.would_remove[0].mounts and report.would_remove[0].workspaces
    assert report.would_remove[1].mounts == []
    assert report.skipped_unknown_stop == []


def test_parse_prune_skipped_names_and_dicts() -> None:
    report = parse_prune(
        {
            "would_remove": [{"name": "a", "agent": 42, "stopped_at": None}],
            "skipped_unknown_stop": ["plain", {"name": "from-name"}, 7],
        },
        raw="",
    )
    candidate = report.would_remove[0]
    assert candidate.name == "a"
    assert candidate.agent is None and candidate.stopped_at is None
    assert report.skipped_unknown_stop == ["plain", "from-name"]


def test_parse_daemon_log_level_table() -> None:
    levels = parse_daemon_log_level("CATEGORY   LEVEL\ngeneral    info\nproxy      info\n")
    assert levels == {"general": "info", "proxy": "info"}


def test_parse_daemon_log_level_garbage_lines_skipped() -> None:
    levels = parse_daemon_log_level("some warning line\ngeneral  DEBUG\nproxy\n\ninfo\n")
    assert levels == {"general": "debug"}


def test_fake_df_reads_record() -> None:
    report = _fake().df()
    assert {item.type for item in report.summaries} >= {"Images", "Containers"}
    assert any(item.name == "sbx-kit-builder" for item in report.containers)


def test_fake_prune_dry_run_reads_record() -> None:
    report = _fake().prune(dry_run=True)
    assert isinstance(report, PruneReport)
    names = [item.name for item in report.would_remove]
    assert "sbx-kit-builder" in names


def test_fake_prune_force_reads_synthetic_record() -> None:
    """Синтетическая запись успеха ``prune --force`` отдаёт текст команды."""
    output = _fake().prune(dry_run=False)
    assert isinstance(output, str)
    assert "Removed sandbox dotnet10" in output


def test_fake_prune_force_variant_fails() -> None:
    """Вариант ``--exit1`` выбирается явно и даёт сбой команды."""
    store = RecordStore(FIXTURES)
    record = store.find(["prune", "--force"], variant="exit1")
    assert record is not None and record.exit_code == 1


def test_fake_daemon_log_level_reads_record() -> None:
    assert _fake().daemon_log_level() == {"general": "info", "proxy": "info"}


def test_fake_daemon_log_level_set_reads_synthetic_record() -> None:
    """Синтетическая запись успеха покрывает ``set general info``; прочие — отказ."""
    assert _fake().daemon_log_level_set("general", "info") == "Set log level of general to info\n"
    with pytest.raises(SbxError) as exc:
        _fake().daemon_log_level_set("proxy", "debug")
    assert exc.value.body.code == "sbx.demo_no_record"
