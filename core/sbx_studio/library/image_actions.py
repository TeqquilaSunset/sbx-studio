"""Действия с образом: состояние, дублирование, переименование, удаление.

Модуль пакета библиотеки (T-3.9.2…T-3.9.5, FR-IMG-16, FR-IMG-17). Зависимости
от других пакетов вводятся через конструктор вызываемыми объектами: ссылки
профилей, песочниц и шаблонов, текущие хеши состава, чтение отчёта, каталог
таров и обновление профилей/таров при переименовании. Собирает их корень
композиции (`app/image_actions_part.py`).

Коды ошибок: `render.image_not_found`, `image.name_invalid`,
`image.already_exists`, `image.rename_failed`, `image.in_use`,
`image.delete_failed`.
"""

from __future__ import annotations

import json
import logging
import re
import shutil
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any, cast

from sbx_studio.library.models import IMAGE_NAME_PATTERN, IMAGE_VERSION_PATTERN, Image
from sbx_studio.library.service import Library, LibraryDocument, LibraryService
from sbx_studio.pipeline.models import BuildReport
from sbx_studio.render.sources import SourceInputs
from sbx_studio.shared.models import CamelModel, format_utc
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue

_logger = logging.getLogger(__name__)

#: Каталог генерируемых файлов образа внутри `.studio` библиотеки.
IMAGES_DIRNAME = "images"


class ImageReferences(CamelModel):
    """Кто ссылается на образ: профили, песочницы, тары и шаблоны."""

    profiles: list[str]
    sandboxes: list[str]
    tars: list[str]
    templates: list[str]


class ImageState(CamelModel):
    """Состояние образа: сборка, расхождение состава и ссылки (FR-IMG-17)."""

    id: str
    version: str
    built: bool
    outdated: bool
    changed_inputs: list[str]
    last_built_at: str | None
    report: BuildReport | None
    references: ImageReferences


class ImageActions:
    """Состояние и действия образа с проверкой ссылок и откатом переименования."""

    def __init__(
        self,
        library: LibraryService,
        *,
        current_inputs: Callable[[str], SourceInputs],
        report_reader: Callable[[str], BuildReport | None],
        profiles_using: Callable[[str], list[str]],
        sandboxes_using: Callable[[str, str], list[str]],
        templates_using: Callable[[str, str], list[str]],
        dist_dir: Callable[[], Path],
        rename_profile_image: Callable[[str, str], int],
        rename_tars: Callable[[str, str], list[tuple[Path, Path]]],
        batch_references: (
            Callable[
                [Sequence[tuple[str, str]]],
                dict[tuple[str, str], tuple[list[str], list[str]]],
            ]
            | None
        ) = None,
    ) -> None:
        self._library = library
        self._current_inputs = current_inputs
        self._report_reader = report_reader
        self._profiles_using = profiles_using
        self._sandboxes_using = sandboxes_using
        self._templates_using = templates_using
        self._dist_dir = dist_dir
        self._rename_profile_image = rename_profile_image
        self._rename_tars = rename_tars
        self._batch_references = batch_references

    # --- состояние -----------------------------------------------------------

    def divergence(self, image_id: str) -> tuple[bool, list[str]]:
        """Разошёлся ли состав образа с отчётом сборки: (изменён, что изменилось).

        Не собран или в отчёте нет ``sourceInputs`` — ``(False, [])``; текущие хеши
        недоступны — ``(False, [])`` с предупреждением в журнал: нечитаемые входы
        не означают, что образ изменён (T-3.13.26).
        """
        report = self._report_reader(image_id)
        if report is None or report.source_inputs is None:
            return False, []
        try:
            current = self._current_inputs(image_id)
        except Exception as error:
            code = error.body.code if isinstance(error, CodeError) else type(error).__name__
            _logger.warning("source inputs of image %s are unavailable: %s", image_id, code)
            return False, []
        changed = _changed_inputs(report.source_inputs, current)
        return bool(changed), changed

    def state(
        self,
        image_id: str,
        *,
        references: tuple[list[str], list[str]] | None = None,
    ) -> ImageState:
        """Состояние образа: отчёт, расхождение состава и ссылки.

        ``references`` — готовый снимок ``(шаблоны, песочницы)``; при нём
        одиночные запросы ссылок не выполняются.
        """
        library = self._library.current()
        document = _require_image(library, image_id)
        image = cast(Image, document.model)
        report = self._report_reader(image_id)
        outdated, changed_inputs = self.divergence(image_id)
        if references is None:
            templates = sorted(self._templates_using(image_id, image.version))
            sandboxes = sorted(self._sandboxes_using(image_id, image.version))
        else:
            templates = sorted(references[0])
            sandboxes = sorted(references[1])
        refs = ImageReferences(
            profiles=sorted(self._profiles_using(image_id)),
            sandboxes=sandboxes,
            tars=_tars_for_image(self._dist_dir(), image_id),
            templates=templates,
        )
        return ImageState(
            id=image_id,
            version=image.version,
            built=report is not None,
            outdated=outdated,
            changed_inputs=changed_inputs,
            last_built_at=format_utc(report.built_at) if report is not None else None,
            report=report,
            references=refs,
        )

    def states(self) -> list[ImageState]:
        """Состояние всех образов текущей библиотеки."""
        library = self._library.current()
        summaries = library.list_documents("image")
        batch = self._batch_references
        if batch is None:
            return [self.state(summary.id) for summary in summaries]
        pairs: list[tuple[str, str]] = []
        for summary in summaries:
            document = _require_image(library, summary.id)
            pairs.append((summary.id, cast(Image, document.model).version))
        references = batch(pairs)
        return [
            self.state(image_id, references=references.get((image_id, version), ([], [])))
            for image_id, version in pairs
        ]

    # --- дублирование, переименование, удаление -----------------------------

    def duplicate(self, image_id: str, new_id: str, title: str | None = None) -> LibraryDocument:
        """Копия документа образа под новым именем; каталог сборки не копируется.

        Исходник копируется кругом с заменой только указанных полей; если он
        вне круга — пересборкой из модели с предупреждением `library.comments_lost`.
        """
        library = self._library.current()
        source = _require_image(library, image_id)
        _validate_new_id(new_id)
        _ensure_free(library, new_id)
        changes = {"title": title} if title is not None else None
        saved, preserved = library.copy_document("image", source, new_id, changes)
        if not preserved:
            _log_comments_lost(image_id, new_id)
            saved.warnings.append(_comments_lost_warning(new_id))
        return saved

    def rename(self, image_id: str, new_id: str) -> LibraryDocument:
        """Переименование образа: документ, каталог сборки, тары и ссылки профилей.

        Любой сбой после записи нового документа откатывает сделанное и даёт
        `image.rename_failed` (T-3.9.3). Исходник сохраняется кругом; если он вне
        круга — пересборкой из модели с предупреждением `library.comments_lost`.
        """
        library = self._library.current()
        source = _require_image(library, image_id)
        _validate_new_id(new_id)
        _ensure_free(library, new_id)
        _saved, preserved = library.copy_document("image", source, new_id)

        images_dir = library.root / ".studio" / IMAGES_DIRNAME
        old_dir = images_dir / image_id
        new_dir = images_dir / new_id
        new_path = library.root / "images" / f"{new_id}.yaml"
        profiles_touched = False
        dir_moved = False
        tars_touched = False
        try:
            profiles_touched = True
            self._rename_profile_image(image_id, new_id)
            if old_dir.is_dir():
                if new_dir.exists():
                    raise OSError(f"image directory already exists: {new_dir}")
                old_dir.rename(new_dir)
                dir_moved = True
            tars_touched = True
            self._rename_tars(image_id, new_id)
            library.delete_document("image", image_id)
        except Exception as error:
            self._rollback_rename(
                library,
                image_id,
                new_id,
                old_dir,
                new_dir,
                new_path,
                profiles_touched,
                dir_moved,
                tars_touched,
            )
            raise CodeError(
                ErrorBody(
                    code="image.rename_failed",
                    params={"name": image_id, "new": new_id},
                    technical=f"{type(error).__name__}: {error}",
                )
            ) from error
        document = library.read_document("image", new_id)
        if not preserved:
            _log_comments_lost(image_id, new_id)
            document.warnings.append(_comments_lost_warning(new_id))
        return document

    def delete(self, image_id: str, *, confirm_references: bool = False) -> None:
        """Удаление образа: без подтверждения при ссылках профилей или песочниц — отказ.

        ``confirm_references=True`` — подтверждённое удаление (FR-IMG-16): ссылки
        перечислены в подробностях отказа, чтобы интерфейс показал их в подтверждении.
        """
        library = self._library.current()
        document = _require_image(library, image_id)
        image = cast(Image, document.model)
        profiles = sorted(self._profiles_using(image_id))
        sandboxes = sorted(self._sandboxes_using(image_id, image.version))
        if (profiles or sandboxes) and not confirm_references:
            details = [
                Issue(code="image.in_use.profile", params={"name": name}) for name in profiles
            ] + [Issue(code="image.in_use.sandbox", params={"name": name}) for name in sandboxes]
            raise CodeError(
                ErrorBody(
                    code="image.in_use",
                    params={
                        "name": image_id,
                        "profiles": len(profiles),
                        "sandboxes": len(sandboxes),
                    },
                    details=details,
                    hints=["image.hint.in_use"],
                    technical=(
                        f"image {image_id} is referenced by {len(profiles)} profile(s) "
                        f"and {len(sandboxes)} sandbox(es)"
                    ),
                )
            )
        try:
            # Сначала каталог сборки, документ — последним: при сбое каталога
            # образ остаётся в библиотеке целым.
            folder = library.root / ".studio" / IMAGES_DIRNAME / image_id
            if folder.exists():
                shutil.rmtree(folder)
            library.delete_document("image", image_id)
        except Exception as error:
            raise CodeError(
                ErrorBody(
                    code="image.delete_failed",
                    params={"name": image_id},
                    technical=f"{type(error).__name__}: {error}",
                )
            ) from error

    # --- внутреннее ----------------------------------------------------------

    def _rollback_rename(
        self,
        library: Library,
        old_id: str,
        new_id: str,
        old_dir: Path,
        new_dir: Path,
        new_path: Path,
        profiles_touched: bool,
        dir_moved: bool,
        tars_touched: bool,
    ) -> None:
        """Возвращает тары, каталог, ссылки профилей и файл нового образа."""
        steps: list[tuple[str, Callable[[], Any]]] = []
        if tars_touched:
            steps.append(("tars", lambda: self._rename_tars(new_id, old_id)))
        if dir_moved:
            steps.append(("directory", lambda: _move_dir_back(new_dir, old_dir)))
        if profiles_touched:
            steps.append(("profiles", lambda: self._rename_profile_image(new_id, old_id)))
        steps.append(("file", lambda: _remove_new_document(library, new_id, new_path)))
        for what, action in steps:
            try:
                action()
            except Exception as error:
                _logger.warning(
                    "rollback of rename %s -> %s failed at %s: %s: %s",
                    old_id,
                    new_id,
                    what,
                    type(error).__name__,
                    error,
                )


def _image_not_found(name: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="render.image_not_found",
            params={"name": name},
            technical=f"image {name} not found",
        )
    )


def _require_image(library: Library, image_id: str) -> LibraryDocument:
    """Документ образа; неверное имя или отсутствие — `render.image_not_found`."""
    if re.fullmatch(IMAGE_NAME_PATTERN, image_id) is None:
        raise _image_not_found(image_id)
    try:
        return library.read_document("image", image_id)
    except (CodeError, FileNotFoundError, OSError) as error:
        raise _image_not_found(image_id) from error


def _comments_lost_warning(new_id: str) -> Issue:
    """Предупреждение: исходник не прошёл круг, комментарии не сохранены."""
    return Issue(
        file=f"images/{new_id}.yaml",
        code="library.comments_lost",
        params={"name": new_id},
    )


def _log_comments_lost(image_id: str, new_id: str) -> None:
    _logger.warning(
        "image %s does not round-trip; %s is rebuilt from model without comments",
        image_id,
        new_id,
    )


def _validate_new_id(new_id: str) -> None:
    if re.fullmatch(IMAGE_NAME_PATTERN, new_id) is None:
        raise CodeError(ErrorBody(code="image.name_invalid", params={"name": new_id}))


def _ensure_free(library: Library, new_id: str) -> None:
    path = library.root / "images" / f"{new_id}.yaml"
    if path.exists():
        raise CodeError(
            ErrorBody(
                code="image.already_exists",
                params={"name": new_id},
                technical=f"image {new_id} already exists",
            )
        )


def _changed_inputs(previous: SourceInputs, current: SourceInputs) -> list[str]:
    """Что разошлось между составом из отчёта и текущим."""
    changed: list[str] = []
    if previous.image != current.image:
        changed.append("image")
    for name in sorted(set(previous.groups) | set(current.groups)):
        if previous.groups.get(name) != current.groups.get(name):
            changed.append(f"group.{name}")
    if previous.provider != current.provider:
        changed.append("provider")
    for name in sorted(set(previous.certificates) | set(current.certificates)):
        if previous.certificates.get(name) != current.certificates.get(name):
            changed.append(f"certificate.{name}")
    return changed


def _tars_for_image(folder: Path, image_id: str) -> list[str]:
    """Имена таров образа в каталоге раздачи: паспорт или разбор имени файла."""
    if not folder.is_dir():
        return []
    names: list[str] = []
    for tar_path in sorted(folder.glob("*.tar"), key=lambda item: item.name):
        if tar_path.is_file() and _tar_image(tar_path) == image_id:
            names.append(tar_path.name)
    return names


def _tar_image(tar_path: Path) -> str | None:
    """Образ тара: поле `image` паспорта, иначе часть имени `<имя>-<версия>.tar`."""
    passport_path = tar_path.with_name(tar_path.name.removesuffix(".tar") + ".txt")
    try:
        data: object = json.loads(passport_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = None
    if isinstance(data, dict):
        image = cast(dict[str, Any], data).get("image")
        if isinstance(image, str) and image:
            return image
    name = tar_path.name
    if not name.endswith(".tar"):
        return None
    image_name, sep, version = name[:-4].rpartition("-")
    if not sep or not image_name or re.fullmatch(IMAGE_VERSION_PATTERN, version) is None:
        return None
    return image_name


def _move_dir_back(new_dir: Path, old_dir: Path) -> None:
    if new_dir.is_dir() and not old_dir.exists():
        old_dir.parent.mkdir(parents=True, exist_ok=True)
        new_dir.rename(old_dir)


def _remove_new_document(library: Library, new_id: str, new_path: Path) -> None:
    if not new_path.exists():
        return
    try:
        library.delete_document("image", new_id)
    except Exception:
        new_path.unlink(missing_ok=True)


__all__ = ["ImageActions", "ImageReferences", "ImageState"]
