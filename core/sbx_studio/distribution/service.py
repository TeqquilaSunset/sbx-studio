"""Служба шаблонов и таров (T-2.3.6..10): списки и подача операций.

Список шаблонов читается из хранилища `sbx` и сопоставляется образам текущей
библиотеки и песочницам; список таров — из `<библиотека>/.studio/dist/` без
обязательного клиента `sbx`. Операции `template.remove`, `image.export` и
`template.load` подаются в двигатель; обработчики — в `operations.py`, паспорт
и сумма — в `passport.py`.
"""

from __future__ import annotations

import re
from datetime import UTC, datetime
from pathlib import Path
from typing import cast

from sbx_studio.distribution.operations import (
    image_template_reference,
    is_service_template,
    run_export,
    run_load,
    run_remove,
    sandbox_uses_template,
    template_reference,
    template_uses_image,
)
from sbx_studio.distribution.passport import (
    PASSPORT_SCHEMA,
    checksum_path_for,
    parse_tar_name,
    passport_path_for,
    read_checksum,
    read_passport,
    write_checksum,
    write_passport,
)
from sbx_studio.library.models import IMAGE_NAME_PATTERN, Image, LibraryManifest
from sbx_studio.library.service import Library, LibraryService
from sbx_studio.network.hosts import effective_hosts
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.models import Operation
from sbx_studio.pipeline.models import TarPassport, TarView, TemplateView
from sbx_studio.render.ports import GroupSource, ProviderSource
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import SandboxInfo
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized

#: Каталог таров внутри `.studio` библиотеки (5.2.6).
DIST_DIRNAME = "dist"


class DistributionService:
    """Служба шаблонов и таров: списки, удаление, экспорт, импорт."""

    def __init__(
        self,
        engine: OperationEngine,
        client: SbxApi | None,
        library: LibraryService,
        scrubber: SecretScrubber,
    ) -> None:
        self._engine = engine
        self._client = client
        self._library = library
        self._scrubber = scrubber

    @property
    def engine(self) -> OperationEngine:
        return self._engine

    @property
    def client(self) -> SbxApi | None:
        return self._client

    @property
    def library(self) -> LibraryService:
        return self._library

    def require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client

    def dist_dir(self) -> Path:
        """Каталог таров текущей библиотеки: `<библиотека>/.studio/dist/`."""
        return self._library.current().root / ".studio" / DIST_DIRNAME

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

    # --- операции -------------------------------------------------------------

    def submit_remove(self, reference: str) -> Operation:
        """Подать операцию `template.remove`."""
        self.require_client()
        return self._engine.submit(
            lambda ctx: run_remove(ctx, self, reference),
            type="template.remove",
            title=Localized(code="op.template.remove", params={"reference": reference}),
            object=reference,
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
        )

    def submit_import(self, path: str) -> Operation:
        """Подать операцию `template.load`: проверка тара → загрузка → сверка."""
        self.require_client()
        name = Path(path).name or path
        return self._engine.submit(
            lambda ctx: run_load(ctx, self, path),
            type="template.load",
            title=Localized(code="op.template.load", params={"name": name}),
            object=path,
        )

    # Алиасы по смыслу действий для вызывающей стороны.
    def remove_template(self, reference: str) -> Operation:
        return self.submit_remove(reference)

    def export_image(self, image_id: str) -> Operation:
        return self.submit_export(image_id)

    def import_template(self, path: str) -> Operation:
        return self.submit_import(path)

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
            network_allow=self._network_allow(bound, image),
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

    def write_sidecars(self, tar_path: Path, digest: str, passport: TarPassport) -> None:
        """Атомарно пишет файл суммы и паспорт рядом с таром."""
        write_checksum(checksum_path_for(tar_path), digest, tar_path.name)
        write_passport(passport_path_for(tar_path), passport, scrubber=self._scrubber)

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

    def _network_allow(self, bound: Library, image: Image) -> list[str]:
        """Разрешённые хосты образа тем же сборщиком, что у `GET /images/{id}/hosts`."""
        group_ids = list(image.network.groups)
        provider: ProviderSource | None = None
        if image.provider:
            provider_model = bound.read_document("provider", image.provider).model
            provider = ProviderSource(image.provider, provider_model)
            for group_id in provider_model.network.groups:
                if group_id not in group_ids:
                    group_ids.append(group_id)
        groups = [
            GroupSource(group_id, bound.read_document("group", group_id).model)
            for group_id in group_ids
        ]
        hosts = effective_hosts(image, groups, provider=provider)
        return sorted(entry.host for entry in hosts)


def _image_not_found(name: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="render.image_not_found",
            params={"name": name},
            technical=f"image {name} not found",
        )
    )


__all__ = ["DIST_DIRNAME", "DistributionService"]
