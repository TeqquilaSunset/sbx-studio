"""Переименование таров образа в каталоге раздачи (T-3.9.3).

Переносит тары ``<старое>-<версия>.tar`` вместе с файлом суммы и паспортом:
сумма переписывается под новое имя файла, паспорт получает новое имя образа
и тара. Конфликт с существующим таром — ``FileExistsError``.
"""

from __future__ import annotations

from pathlib import Path

from sbx_studio.distribution.passport import (
    checksum_path_for,
    parse_tar_name,
    passport_path_for,
    read_checksum,
    read_passport,
    write_checksum,
    write_passport,
)
from sbx_studio.shared.scrubber import SecretScrubber


def rename_tars_for_image(
    folder: Path,
    old_id: str,
    new_id: str,
    *,
    scrubber: SecretScrubber,
) -> list[tuple[Path, Path]]:
    """Переименовать тары образа ``old_id`` в ``new_id`` в каталоге ``folder``.

    Возвращает пары ``(старый путь, новый путь)``. Каталога нет — пустой список.
    Имя образа и версия берутся из паспорта, иначе из имени файла тара.
    """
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
                write_passport(target_passport, updated, scrubber=scrubber)
                passport_file.unlink(missing_ok=True)
            else:
                passport_file.rename(target_passport)
        moved.append((tar_path, target))
    return moved


__all__ = ["rename_tars_for_image"]
