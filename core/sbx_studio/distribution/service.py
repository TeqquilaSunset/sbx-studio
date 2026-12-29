"""Служба шаблонов и таров (T-2.3.6..10, T-3.5.1..3): списки и подача операций.

Список шаблонов читается из хранилища `sbx` и сопоставляется образам текущей
библиотеки и песочницам; список таров — из `<библиотека>/.studio/dist/` без
обязательного клиента `sbx`. Операции `template.remove`, `image.export`,
`template.load`, `dist.copy` и `dist.publish`, статус `gh`, упаковка кита в zip
и подача публикации кита v3 (`dist.push`, через службу хранилищ) живут здесь;
обработчики — в `operations.py`, клиент GitHub — в `github.py`, паспорт и
сумма — в `passport.py`.
"""

from __future__ import annotations

import contextlib
import logging
import re
import zipfile
from collections.abc import Awaitable, Callable, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Protocol, cast
from uuid import uuid4

from pydantic import JsonValue

from sbx_studio.distribution import github
from sbx_studio.distribution.operations import (
    check_synced_destination,
    image_template_reference,
    is_service_template,
    run_copy,
    run_export,
    run_load,
    run_publish,
    run_remove,
    sandbox_uses_template,
    template_reference,
    template_uses_image,
    validate_copy_destination,
)
from sbx_studio.distribution.passport import (
    PASSPORT_SCHEMA,
    ReplaceFailed,
    checksum_path_for,
    file_sha256,
    parse_tar_name,
    passport_path_for,
    read_checksum,
    read_passport,
    replace_with_backups,
    write_checksum,
)
from sbx_studio.library.models import IMAGE_NAME_PATTERN, Image, LibraryManifest
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.models import Operation
from sbx_studio.pipeline.models import (
    KitZipView,
    ReleaseStatus,
    TarPassport,
    TarRemoveResult,
    TarView,
    TemplateView,
)
from sbx_studio.platform.processes import ProcessRunner
from sbx_studio.registry.release import network_allow_for_image
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import SandboxInfo, TemplateImage
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized

#: Каталог таров внутри `.studio` библиотеки (5.2.6).
DIST_DIRNAME = "dist"
#: Имя описателя кита: без него рендер образа не выполнялся.
KIT_DESCRIPTOR_NAME = "kit.yaml"
#: Предел числа таров в одном релизе GitHub и шаблоны его адреса и тега.
MAX_PUBLISH_TARS = 20
REPOSITORY_PATTERN = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
TAG_PATTERN = re.compile(r"^[A-Za-z0-9._-]{1,255}$")
#: Фиксированное время файлов в zip кита — воспроизводимый архив (T-3.5.3).
KIT_ZIP_TIME = (1980, 1, 1, 0, 0, 0)

_logger = logging.getLogger(__name__)


class KitPublisher(Protocol):
    """Подача операции публикации кита v3 в OCI-хранилище (T-3.1.10)."""

    def __call__(
        self,
        image_id: str,
        store_id: str,
        *,
        replace: bool = False,
        confirmed_tag: str | None = None,
    ) -> Awaitable[Operation]: ...


class DistributionService:
    """Служба шаблонов и таров: списки, удаление, экспорт, импорт."""

    def __init__(
        self,
        engine: OperationEngine,
        client: SbxApi | None,
        library: LibraryService,
        scrubber: SecretScrubber,
        *,
        kit_dir: Callable[[str], Path] | None = None,
        runner: ProcessRunner | None = None,
        publish_kit: KitPublisher | None = None,
    ) -> None:
        self._engine = engine
        self._client = client
        self._library = library
        self._scrubber = scrubber
        self._kit_dir = kit_dir
        self._runner = runner if runner is not None else ProcessRunner(scrubber=scrubber)
        self._publish_kit = publish_kit

    @property
    def engine(self) -> OperationEngine:
        return self._engine

    @property
    def client(self) -> SbxApi | None:
        return self._client

    @property
    def library(self) -> LibraryService:
        return self._library

    @property
    def scrubber(self) -> SecretScrubber:
        return self._scrubber

    @property
    def runner(self) -> ProcessRunner:
        return self._runner

    def require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client

    def dist_dir(self) -> Path:
        """Каталог таров текущей библиотеки: `<библиотека>/.studio/dist/`."""
        return self._library.current().root / ".studio" / DIST_DIRNAME

    def kit_dir(self, name: str) -> Path:
        """Каталог кита образа: через переданный шлюз рендера или в `.studio` библиотеки."""
        if self._kit_dir is not None:
            return self._kit_dir(name)
        return self._library.current().root / ".studio" / "images" / name / "kit"

    def require_tar(self, name: str) -> Path:
        """Тар каталога раздачи по имени файла; иначе tar.not_found (params path)."""
        if Path(name).name != name or "/" in name or "\\" in name or not name.endswith(".tar"):
            raise _tar_not_found(name)
        tar_path = self.dist_dir() / name
        if not tar_path.is_file():
            raise _tar_not_found(name)
        return tar_path

    def ensure_image(self, name: str) -> Image:
        """Описание образа текущей библиотеки; неизвестный — render.image_not_found."""
        if re.fullmatch(IMAGE_NAME_PATTERN, name) is None:
            raise _image_not_found(name)
        try:
            document = self._library.current().read_document("image", name)
            return cast(Image, document.model)
        except (CodeError, FileNotFoundError, OSError) as error:
            raise _image_not_found(name) from error

    # --- списки ---------------------------------------------------------------

    def templates(self) -> list[TemplateView]:
        """Шаблоны хранилища `sbx` с соответствием образам и песочницам."""
        client = self.require_client()
        all_templates = client.list_all_templates()
        visible = [item for item in all_templates if not is_service_template(item.repository)]
        images = self._library_images()
        sandboxes = self._sandbox_infos(client) if visible else []
        views: list[TemplateView] = []
        for template in visible:
            image_ids = [
                name for name, image in images if template_uses_image(template, name, image.version)
            ]
            sandbox_names = [
                sandbox_name
                for sandbox_name, info in sandboxes
                if sandbox_uses_template(info, template)
            ]
            views.append(
                TemplateView(
                    reference=template_reference(template.repository, template.tag),
                    repository=template.repository,
                    tag=template.tag,
                    digest=template.digest,
                    size=template.size,
                    flavor=template.flavor,
                    created_at=template.created_at or None,
                    images=image_ids,
                    sandboxes=sandbox_names,
                )
            )
        return views

    def templates_using_image(self, name: str, version: str) -> list[str]:
        """Ссылки шаблонов хранилища для образа `name:version`; без клиента — пусто."""
        client = self._client
        if client is None:
            return []
        try:
            templates = client.list_all_templates()
        except (SbxError, OSError):
            return []
        return sorted(
            {
                template_reference(template.repository, template.tag)
                for template in templates
                if template_uses_image(template, name, version)
            }
        )

    def sandboxes_using_image(self, name: str, version: str) -> list[str]:
        """Имена песочниц, созданных из шаблонов образа; без клиента — пусто."""
        client = self._client
        if client is None:
            return []
        try:
            templates = client.list_all_templates()
        except (SbxError, OSError):
            return []
        matching = [
            template for template in templates if template_uses_image(template, name, version)
        ]
        if not matching:
            return []
        names: set[str] = set()
        for sandbox_name, info in self._sandbox_infos(client):
            if any(sandbox_uses_template(info, template) for template in matching):
                names.add(info.name or sandbox_name)
        return sorted(names)

    def references_for_images(
        self, images: Sequence[tuple[str, str]]
    ) -> dict[tuple[str, str], tuple[list[str], list[str]]]:
        """Ссылки шаблонов и песочниц на пары (образ, версия) за один обход CLI.

        Результат — ``(шаблоны, песочницы)`` в том же смысле и сортировке, что
        ``templates_using_image``/``sandboxes_using_image``. Шаблоны читаются
        один раз; песочницы опрашиваются, только если найден хотя бы один шаблон.
        Без клиента или при ошибке CLI всем парам достаются пустые списки.
        """
        pairs = list(dict.fromkeys(images))
        result: dict[tuple[str, str], tuple[list[str], list[str]]] = {
            pair: ([], []) for pair in pairs
        }
        client = self._client
        if client is None or not pairs:
            return result
        try:
            templates = client.list_all_templates()
        except (SbxError, OSError):
            return result
        matching: dict[tuple[str, str], list[TemplateImage]] = {pair: [] for pair in pairs}
        references: dict[tuple[str, str], set[str]] = {pair: set() for pair in pairs}
        for template in templates:
            reference = template_reference(template.repository, template.tag)
            for pair in pairs:
                if template_uses_image(template, pair[0], pair[1]):
                    matching[pair].append(template)
                    references[pair].add(reference)
        if not any(matching.values()):
            return result
        infos = self._sandbox_infos(client)
        for pair in pairs:
            if not matching[pair]:
                continue
            names: set[str] = set()
            for sandbox_name, info in infos:
                if any(sandbox_uses_template(info, template) for template in matching[pair]):
                    names.add(info.name or sandbox_name)
            result[pair] = (sorted(references[pair]), sorted(names))
        return result

    def tars(self) -> list[TarView]:
        """Тары в каталоге текущей библиотеки: размер, дата, сумма, паспорт, шаблон."""
        bound = self._library.current()
        folder = bound.root / ".studio" / DIST_DIRNAME
        if not folder.is_dir():
            return []
        stored_templates: set[str] | None = None
        if self._client is not None:
            try:
                stored_templates = {
                    template_reference(template.repository, template.tag)
                    for template in self._client.list_all_templates()
                }
            except (SbxError, OSError):
                stored_templates = set()
        images = {(name, image.version) for name, image in self._library_images()}
        views: list[TarView] = []
        for tar_path in sorted(folder.glob("*.tar"), key=lambda item: item.name):
            if not tar_path.is_file():
                continue
            stat = tar_path.stat()
            passport = read_passport(passport_path_for(tar_path))
            parsed = parse_tar_name(tar_path.name)
            if passport is not None and passport.image and passport.version:
                image_name: str | None = passport.image
                version: str | None = passport.version
            elif parsed is not None:
                image_name, version = parsed
            else:
                image_name, version = None, None
            expected = (
                image_template_reference(image_name, version)
                if image_name is not None and version is not None
                else None
            )
            views.append(
                TarView(
                    name=tar_path.name,
                    size=stat.st_size,
                    created_at=datetime.fromtimestamp(stat.st_mtime, tz=UTC),
                    sha256=read_checksum(checksum_path_for(tar_path)),
                    passport=passport,
                    template=(
                        expected
                        if expected is not None
                        and stored_templates is not None
                        and expected in stored_templates
                        else None
                    ),
                    image=(
                        image_name
                        if image_name is not None
                        and version is not None
                        and (image_name, version) in images
                        else None
                    ),
                )
            )
        return views

    def remove_tars(
        self,
        names: Sequence[str],
        is_busy: Callable[[str], bool] | None = None,
    ) -> list[TarRemoveResult]:
        """Удалить тары раздачи с файлами суммы и паспортами (T-3.12.14, FR-DST-09).

        Проверки и результат — по каждому имени: отсутствие тара и отказ файловой
        системы не прерывают удаление остальных. `is_busy` проверяет занятость
        тара идущей операцией; без него занятость не проверяется.
        """
        selected = list(names)
        if not 1 <= len(selected) <= MAX_PUBLISH_TARS:
            raise _tar_not_found(", ".join(selected))
        results: list[TarRemoveResult] = []
        for name in selected:
            try:
                tar_path = self.require_tar(name)
            except CodeError as error:
                results.append(TarRemoveResult(name=name, removed=False, error=error.body))
                continue
            if is_busy is not None and is_busy(name):
                results.append(
                    TarRemoveResult(
                        name=name,
                        removed=False,
                        error=ErrorBody(
                            code="tar.busy",
                            params={"name": name},
                            technical=f"tar {name} is used by an active operation",
                        ),
                    )
                )
                continue
            try:
                tar_path.unlink()
            except FileNotFoundError:
                pass
            except OSError as error:
                if tar_path.exists():
                    results.append(
                        TarRemoveResult(
                            name=name,
                            removed=False,
                            error=ErrorBody(
                                code="tar.failed",
                                params={"name": name, "reason": str(error)},
                                technical=f"cannot remove tar {name}: {error}",
                            ),
                        )
                    )
                    continue
            for sidecar in (checksum_path_for(tar_path), passport_path_for(tar_path)):
                try:
                    sidecar.unlink(missing_ok=True)
                except OSError as error:
                    _logger.warning(
                        "cannot remove tar sidecar %s: %s", sidecar.name, type(error).__name__
                    )
            if tar_path.exists():
                results.append(
                    TarRemoveResult(
                        name=name,
                        removed=False,
                        error=ErrorBody(
                            code="tar.failed",
                            params={"name": name, "reason": "tar file is still present"},
                            technical=f"cannot remove tar {name}: file is still present",
                        ),
                    )
                )
                continue
            results.append(TarRemoveResult(name=name, removed=True, error=None))
        return results

    # --- операции -------------------------------------------------------------

    def submit_remove(self, reference: str) -> Operation:
        """Подать операцию `template.remove`."""
        self.require_client()
        return self._engine.submit(
            lambda ctx: run_remove(ctx, self, reference),
            type="template.remove",
            title=Localized(code="op.template.remove", params={"reference": reference}),
            object=reference,
            params={"reference": reference},
        )

    def submit_export(self, image_id: str) -> Operation:
        """Подать операцию `image.export`: чистая песочница → тар → паспорт."""
        self.ensure_image(image_id)
        self.require_client()
        return self._engine.submit(
            lambda ctx: run_export(ctx, self, image_id),
            type="image.export",
            title=Localized(code="op.image.export", params={"name": image_id}),
            object=image_id,
            params={"name": image_id},
        )

    def submit_import(self, path: str, *, replace: bool = False) -> Operation:
        """Подать операцию `template.load`: проверка тара → загрузка → сверка → образ."""
        self.require_client()
        name = Path(path).name or path
        return self._engine.submit(
            lambda ctx: run_load(ctx, self, path, replace=replace),
            type="template.load",
            title=Localized(code="op.template.load", params={"name": name}),
            object=path,
            params={"path": path},
        )

    def submit_copy(self, name: str, destination: str, *, confirmed: bool = False) -> Operation:
        """Подать операцию `dist.copy`: тар, сумма и паспорт в папку назначения.

        Проверка конфликта сумм (хеширование файла назначения) — в шаге `check`
        операции: при подаче она бы блокировала цикл событий.
        """
        self.require_tar(name)
        validate_copy_destination(destination, self.dist_dir())
        check_synced_destination(destination, confirmed=confirmed)
        return self._engine.submit(
            lambda ctx: run_copy(ctx, self, name, destination, confirmed),
            type="dist.copy",
            title=Localized(code="op.dist.copy", params={"name": name}),
            object=name,
            params={"name": name, "destination": destination, "confirmed": confirmed},
        )

    def submit_publish(
        self,
        *,
        names: Sequence[str],
        repository: str,
        tag: str,
        title: str = "",
        notes: str = "",
        replace: bool = False,
        confirmed_tag: str | None = None,
    ) -> Operation:
        """Подать операцию `dist.publish`: релиз GitHub с ресурсами таров."""
        selected = list(names)
        if not 1 <= len(selected) <= MAX_PUBLISH_TARS:
            raise _tar_not_found(", ".join(selected))
        for name in selected:
            self.require_tar(name)
        if REPOSITORY_PATTERN.fullmatch(repository) is None:
            raise CodeError(
                ErrorBody(
                    code="release.repository_invalid",
                    params={"repository": repository},
                    technical=f"invalid GitHub repository: {repository}",
                )
            )
        if TAG_PATTERN.fullmatch(tag) is None or tag.startswith("."):
            raise CodeError(
                ErrorBody(
                    code="release.tag_invalid",
                    params={"tag": tag},
                    technical=f"invalid release tag: {tag}",
                )
            )
        if replace and confirmed_tag != tag:
            raise CodeError(
                ErrorBody(
                    code="release.replace_unconfirmed",
                    params={"tag": tag},
                    technical="replacing an existing release requires confirmed tag",
                )
            )
        return self._engine.submit(
            lambda ctx: run_publish(
                ctx, self, selected, repository, tag, title, notes, replace, confirmed_tag
            ),
            type="dist.publish",
            title=Localized(code="op.dist.publish", params={"repository": repository, "tag": tag}),
            object=", ".join(selected),
            # Замена релиза и подтверждение тега в историю не пишутся: повтор
            # публикации не повторяет удаление существующего релиза.
            params={
                "names": cast(list[JsonValue], selected),
                "repository": repository,
                "tag": tag,
                "title": title,
                "notes": notes,
            },
        )

    def release_status(self) -> ReleaseStatus:
        """Наличие `gh` и вход в GitHub без сети (T-3.5.2)."""
        if github.find_gh() is None:
            return ReleaseStatus(available=False, logged_in=False, account=None)
        logged_in, output = github.gh_logged_in(self._runner)
        return ReleaseStatus(
            available=True,
            logged_in=logged_in,
            account=github.parse_account(output) if logged_in else None,
        )

    # Алиасы по смыслу действий для вызывающей стороны.
    def remove_template(self, reference: str) -> Operation:
        return self.submit_remove(reference)

    def export_image(self, image_id: str) -> Operation:
        return self.submit_export(image_id)

    def import_template(self, path: str, *, replace: bool = False) -> Operation:
        return self.submit_import(path, replace=replace)

    # --- упаковка и публикация кита -------------------------------------------

    async def submit_publish_kit(
        self,
        image_id: str,
        store_id: str,
        *,
        replace: bool = False,
        confirmed_tag: str | None = None,
    ) -> Operation:
        """Подать операцию `dist.push`: публикация кита v3 в OCI-хранилище (T-3.1.10).

        Валидация и обработчик — в службе хранилищ (`RegistryOperations`); корень
        композиции передаёт её как `publish_kit`. Без неё публикация не собрана.
        """
        publisher = self._publish_kit
        if publisher is None:
            raise CodeError(
                ErrorBody(
                    code="builder.docker_missing",
                    hints=["builder.hint.install_docker"],
                    technical="kit publisher is not configured",
                )
            )
        return await publisher(image_id, store_id, replace=replace, confirmed_tag=confirmed_tag)

    def zip_kit(self, image_id: str) -> KitZipView:
        """Упаковать каталог кита образа в zip рядом с файлом суммы (T-3.5.3)."""
        image = self.ensure_image(image_id)
        kit = self.kit_dir(image_id)
        if not (kit / KIT_DESCRIPTOR_NAME).is_file():
            raise CodeError(
                ErrorBody(
                    code="render.not_rendered",
                    params={"name": image_id},
                    hints=["render.hint.render_first"],
                    technical=f"kit descriptor is missing for image {image_id}",
                )
            )
        files = _kit_archive_files(kit)
        dist = self.dist_dir()
        dist.mkdir(parents=True, exist_ok=True)
        name = f"{image_id}-{image.version}-kit.zip"
        target = dist / name
        checksum = target.with_name(target.name + ".sha256")
        suffix = uuid4().hex[:8]
        temporary = target.with_name(f"{name}.{suffix}.tmp")
        temp_checksum = checksum.with_name(f"{checksum.name}.{suffix}.tmp")

        def zip_failed(stage: str, error: OSError) -> CodeError:
            return CodeError(
                ErrorBody(
                    code="render.zip_failed",
                    params={"name": target.name, "stage": stage},
                    technical=(
                        f"cannot replace {target.name} at stage {stage}: {type(error).__name__}"
                    ),
                )
            )

        stage = "zip"
        try:
            with zipfile.ZipFile(temporary, "w", compression=zipfile.ZIP_DEFLATED) as archive:
                for relative in files:
                    info = zipfile.ZipInfo(relative, date_time=KIT_ZIP_TIME)
                    info.compress_type = zipfile.ZIP_DEFLATED
                    info.external_attr = 0o644 << 16
                    archive.writestr(info, (kit / relative).read_bytes())
            stat = temporary.stat()
            digest = file_sha256(temporary)
            stage = "checksum"
            write_checksum(temp_checksum, digest, target.name)
            replace_with_backups(
                ((temporary, target, "zip"), (temp_checksum, checksum, "checksum"))
            )
        except ReplaceFailed as failed:
            raise zip_failed(failed.stage, failed.error) from failed
        except OSError as error:
            raise zip_failed(stage, error) from error
        finally:
            with contextlib.suppress(OSError):
                temporary.unlink(missing_ok=True)
            with contextlib.suppress(OSError):
                temp_checksum.unlink(missing_ok=True)
        return KitZipView(
            name=name,
            path=str(target),
            size=stat.st_size,
            sha256=digest,
            created_at=datetime.fromtimestamp(stat.st_mtime, tz=UTC),
            image=image_id,
            version=image.version,
            files=files,
        )

    # --- паспорт --------------------------------------------------------------

    def build_passport(
        self,
        *,
        image: Image,
        name: str,
        version: str,
        tar_path: Path,
        sha256: str,
        size: int,
        template: str,
        sbx_version: str | None,
    ) -> TarPassport:
        """Паспорт выпуска по описанию образа и текущей библиотеке (5.9.1)."""
        bound = self._library.current()
        manifest = cast(LibraryManifest, bound.manifest().model)
        return TarPassport(
            schema=PASSPORT_SCHEMA,
            image=name,
            version=version,
            title=image.title,
            agent_kind=image.agent.kind,
            agent_release=image.agent.release,
            server_port=image.server.port,
            network_allow=network_allow_for_image(bound, image),
            env=sorted(image.env),
            provider=image.provider,
            certificates=list(image.certificates),
            sbx_version=sbx_version,
            library_schema=int(manifest.schema_version),
            created_at=utcnow(),
            size=size,
            sha256=sha256,
            template=template,
            tar=tar_path.name,
        )

    # --- внутреннее -----------------------------------------------------------

    def _library_images(self) -> list[tuple[str, Image]]:
        bound = self._library.current()
        images: list[tuple[str, Image]] = []
        for summary in bound.list_documents("image"):
            try:
                document = bound.read_document("image", summary.id, check_changes=False)
            except CodeError:
                continue
            images.append((summary.id, cast(Image, document.model)))
        return images

    def _sandbox_infos(self, client: SbxApi) -> list[tuple[str, SandboxInfo]]:
        infos: list[tuple[str, SandboxInfo]] = []
        try:
            summaries = client.list_sandboxes()
        except SbxError:
            return infos
        for summary in summaries:
            try:
                info = client.inspect(summary.name)
            except SbxError:
                continue
            infos.append((summary.name, info))
        return infos


def _image_not_found(name: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="render.image_not_found",
            params={"name": name},
            technical=f"image {name} not found",
        )
    )


def _tar_not_found(path: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="tar.not_found",
            params={"path": path},
            technical=f"tar file not found: {path}",
        )
    )


def _kit_archive_files(kit: Path) -> list[str]:
    """Файлы кита для zip: всё, кроме `assets/…` вне `assets/certs/`, по порядку."""
    files: list[str] = []
    for item in kit.rglob("*"):
        if not item.is_file():
            continue
        relative = item.relative_to(kit).as_posix()
        if relative.startswith("assets/") and not relative.startswith("assets/certs/"):
            continue
        files.append(relative)
    return sorted(files)


__all__ = [
    "DIST_DIRNAME",
    "KIT_DESCRIPTOR_NAME",
    "KIT_ZIP_TIME",
    "MAX_PUBLISH_TARS",
    "DistributionService",
]
