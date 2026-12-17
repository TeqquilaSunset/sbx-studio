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
from sbx_studio.distribution.passport import (
    checksum_path_for,
    parse_tar_name,
    passport_path_for,
    read_checksum,
    read_passport,
    write_checksum,
    write_passport,
)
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
        moved: list[tuple[Path, Path]] = []
        for tar_path in sorted(folder.glob("*.tar"), key=lambda item: item.name):
            passport_file = passport_path_for(tar_path)
            passport = read_passport(passport_file)
            parsed = parse_tar_name(tar_path.name)
            if passport is not None and passport.image and passport.version:
                image_name, version = passport.image, passport.version
            elif parsed is not None:
                image_name, version = parsed
            else:
                continue
            if image_name != old_id:
                continue
            target = folder / f"{new_id}-{version}.tar"
            if target == tar_path:
                continue
            if target.exists():
                raise FileExistsError(str(target))
            tar_path.rename(target)
            checksum_file = checksum_path_for(tar_path)
            if checksum_file.is_file():
                digest = read_checksum(checksum_file)
                target_checksum = checksum_path_for(target)
                if digest is not None:
                    write_checksum(target_checksum, digest, target.name)
                    checksum_file.unlink(missing_ok=True)
                else:
                    checksum_file.rename(target_checksum)
            if passport_file.is_file():
                target_passport = passport_path_for(target)
                if passport is not None:
                    updated = passport.model_copy(update={"image": new_id, "tar": target.name})
                    write_passport(target_passport, updated, scrubber=state.scrubber)
                    passport_file.unlink(missing_ok=True)
                else:
                    passport_file.rename(target_passport)
            moved.append((tar_path, target))
        return moved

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
    )
    return ImageActionsPart(actions=actions, router=build_image_actions_router(actions))


__all__ = ["ImageActionsPart", "build_image_actions_part"]
