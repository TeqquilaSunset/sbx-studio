"""Сборка реестра повтора в корне композиции: повторщики зовут те же методы служб (T-3.10.4)."""

from __future__ import annotations

import inspect
from types import SimpleNamespace
from typing import Any, cast

from sbx_studio.app.composition import _build_repeat_registry
from sbx_studio.ops.models import Operation, OperationStatus, new_operation_id
from sbx_studio.ops.repeat import RepeatRegistry
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.text import Localized


def _operation(op_type: str, params: dict[str, Any], *, obj: str | None = None) -> Operation:
    now = utcnow()
    return Operation(
        id=new_operation_id(),
        type=op_type,
        status=OperationStatus.SUCCEEDED,
        title=Localized(code="op.title"),
        object=obj,
        params=params,
        created_at=now,
        started_at=now,
        finished_at=now,
    )


class Calls:
    """Журнал вызовов методов-заглушек служб."""

    def __init__(self) -> None:
        self.items: list[tuple[str, tuple[Any, ...], dict[str, Any]]] = []

    def sync(self, name: str) -> Any:
        def call(*args: Any, **kwargs: Any) -> Operation:
            self.items.append((name, args, kwargs))
            return _operation("image.render", {})

        return call

    def async_(self, name: str) -> Any:
        async def call(*args: Any, **kwargs: Any) -> Operation:
            self.items.append((name, args, kwargs))
            return _operation("image.render", {})

        return call


async def _resolve(result: Any) -> Operation:
    if inspect.isawaitable(result):
        result = await result
    return cast(Operation, result)


async def test_repeat_publish_ignores_stored_replace_and_confirmation() -> None:
    calls = Calls()
    distribution = SimpleNamespace(submit_publish=calls.sync("distribution.submit_publish"))
    empty = SimpleNamespace()
    registry = _build_repeat_registry(
        render=cast(Any, empty),
        pipeline=cast(Any, empty),
        distribution=cast(Any, distribution),
        sandboxes=cast(Any, empty),
        launch=cast(Any, empty),
        certificates=cast(Any, empty),
    )
    # Запись старого формата могла хранить replace и confirmed_tag — повтор их не применяет.
    legacy = {
        "names": ["demo-1.0.0.tar"],
        "repository": "owner/repo",
        "tag": "v1.0.0",
        "title": "",
        "notes": "",
        "replace": True,
        "confirmed_tag": "v1.0.0",
    }
    result = await _resolve(registry.repeat(_operation("dist.publish", legacy)))

    assert result.type == "image.render"
    assert calls.items == [
        (
            "distribution.submit_publish",
            (),
            {
                "names": ["demo-1.0.0.tar"],
                "repository": "owner/repo",
                "tag": "v1.0.0",
                "title": "",
                "notes": "",
                "replace": False,
                "confirmed_tag": None,
            },
        )
    ]


async def test_composition_repeaters_call_service_methods_with_same_arguments() -> None:
    calls = Calls()
    render = SimpleNamespace(
        submit_render=calls.async_("render.submit_render"),
        submit_validate=calls.async_("render.submit_validate"),
        submit_library_check=calls.async_("render.submit_library_check"),
    )
    pipeline = SimpleNamespace(submit_build=calls.async_("pipeline.submit_build"))
    distribution = SimpleNamespace(
        submit_export=calls.sync("distribution.submit_export"),
        submit_import=calls.sync("distribution.submit_import"),
        submit_remove=calls.sync("distribution.submit_remove"),
        submit_copy=calls.sync("distribution.submit_copy"),
        submit_publish=calls.sync("distribution.submit_publish"),
    )
    sandboxes = SimpleNamespace(
        submit_start=calls.sync("sandboxes.submit_start"),
        submit_stop=calls.sync("sandboxes.submit_stop"),
        submit_remove=calls.sync("sandboxes.submit_remove"),
    )
    launch = SimpleNamespace(submit=calls.sync("launch.submit"))
    certificates = SimpleNamespace(submit_tls_check=calls.sync("certificates.submit_tls_check"))

    registry = _build_repeat_registry(
        render=cast(Any, render),
        pipeline=cast(Any, pipeline),
        distribution=cast(Any, distribution),
        sandboxes=cast(Any, sandboxes),
        launch=cast(Any, launch),
        certificates=cast(Any, certificates),
    )
    assert isinstance(registry, RepeatRegistry)
    assert registry.has("sandbox.create") is False
    assert registry.has("store.publish") is False
    assert registry.has("store.fetch") is False
    assert registry.has("dist.push") is False

    cases: list[tuple[str, dict[str, Any], str | None, str | None]] = [
        ("image.render", {"name": "demo"}, None, None),
        ("image.validate", {"name": "demo"}, None, None),
        (
            "image.build",
            {"name": "demo", "template": False, "tool_overrides": {"opencode": "1.2.3"}},
            None,
            None,
        ),
        ("image.export", {"name": "demo"}, None, None),
        ("template.load", {"path": "C:/tmp/demo.tar"}, None, None),
        ("template.remove", {"reference": "docker.io/library/demo:1.0"}, None, None),
        (
            "dist.copy",
            {"name": "demo-1.0.0.tar", "destination": "C:/dist", "confirmed": True},
            None,
            None,
        ),
        (
            "dist.publish",
            {
                "names": ["demo-1.0.0.tar", "other-2.0.0.tar"],
                "repository": "owner/repo",
                "tag": "v1.0.0",
                "title": "Demo",
                "notes": "Notes",
            },
            None,
            None,
        ),
        ("sandbox.start", {"name": "demo"}, None, None),
        ("sandbox.stop", {"name": "demo", "restart": True}, None, None),
        ("sandbox.remove", {"name": "demo", "force": True}, "demo", "demo"),
        ("profile.launch", {"profile_id": "prof-1"}, None, None),
        ("cert.tls_check", {"sandbox": "demo", "provider_name": "provider"}, None, None),
        ("library.check", {}, None, None),
    ]
    for op_type, params, obj, confirm in cases:
        await _resolve(registry.repeat(_operation(op_type, params, obj=obj), confirm_name=confirm))

    assert calls.items == [
        ("render.submit_render", ("demo",), {}),
        ("render.submit_validate", ("demo",), {}),
        (
            "pipeline.submit_build",
            ("demo",),
            {"template": False, "tool_overrides": {"opencode": "1.2.3"}},
        ),
        ("distribution.submit_export", ("demo",), {}),
        ("distribution.submit_import", ("C:/tmp/demo.tar",), {}),
        ("distribution.submit_remove", ("docker.io/library/demo:1.0",), {}),
        (
            "distribution.submit_copy",
            ("demo-1.0.0.tar", "C:/dist"),
            {"confirmed": True},
        ),
        (
            "distribution.submit_publish",
            (),
            {
                "names": ["demo-1.0.0.tar", "other-2.0.0.tar"],
                "repository": "owner/repo",
                "tag": "v1.0.0",
                "title": "Demo",
                "notes": "Notes",
                "replace": False,
                "confirmed_tag": None,
            },
        ),
        ("sandboxes.submit_start", ("demo",), {}),
        ("sandboxes.submit_stop", ("demo",), {"restart": True}),
        ("sandboxes.submit_remove", ("demo",), {"confirm_name": "demo", "force": True}),
        ("launch.submit", ("prof-1",), {}),
        ("certificates.submit_tls_check", ("demo", "provider"), {}),
        ("render.submit_library_check", (), {}),
    ]
