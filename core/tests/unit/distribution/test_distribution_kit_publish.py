"""Подача публикации кита v3 из службы раздачи (T-3.1.10)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from sbx_studio.distribution.service import DistributionService
from sbx_studio.ops.models import Operation, OperationStatus, new_operation_id
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.text import Localized

from .fakes import make_engine, make_library


def _operation() -> Operation:
    now = utcnow()
    return Operation(
        id=new_operation_id(),
        type="dist.push",
        status=OperationStatus.QUEUED,
        title=Localized(code="op.dist.push"),
        object="corp",
        created_at=now,
    )


def _service(tmp_path: Path, publisher: Any = None) -> tuple[DistributionService, Any]:
    engine = make_engine(tmp_path)
    service = DistributionService(
        engine=engine,
        client=None,
        library=make_library(tmp_path),
        scrubber=engine.scrubber,
        publish_kit=publisher,
    )
    return service, engine


async def test_submit_publish_kit_delegates_arguments_to_publisher(tmp_path: Path) -> None:
    calls: list[dict[str, Any]] = []
    expected = _operation()

    async def publisher(
        image_id: str,
        store_id: str,
        *,
        replace: bool = False,
        confirmed_tag: str | None = None,
    ) -> Operation:
        calls.append(
            {
                "image_id": image_id,
                "store_id": store_id,
                "replace": replace,
                "confirmed_tag": confirmed_tag,
            }
        )
        return expected

    service, _engine = _service(tmp_path, publisher)

    operation = await service.submit_publish_kit(
        "dotnet10", "corp", replace=True, confirmed_tag="1.0.0"
    )

    assert operation is expected
    assert calls == [
        {
            "image_id": "dotnet10",
            "store_id": "corp",
            "replace": True,
            "confirmed_tag": "1.0.0",
        }
    ]


async def test_submit_publish_kit_without_publisher_is_503_code(tmp_path: Path) -> None:
    service, _engine = _service(tmp_path)

    with pytest.raises(CodeError) as caught:
        await service.submit_publish_kit("dotnet10", "corp")

    assert caught.value.body.code == "builder.docker_missing"
    assert caught.value.body.hints == ["builder.hint.install_docker"]
