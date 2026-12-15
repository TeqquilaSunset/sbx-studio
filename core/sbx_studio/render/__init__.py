"""Рендер: описание образа в каталог кита — чистая функция (10.8).

Точка входа для остальных модулей: `render_image` и `RenderResult`.
Запись на диск, операции и API — в подмодулях; чистая функция диска не касается.
"""

from sbx_studio.render.render import (
    KIT_CHECKS_NAME,
    KIT_DESCRIPTOR_NAME,
    KIT_DOCKERFILE_NAME,
    KIT_INSTRUCTIONS_NAME,
    RENDER_MANIFEST_NAME,
    RenderResult,
    render_image,
)
from sbx_studio.render.validate import validate_kit

__all__ = [
    "KIT_CHECKS_NAME",
    "KIT_DESCRIPTOR_NAME",
    "KIT_DOCKERFILE_NAME",
    "KIT_INSTRUCTIONS_NAME",
    "RENDER_MANIFEST_NAME",
    "RenderResult",
    "render_image",
    "validate_kit",
]
