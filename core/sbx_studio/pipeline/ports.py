"""Порты конвейера сборки: сборщик buildx и служба рендера (стыки 10.2).

`BuilderPort` структурно удовлетворяет `platform.builder.BuilderManager`, а
`RenderPort` — шлюз рендера из корня композиции (`app.composition.RenderGateway`).
Реализации подставляет композиция; тесты — свои заглушки.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Protocol

from sbx_studio.library.models import Image
from sbx_studio.ops.engine import OperationContext
from sbx_studio.platform.builder import BuilderState
from sbx_studio.platform.processes import OutputCallback
from sbx_studio.render.sources import SourceInputs
from sbx_studio.shared.problems import Issue

__all__ = ["BuilderPort", "RenderPort"]


class BuilderPort(Protocol):
    """Собственный сборщик buildx приложения: поднять, выбрать окружение, собрать кит."""

    def ensure(self, *, on_output: OutputCallback | None = None) -> BuilderState: ...

    def builder_env(self) -> dict[str, str]: ...

    def build_kit_oci(
        self,
        kit_dir: Path,
        tag: str,
        dest: Path,
        *,
        on_output: OutputCallback | None = None,
        is_cancelled: Callable[[], bool] | None = None,
    ) -> Path: ...


class RenderPort(Protocol):
    """Поверхность рендера, нужная конвейеру сборки."""

    def ensure_image(self, name: str) -> Image: ...

    def kit_dir(self, name: str) -> Path: ...

    def asset_ready(self, name: str, target: str, digest: str, algorithm: str) -> bool:
        """Загрузка не потребуется: ассет в ките с нужным хешем или в кэше хоста."""
        ...

    def validate_image(self, name: str) -> list[Issue]: ...

    def source_inputs(self, name: str) -> SourceInputs: ...

    def validate_tool_overrides(self, name: str, overrides: Mapping[str, str]) -> None: ...

    async def run_in_operation(
        self,
        ctx: OperationContext,
        name: str,
        *,
        tool_overrides: Mapping[str, str] | None = None,
    ) -> None: ...
