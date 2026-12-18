"""Параметры повтора без секретов: создание песочницы не сохраняет переменные (T-3.10.4)."""

from __future__ import annotations

from pathlib import Path
from typing import Any, cast

from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus
from sbx_studio.sandboxes.service import SandboxService
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized
from sbx_studio.store.settings import SettingsStore

SECRET = "op-params-secret-token-987654321"


async def test_sandbox_create_env_secret_not_in_history_or_operation_params(
    tmp_path: Path,
) -> None:
    """Значение переменной окружения не попадает ни в снимок истории, ни в `params`."""
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
    )
    service = SandboxService(
        client=cast(Any, object()),
        engine=engine,
        settings=SettingsStore(tmp_path / "settings.json"),
    )

    operation = service.submit_create("demo", env={"TOKEN": SECRET})
    await engine.wait_terminal(operation.id)

    raw_history = (tmp_path / "history" / "operations.jsonl").read_text("utf-8")
    assert SECRET not in raw_history
    assert operation.params is None

    operations = engine.list()
    assert [item.id for item in operations] == [operation.id]
    assert all(item.params is None for item in operations)

    restored = engine.history.read_all()
    assert [item.id for item in restored] == [operation.id]
    assert all(item.params is None for item in restored)


async def test_operation_params_scrubbed_in_history_and_log(tmp_path: Path) -> None:
    """Секрет в `params` операции не попадает в историю и журнал (NFR-OBS-03)."""
    scrubber = SecretScrubber()
    assert scrubber.register(SECRET)
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path, scrubber=scrubber),
        scrubber,
    )

    async def handler(ctx: OperationContext) -> None:
        await ctx.log(f"working with {SECRET}")
        ctx.step("work", Localized(code="op.step.work"))
        ctx.progress(done=1, total=1)

    operation = engine.submit(
        handler,
        type="store.check",
        title=Localized(code="op.title.store", params={"store": "a"}),
        params={"value": SECRET, "nested": {"items": [SECRET, 2, True, None]}},
    )
    final = await engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.SUCCEEDED

    raw_history = (tmp_path / "history" / "operations.jsonl").read_text("utf-8")
    assert SECRET not in raw_history
    assert "***" in raw_history
    restored = engine.history.read_all()
    assert [item.id for item in restored] == [operation.id]
    assert restored[0].params == {
        "value": "***",
        "nested": {"items": ["***", 2, True, None]},
    }

    raw_log = (tmp_path / "logs" / "operations" / f"{operation.id}.log").read_text("utf-8")
    assert SECRET not in raw_log
    assert "***" in raw_log
