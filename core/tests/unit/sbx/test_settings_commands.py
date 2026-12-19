"""Команды ``settings`` адаптера (T-3.6.9…11): аргументы, клиент, подделка.

``settings get KEY --format json`` — машинный ответ из записи; ``settings
set``/``unset`` — текстовые команды. Записи set/unset — синтетические
(``fixtures/sbx/README.md``): подделка находит их по аргументам; для других
ключей отвечает честным ``sbx.demo_no_record``.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import cast

import pytest

from sbx_studio.platform.processes import ProcessResult, ProcessRunner
from sbx_studio.sbx.client import SbxClient
from sbx_studio.sbx.commands.setup import (
    settings_get_args,
    settings_set_args,
    settings_unset_args,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import SbxError

FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"


def test_arg_builders_are_stable() -> None:
    """Аргументы команд настроек — контракт с записями fixtures/sbx: не менять молча."""
    assert settings_set_args("a", "true") == ["settings", "set", "a", "true"]
    assert settings_get_args("telemetry.disabled") == [
        "settings",
        "get",
        "telemetry.disabled",
        "--format",
        "json",
    ]
    assert settings_unset_args("a") == ["settings", "unset", "a"]


class _StubHandle:
    def __init__(self, result: ProcessResult) -> None:
        self._result = result

    def wait(self, timeout: float | None = None) -> ProcessResult:
        del timeout
        return self._result


class _StubRunner:
    """Бегунок-заглушка: отдаёт заданный итог и запоминает аргументы вызовов."""

    def __init__(self, result: ProcessResult) -> None:
        self._result = result
        self.started: list[list[str]] = []

    def start(self, args: Sequence[str], **_kwargs: object) -> _StubHandle:
        self.started.append(list(args))
        return _StubHandle(self._result)


def _client(result: ProcessResult) -> tuple[SbxClient, _StubRunner]:
    runner = _StubRunner(result)
    client = SbxClient(runner=cast(ProcessRunner, runner), executable="sbx")
    return client, runner


def test_client_settings_get_parses_json() -> None:
    payload = '{"key": "a", "value": true, "source": "override", "type": "bool"}'
    client, runner = _client(ProcessResult(exit_code=0, stdout=payload, stderr="", duration_ms=1))

    entry = client.settings_get("a")

    assert runner.started == [["sbx", "settings", "get", "a", "--format", "json"]]
    assert entry.key == "a"
    assert entry.value is True
    assert entry.source == "override"
    assert entry.type == "bool"


def test_client_settings_unset_returns_output() -> None:
    client, runner = _client(ProcessResult(exit_code=0, stdout="", stderr="", duration_ms=1))

    output = client.settings_unset("a")

    assert runner.started == [["sbx", "settings", "unset", "a"]]
    assert output == ""


def test_client_settings_unset_failure_raises() -> None:
    client, _runner = _client(
        ProcessResult(
            exit_code=1, stdout="", stderr="error: setting is not overridden", duration_ms=1
        )
    )

    with pytest.raises(SbxError) as exc:
        client.settings_unset("a")
    assert exc.value.exit_code == 1


def test_fake_settings_get_reads_record() -> None:
    fake = FakeSbx(RecordStore(FIXTURES))

    entry = fake.settings_get("telemetry.disabled")

    assert entry.key == "telemetry.disabled"
    assert entry.value is True
    assert entry.requires_restart is True


def test_fake_settings_set_finds_synthetic_record() -> None:
    """Синтетическая запись set находит по аргументам: вывод с предупреждением."""
    fake = FakeSbx(RecordStore(FIXTURES))

    output = fake.settings_set("telemetry.disabled", "true")

    assert "after a daemon restart" in output


def test_fake_settings_set_without_record_is_honest() -> None:
    fake = FakeSbx(RecordStore(FIXTURES))

    with pytest.raises(SbxError) as exc:
        fake.settings_set("other.key", "value")
    assert exc.value.body.code == "sbx.demo_no_record"


def test_fake_settings_unset_without_record_is_honest() -> None:
    fake = FakeSbx(RecordStore(FIXTURES))

    with pytest.raises(SbxError) as exc:
        fake.settings_unset("other.key")
    assert exc.value.body.code == "sbx.demo_no_record"


def test_variant_failure_records_share_args_with_success() -> None:
    """Вариант исхода ``--exit1`` — те же аргументы, что у базовой записи."""
    store = RecordStore(FIXTURES)
    args = ["settings", "set", "telemetry.disabled", "true"]

    base = store.find(args)
    failed = store.find(args, variant="exit1")

    assert base is not None and base.exit_code == 0
    assert failed is not None and failed.exit_code == 1
    assert "administrator constraints" in failed.stderr
    unset_args = ["settings", "unset", "telemetry.disabled"]
    unset_failed = store.find(unset_args, variant="exit1")
    assert unset_failed is not None and unset_failed.exit_code == 1
