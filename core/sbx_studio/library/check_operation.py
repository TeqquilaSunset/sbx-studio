"""Операция `library.check`: проверка библиотеки с шагами и журналом (T-1.6.5, FR-LIB-05).

Обработчик живёт в службе библиотеки (10.2, правило 5): двигатель знает только
шаги и журнал, содержание проверки — здесь. Подача — `submit_library_check`;
вызывается на цикле событий (двигатель ставит задачу через свой цикл), ошибки
службы дают `failed` с телом `CodeError`.
"""

from __future__ import annotations

import asyncio

from pydantic import JsonValue

from sbx_studio.library.service import LibraryService
from sbx_studio.library.validate import WARNING_CODES
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.models import LogLevel, Operation, StepStatus
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue
from sbx_studio.shared.text import Localized, Params

LIBRARY_CHECK_TYPE = "library.check"


async def _run(service: LibraryService, ctx: OperationContext) -> None:
    """Обработчик: найти библиотеку, проверить, перечислить проблемы в журнале."""
    ctx.step("collect", Localized(code="op.step.library_check.collect"))
    library = service.current()
    ctx.step(
        "collect",
        Localized(code="op.step.library_check.collect"),
        StepStatus.SUCCEEDED,
    )
    ctx.step("validate", Localized(code="op.step.library_check.validate"))
    result = await asyncio.to_thread(library.validate)
    ctx.step(
        "validate",
        Localized(code="op.step.library_check.validate"),
        StepStatus.SUCCEEDED,
    )

    for issue in result.issues:
        level = LogLevel.WARNING if issue.code in WARNING_CODES else LogLevel.ERROR
        await ctx.log(_format_issue(issue), level)

    count = len(result.issues)
    # Итог в журнале всегда: успешная проверка тоже оставляет строку (10.6.4).
    await ctx.log(f"library check: ok={str(result.ok).lower()}, issues={count}", LogLevel.INFO)
    detail: Params = {"issues": count}
    ctx.step(
        "report",
        Localized(code="op.step.library_check.report", params={"issues": count}),
        StepStatus.SUCCEEDED,
        detail=detail,
    )
    if not result.ok:
        raise CodeError(ErrorBody(code="library.validation_failed", details=list(result.issues)))


def submit_library_check(engine: OperationEngine, service: LibraryService) -> Operation:
    """Ставит проверку текущей библиотеки в очередь; очередь — своя на библиотеку."""
    info = next((item for item in service.list_libraries() if item.is_current), None)
    object_id: JsonValue | None = info.id if info is not None else None
    return engine.submit(
        lambda ctx: _run(service, ctx),
        type=LIBRARY_CHECK_TYPE,
        title=Localized(code="op.title.library_check"),
        object=object_id if isinstance(object_id, str) else None,
    )


def _format_issue(issue: Issue) -> str:
    """Строка журнала о проблеме: файл, позиция, код (технический текст)."""
    position = f"{issue.line}:{issue.column}" if issue.line is not None else "-"
    where = issue.file or "-"
    return f"{where}:{position}: {issue.code}"
