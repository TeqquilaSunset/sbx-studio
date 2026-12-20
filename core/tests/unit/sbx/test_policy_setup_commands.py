"""Команды политики адаптера: ``policy init/reset/refresh`` — аргументы, клиент, подделка.

Команды меняют состояние ``sbx`` и вживую не записывались: записи синтетические
(``fixtures/sbx/README.md``), причём только вариантами исхода (``--exit0`` /
``--exit1``) — базовой записи у подделки демо-режима нет, поэтому смена режима и
применение в демо честно отказывают ``sbx.demo_no_record``.
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from pathlib import Path
from typing import cast

import pytest

from sbx_studio.platform.processes import ProcessResult, ProcessRunner
from sbx_studio.sbx.client import SbxClient
from sbx_studio.sbx.commands.setup import (
    policy_init_args,
    policy_refresh_args,
    policy_reset_args,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import SbxError

REPO_ROOT = Path(__file__).resolve().parents[4]
FIXTURES = REPO_ROOT / "fixtures" / "sbx"

REFRESH_OK = (
    "Fetching governance policy...\nGovernance policy refreshed\n"
    "Note: the refreshed policy applies to new connections only\n"
)
REFRESH_FAILED = "error: failed to refresh governance policy: the daemon is unreachable\n"


def test_arg_builders_are_stable() -> None:
    """Аргументы команд политики — контракт с записями fixtures/sbx: не менять молча."""
    assert policy_init_args("deny-all") == ["policy", "init", "deny-all"]
    assert policy_reset_args(force=True) == ["policy", "reset", "--force"]
    assert policy_reset_args(force=False) == ["policy", "reset"]
    assert policy_refresh_args() == ["policy", "refresh"]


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


def test_client_policy_refresh_returns_text() -> None:
    client, runner = _client(
        ProcessResult(exit_code=0, duration_ms=1, stdout=REFRESH_OK, stderr="")
    )

    output = client.policy_refresh()

    assert runner.started == [["sbx", "policy", "refresh"]]
    assert output == REFRESH_OK


def test_client_policy_refresh_fails_on_nonzero_exit() -> None:
    client, _runner = _client(
        ProcessResult(exit_code=1, duration_ms=1, stdout="", stderr=REFRESH_FAILED)
    )

    with pytest.raises(SbxError) as caught:
        client.policy_refresh()
    assert caught.value.body.code == "sbx.command_failed"
    assert caught.value.exit_code == 1
    assert "daemon is unreachable" in caught.value.body.output


def test_client_policy_init_and_reset_keep_text_contract() -> None:
    """Init и reset остались текстовыми командами: итог — объединённый вывод."""
    result = ProcessResult(
        exit_code=0,
        duration_ms=1,
        stdout="Initialized global network policy: deny-all\n",
        stderr="",
    )
    client, runner = _client(result)
    assert client.policy_init("deny-all").startswith("Initialized")
    assert runner.started == [["sbx", "policy", "init", "deny-all"]]

    result_reset = ProcessResult(
        exit_code=0, duration_ms=1, stdout="Policy reset complete\n", stderr=""
    )
    client_reset, runner_reset = _client(result_reset)
    assert client_reset.policy_reset(force=True) == "Policy reset complete\n"
    assert runner_reset.started == [["sbx", "policy", "reset", "--force"]]


def test_fake_policy_refresh_has_no_base_record() -> None:
    """Подделка демо-режима не находит записи `policy refresh` — честный отказ."""
    fake = FakeSbx(RecordStore(FIXTURES))
    with pytest.raises(SbxError) as caught:
        fake.policy_refresh()
    assert caught.value.body.code == "sbx.demo_no_record"
    assert caught.value.body.params["args"] == ["policy", "refresh"]


def test_fake_answers_from_record_in_own_store(tmp_path: Path) -> None:
    """Подделка отвечает из записи, когда она есть: текст идёт в журнал операции."""
    record = RecordStore(FIXTURES).find(["policy", "refresh"], variant="exit0")
    assert record is not None
    store = tmp_path / "records"
    store.mkdir()
    (store / "policy-refresh.json").write_text(
        json.dumps(
            {
                "tool": "sbx",
                "version": "v0.57.0",
                "args": ["policy", "refresh"],
                "exitCode": 0,
                "durationMs": 800,
                "stdout": REFRESH_OK,
                "stderr": "",
                "recordedAt": "2026-12-20T10:00:00Z",
                "redactions": [],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    fake = FakeSbx(RecordStore(store))
    assert fake.policy_refresh() == REFRESH_OK


def test_synthetic_outcome_variants_are_stored() -> None:
    """Варианты исхода команд смены режима и применения лежат под своими именами."""
    store = RecordStore(FIXTURES)
    refresh_ok = store.find(["policy", "refresh"], variant="exit0")
    assert refresh_ok is not None and refresh_ok.exit_code == 0
    refresh_fail = store.find(["policy", "refresh"], variant="exit1")
    assert refresh_fail is not None and refresh_fail.exit_code == 1

    reset_ok = store.find(["policy", "reset", "--force"], variant="exit0")
    assert reset_ok is not None and "Removing local policy rules" in reset_ok.stdout
    reset_fail = store.find(["policy", "reset", "--force"], variant="exit1")
    assert reset_fail is not None and reset_fail.exit_code == 1

    init_ok = store.find(["policy", "init", "deny-all"], variant="exit0")
    assert init_ok is not None and init_ok.exit_code == 0
    init_fail = store.find(["policy", "init", "deny-all"], variant="exit1")
    assert init_fail is not None
    # Камень 61: init поверх инициализированной политики отказывает.
    assert "already initialized" in init_fail.stderr
