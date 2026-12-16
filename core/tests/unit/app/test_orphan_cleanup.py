"""После старта ядра сборочные песочницы прерванных операций убираются в фоне (10.6.6)."""

from __future__ import annotations

from sbx_studio.app.composition import _remove_orphan_build_sandboxes
from sbx_studio.ops.models import OperationStatus


class _Engine:
    def __init__(self) -> None:
        self.calls: list[tuple[int, object]] = []

    def list(self, limit: int = 50, status: object = None) -> list[str]:
        self.calls.append((limit, status))
        return ["op-1", "op-2"]


class _Service:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.calls: list[list[str]] = []

    def remove_orphan_build_sandboxes(self, operations: list[str]) -> list[str]:
        self.calls.append(list(operations))
        if self.error is not None:
            raise self.error
        return []


async def test_cleanup_passes_interrupted_operations_to_pipeline() -> None:
    engine, service = _Engine(), _Service()

    await _remove_orphan_build_sandboxes(engine, service)  # type: ignore[arg-type]

    assert engine.calls == [(500, OperationStatus.INTERRUPTED)]
    assert service.calls == [["op-1", "op-2"]]


async def test_cleanup_failure_does_not_escape() -> None:
    service = _Service(error=RuntimeError("sbx is gone"))

    await _remove_orphan_build_sandboxes(_Engine(), service)  # type: ignore[arg-type]
