"""Сборочные песочницы операций сборки, прерванных перезапуском ядра (10.6.6).

Ручная матрица выпуска (строка 13) нашла: после жёсткого завершения ядра во
время сборки песочница ``sbxstudio-build-…`` остаётся в ``sbx`` — обработчик не
успевает её убрать. При старте ядра такие песочницы убираются в фоне.
"""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

from sbx_studio.ops.history import RESTART_ERROR_CODE
from sbx_studio.ops.models import Operation, OperationStatus
from sbx_studio.pipeline.service import PipelineService
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import ErrorBody, Issue
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized

from .fakes import FakeRender, StubClient, as_client, make_engine

OP_ID = "op_abcdef0123456789"
ORPHAN = "sbxstudio-build-demo-456789"


class RemoveByNameClient(StubClient):
    """Заглушка, у которой исход удаления зависит от имени песочницы."""

    def __init__(self, failures: dict[str, Exception] | None = None) -> None:
        super().__init__()
        self.failures = failures or {}

    def remove_sandbox(self, name: str, *, on_output: object = None) -> None:
        del on_output
        self.remove_calls.append(name)
        if name in self.failures:
            raise self.failures[name]


def operation(
    *,
    type_: str = "image.build",
    code: str = RESTART_ERROR_CODE,
    object_: str | None = "demo",
) -> Operation:
    return Operation(
        id=OP_ID,
        type=type_,
        status=OperationStatus.INTERRUPTED,
        title=Localized(code="op.image.build"),
        object=object_,
        created_at=datetime(2026, 12, 17, tzinfo=UTC),
        error=ErrorBody(code=code) if code else None,
    )


def make_service(tmp_path: Path, client: object | None, *, demo: bool = False) -> PipelineService:
    return PipelineService(
        engine=make_engine(tmp_path),
        render=FakeRender(tmp_path / "studio"),
        client=as_client(client) if client is not None else None,  # type: ignore[arg-type]
        builder=None,
        scrubber=SecretScrubber(),
        demo=demo,
    )


def test_removes_sandbox_of_build_interrupted_by_restart(tmp_path: Path) -> None:
    client = RemoveByNameClient()
    service = make_service(tmp_path, client)

    removed = service.remove_orphan_build_sandboxes([operation()])

    assert removed == [ORPHAN]
    assert client.remove_calls == [ORPHAN]


def test_skips_other_operations_and_causes(tmp_path: Path) -> None:
    client = RemoveByNameClient()
    service = make_service(tmp_path, client)

    removed = service.remove_orphan_build_sandboxes(
        [
            operation(type_="image.render"),
            operation(code="pipeline.checks_failed"),
            operation(code=""),
            operation(object_=None),
        ]
    )

    assert removed == []
    assert client.remove_calls == []


def test_missing_sandbox_is_not_an_error(tmp_path: Path) -> None:
    client = RemoveByNameClient(
        {
            ORPHAN: SbxError("sbx.command_failed", {"exitCode": 1}, "rm failed"),
        }
    )
    service = make_service(tmp_path, client)

    removed = service.remove_orphan_build_sandboxes([operation()])

    assert removed == []
    assert client.remove_calls == [ORPHAN]


def test_not_found_detail_is_tolerated(tmp_path: Path) -> None:
    """Подробность «песочницы нет» каталог ошибок CLI добавляет к коду команды."""
    error = SbxError("sbx.command_failed", {"exitCode": 1}, "Error: sandbox not found")
    error.body.details.append(Issue(code="cli.sandbox_not_found.cause"))
    client = RemoveByNameClient({ORPHAN: error})
    service = make_service(tmp_path, client)

    assert service.remove_orphan_build_sandboxes([operation()]) == []


def test_without_client_or_in_demo_nothing_is_removed(tmp_path: Path) -> None:
    assert make_service(tmp_path, None).remove_orphan_build_sandboxes([operation()]) == []
    client = RemoveByNameClient()
    assert (
        make_service(tmp_path, client, demo=True).remove_orphan_build_sandboxes([operation()]) == []
    )
    assert client.remove_calls == []
