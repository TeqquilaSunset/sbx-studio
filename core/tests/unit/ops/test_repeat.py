"""Тесты реестра повтора операций: успех, незарегистрированный тип, подтверждение (T-3.10.4)."""

from __future__ import annotations

import pytest

from sbx_studio.ops.models import Operation, OperationStatus
from sbx_studio.ops.repeat import RepeatRegistry
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.text import Localized, Params


def _operation(
    op_type: str,
    *,
    params: Params | None = None,
    obj: str | None = None,
    op_id: str = "op_old",
) -> Operation:
    return Operation(
        id=op_id,
        type=op_type,
        status=OperationStatus.SUCCEEDED,
        title=Localized(code="op.title"),
        object=obj,
        params=params,
        created_at=utcnow(),
        started_at=utcnow(),
        finished_at=utcnow(),
    )


def test_registered_type_repeats_with_saved_params() -> None:
    registry = RepeatRegistry()
    received: list[Params] = []
    repeated = _operation("image.render", params={"name": "demo"}, op_id="op_new")

    def repeat(params: Params) -> Operation:
        received.append(params)
        return repeated

    registry.register("image.render", repeat)

    result = registry.repeat(_operation("image.render", params={"name": "demo"}))

    assert result is repeated
    assert received == [{"name": "demo"}]
    assert registry.has("image.render") is True
    assert registry.has("image.build") is False


def test_operation_without_params_is_not_repeatable() -> None:
    registry = RepeatRegistry()
    registry.register("image.render", lambda params: _operation("image.render", params=params))

    with pytest.raises(CodeError) as raised:
        registry.repeat(_operation("image.render", params=None))

    body = raised.value.body
    assert body.code == "operation.not_repeatable"
    assert body.params == {"type": "image.render"}
    assert body.hints == ["operation.hint.not_repeatable"]


def test_sandbox_create_without_params_is_not_repeatable() -> None:
    registry = RepeatRegistry()

    with pytest.raises(CodeError) as raised:
        registry.repeat(_operation("sandbox.create", params=None))

    body = raised.value.body
    assert body.code == "operation.not_repeatable"
    assert body.params == {"type": "sandbox.create"}
    assert body.hints == ["operation.hint.not_repeatable"]


def test_unregistered_type_is_not_repeatable() -> None:
    registry = RepeatRegistry()

    with pytest.raises(CodeError) as raised:
        registry.repeat(_operation("state.restore", params={}))

    body = raised.value.body
    assert body.code == "operation.not_repeatable"
    assert body.params == {"type": "state.restore"}
    assert body.hints == ["operation.hint.not_repeatable"]


def test_sandbox_remove_requires_matching_confirm_name() -> None:
    registry = RepeatRegistry()
    received: list[Params] = []
    repeated = _operation("sandbox.remove", params={"name": "demo", "force": False}, op_id="op_new")

    def repeat(params: Params) -> Operation:
        received.append(params)
        return repeated

    registry.register("sandbox.remove", repeat)
    operation = _operation("sandbox.remove", params={"name": "demo", "force": False}, obj="demo")

    with pytest.raises(CodeError) as missing:
        registry.repeat(operation)
    assert missing.value.body.code == "operation.repeat_confirm_required"
    assert missing.value.body.params == {"name": "demo"}

    with pytest.raises(CodeError) as wrong:
        registry.repeat(operation, confirm_name="other")
    assert wrong.value.body.code == "operation.repeat_confirm_required"
    assert received == []

    result = registry.repeat(operation, confirm_name="demo")
    assert result is repeated
    assert received == [{"name": "demo", "force": False}]
