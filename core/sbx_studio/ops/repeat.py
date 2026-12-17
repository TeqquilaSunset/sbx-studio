"""Повтор операции: реестр повторщиков по типу и проверка подтверждения (T-3.10.4).

Повторщик получает сохранённые в операции `params` и подаёт новую операцию
тем же методом службы. Операции без `params` и типы вне реестра не повторяются;
удаление песочницы требует подтверждения именем (`confirm_name`). Синхронные
службы возвращают операцию сразу, асинхронные (рендер, сборка) — ожидаемую:
вызывающий маршрут дожидается её.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable

from sbx_studio.ops.models import Operation
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Params

type Repeater = Callable[[Params], Operation | Awaitable[Operation]]
type RepeatResult = Operation | Awaitable[Operation]


class RepeatRegistry:
    """Реестр повторщиков операций по типу; собирается корнем композиции."""

    def __init__(self) -> None:
        self._repeaters: dict[str, Repeater] = {}

    def register(self, op_type: str, repeater: Repeater) -> None:
        """Регистрирует повторщик типа; повторная регистрация заменяет прежний."""
        self._repeaters[op_type] = repeater

    def has(self, op_type: str) -> bool:
        return op_type in self._repeaters

    def repeat(self, operation: Operation, *, confirm_name: str | None = None) -> RepeatResult:
        """Создаёт операцию того же типа с сохранёнными параметрами (FR-OPS-05)."""
        repeater = self._repeaters.get(operation.type)
        if operation.params is None or repeater is None:
            raise CodeError(
                ErrorBody(
                    code="operation.not_repeatable",
                    params={"type": operation.type},
                    hints=["operation.hint.not_repeatable"],
                )
            )
        if operation.type == "sandbox.remove" and confirm_name != operation.object:
            raise CodeError(
                ErrorBody(
                    code="operation.repeat_confirm_required",
                    params={"name": operation.object},
                )
            )
        return repeater(operation.params)
