"""Часть композиции «Действия с образом» (T-3.9.2…5): служба и адаптеры ссылок.

Собирает `ImageActions` и роутер состояния образов. Зависимости от других
пакетов передаются вызываемыми объектами: хеши состава — из рендера, отчёт —
из конвейера, песочницы и шаблоны — из раздачи, профили и тары — адаптерами
здесь же (на `ProfileStore` и каталоге таров текущей библиотеки).
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from fastapi import APIRouter

from sbx_studio.api.image_actions import build_image_actions_router
from sbx_studio.app.state import AppState
from sbx_studio.distribution.rename import rename_tars_for_image
from sbx_studio.distribution.service import DistributionService
from sbx_studio.library.image_actions import ImageActions
from sbx_studio.library.service import LibraryService
from sbx_studio.pipeline.ports import RenderPort
from sbx_studio.pipeline.service import PipelineService
from sbx_studio.profiles.models import Profile
from sbx_studio.profiles.store import ProfileStore


@dataclass
class ImageActionsPart:
    """Служба действий с образом и её роутер состояния для корня композиции."""

    actions: ImageActions
    router: APIRouter


def build_image_actions_part(
    state: AppState,
    *,
    library: LibraryService,
    render: RenderPort,
    pipeline: PipelineService,
    distribution: DistributionService,
) -> ImageActionsPart:
    """Собирает службу действий с образом и роутер состояния."""
    profiles = ProfileStore(state.config.data_dir)

    def profiles_of_current_library() -> list[Profile]:
        current_id = library.current().id
        return [
            profile
            for profile in profiles.list()
            if not profile.library or profile.library == current_id
        ]

    def profiles_using(image_id: str) -> list[str]:
        return [
            profile.id for profile in profiles_of_current_library() if profile.image == image_id
        ]

    def rename_profile_image(old_id: str, new_id: str) -> int:
        changed = 0
        for profile in profiles_of_current_library():
            if profile.image != old_id:
                continue
            profiles.update(profile.model_copy(update={"image": new_id}))
            changed += 1
        return changed

    def rename_tars(old_id: str, new_id: str) -> list[tuple[Path, Path]]:
        folder = distribution.dist_dir()
        if not folder.is_dir():
            return []
        return rename_tars_for_image(folder, old_id, new_id, scrubber=state.scrubber)

    actions = ImageActions(
        library,
        current_inputs=render.source_inputs,
        report_reader=pipeline.report,
        profiles_using=profiles_using,
        sandboxes_using=distribution.sandboxes_using_image,
        templates_using=distribution.templates_using_image,
        dist_dir=distribution.dist_dir,
        rename_profile_image=rename_profile_image,
        rename_tars=rename_tars,
        batch_references=distribution.references_for_images,
    )
    return ImageActionsPart(actions=actions, router=build_image_actions_router(actions))


__all__ = ["ImageActionsPart", "build_image_actions_part"]
