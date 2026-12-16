"""Образ библиотеки, из которого собран шаблон песочницы (FR-PRV-04, FR-CRT-06).

Связь ``inspect`` → шаблон → образ библиотеки: ``info.image`` или digest
сопоставляется со списком шаблонов ``sbx template ls``, затем с образами
текущей библиотеки по имени репозитория и версии.
"""

from __future__ import annotations

from typing import cast

from sbx_studio.distribution.operations import (
    image_template_reference,
    sandbox_uses_template,
    template_uses_image,
)
from sbx_studio.library.models import Image
from sbx_studio.library.service import Library
from sbx_studio.sbx.models import SandboxInfo, TemplateImage
from sbx_studio.shared.problems import CodeError


def library_images(bound: Library) -> list[tuple[str, Image]]:
    """Образы библиотеки с разобранными моделями; битые файлы пропускаются."""
    images: list[tuple[str, Image]] = []
    for summary in bound.list_documents("image"):
        try:
            document = bound.read_document("image", summary.id, check_changes=False)
        except CodeError:
            continue
        images.append((summary.id, cast(Image, document.model)))
    return images


def matching_library_images(
    info: SandboxInfo,
    templates: list[TemplateImage],
    images: list[tuple[str, Image]],
) -> list[tuple[str, Image]]:
    """Образы библиотеки, чей шаблон (или ссылка образа) совпал с песочницей."""
    matched = [template for template in templates if sandbox_uses_template(info, template)]
    result: list[tuple[str, Image]] = []
    for name, image in images:
        by_template = any(
            template_uses_image(template, name, image.version) for template in matched
        )
        exact = image_template_reference(name, image.version)
        if not by_template and info.image not in (
            exact,
            f"docker.io/library/{name}:{image.version}",
        ):
            continue
        result.append((name, image))
    return result


__all__ = ["library_images", "matching_library_images"]
