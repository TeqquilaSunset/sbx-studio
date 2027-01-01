"""Служба сертификатов библиотеки и песочниц (T-2.7.14/15/17/19).

Хранилище — ``certs/<имя>.pem`` текущей библиотеки (5.2.4): список файлов со
сроками и использованием, чтение, импорт с приведением DER к PEM, удаление.
Закрытые ключи и PKCS#12 блокируются при импорте (FR-CRT-10, NFR-SEC-14).
Сертификаты песочницы — операции ``cert.install`` и ``cert.uninstall``;
перечисление добавленных образом и вручную файлов с префиксом приложения.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import PurePosixPath

from sbx_studio.certificates.host_probe import Connector, Resolver
from sbx_studio.certificates.models import (
    CertificateDetail,
    CertificateUsage,
    CertificateView,
    SandboxCertificate,
    SandboxCertificates,
)
from sbx_studio.certificates.operations import run_install, run_uninstall
from sbx_studio.certificates.parse import ParsedCertificate, load_certificate_bytes
from sbx_studio.certificates.tls_operations import run_tls_check
from sbx_studio.distribution.operations import (
    image_template_reference,
    sandbox_uses_template,
    template_uses_image,
)
from sbx_studio.library.models import Image, Provider
from sbx_studio.library.service import DOCUMENT_NAME_PATTERN, Library, LibraryService
from sbx_studio.library.validate import DIR_BY_KIND
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.models import Operation
from sbx_studio.providers.service import provider_models
from sbx_studio.sandboxes.image import library_images, matching_library_images
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.sandboxes import CERT_FILE_PREFIX, CERT_FILE_SUFFIX
from sbx_studio.sbx.models import SandboxInfo, TemplateImage
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue, is_sandbox_not_found
from sbx_studio.shared.text import Localized, Params

#: Шапка-комментарий файла сертификата (по образцу документов библиотеки).
CERTIFICATE_HEADER = "# Сертификат библиотеки sbx-studio: формат PEM, возможна цепочка.\n"

_CERTIFICATE_DIR = DIR_BY_KIND["certificate"]


@dataclass(frozen=True, slots=True)
class SandboxCertificateState:
    """Сертификаты образа и установленные имена работающей песочницы (T-3.14.19)."""

    sandbox: str
    required: tuple[str, ...]
    installed: tuple[str, ...]


class CertificateService:
    """Хранилище ``certs/`` и операции сертификатов песочницы."""

    def __init__(
        self,
        engine: OperationEngine,
        library: LibraryService,
        client: SbxApi | None,
        *,
        resolver: Resolver | None = None,
        connector: Connector | None = None,
    ) -> None:
        self._engine = engine
        self._library = library
        self._client = client
        self._resolver = resolver
        self._connector = connector

    @property
    def engine(self) -> OperationEngine:
        return self._engine

    @property
    def library(self) -> LibraryService:
        return self._library

    @property
    def client(self) -> SbxApi | None:
        return self._client

    @property
    def resolver(self) -> Resolver | None:
        """Разрешитель имени для проверки TLS на хосте (тесты подставляют подделку)."""
        return self._resolver

    @property
    def connector(self) -> Connector | None:
        """Соединитель TLS для проверки на хосте (тесты подставляют подделку)."""
        return self._connector

    def require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client

    def find_provider(self, name: str) -> Provider:
        """Провайдер библиотеки по имени; нет — ``tls.provider_not_found``."""
        bound = self._library.current()
        for provider_name, model in provider_models(bound):
            if provider_name == name:
                return model
        raise CodeError(
            ErrorBody(
                code="tls.provider_not_found",
                params={"value": name},
                technical=f"provider {name} not found in library",
            )
        )

    # --- проверка имени и загрузка -------------------------------------------------

    def validate_certificate_name(self, name: str) -> None:
        """Имя файла — как у документов библиотеки; недопустимое — ``certificate.id_invalid``."""
        if re.fullmatch(DOCUMENT_NAME_PATTERN, name) is None:
            raise CodeError(
                ErrorBody(
                    code="certificate.id_invalid",
                    params={"name": name},
                    technical=f"certificate name {name!r} is invalid",
                )
            )

    def certificate_pem(self, name: str) -> bytes:
        """Канонический PEM сертификата из хранилища для установки в песочницу."""
        self.validate_certificate_name(name)
        bound = self._library.current()
        bound.check_external_changes()
        try:
            raw = bound.read_certificate(name)
        except CodeError as error:
            if error.body.code == "file.not_found":
                raise _not_found(name) from error
            raise
        parsed = load_certificate_bytes(raw, name=name)
        if parsed.problem is not None:
            raise _problem_error(name, parsed.problem)
        return parsed.pem

    # --- хранилище библиотеки ------------------------------------------------------

    def list_certificates(self, *, now: datetime | None = None) -> list[CertificateView]:
        """Список ``certs/*.pem``: сроки, вид, использование, проблема разбора."""
        bound = self._library.current()
        moment = _utc_now(now)
        return self._certificate_views(bound, moment)

    def read_certificate(self, name: str, *, now: datetime | None = None) -> CertificateDetail:
        """Сертификат с каноническим PEM; нечитаемый показывается с проблемой."""
        self.validate_certificate_name(name)
        bound = self._library.current()
        bound.check_external_changes()
        try:
            raw = bound.read_certificate(name)
        except CodeError as error:
            if error.body.code == "file.not_found":
                raise _not_found(name) from error
            raise
        moment = _utc_now(now)
        usages = self._usages(bound)
        parsed = load_certificate_bytes(raw, name=name, now=moment)
        usage = usages.get(name, CertificateUsage())
        view = _view_from_parsed(name, parsed, usage, moment)
        pem = "" if parsed.problem is not None else parsed.pem.decode("ascii")
        return CertificateDetail(**view.model_dump(), pem=pem)

    def import_certificate(
        self, name: str, content: str, *, now: datetime | None = None
    ) -> CertificateDetail:
        """Импорт из PEM, DER или base64-DER; файл пишется в каноническом PEM."""
        self.validate_certificate_name(name)
        bound = self._library.current()
        if bound.certificate_path(name).exists():
            raise CodeError(
                ErrorBody(
                    code="certificate.already_exists",
                    params={"name": name},
                    technical=f"certificate {name} already exists",
                )
            )
        raw = _content_bytes(content)
        moment = _utc_now(now)
        parsed = load_certificate_bytes(raw, name=name, now=moment)
        if parsed.problem is not None:
            raise _problem_error(name, parsed.problem)
        data = (CERTIFICATE_HEADER + parsed.pem.decode("ascii")).encode("utf-8")
        warnings: list[Issue] = []
        bound.write_certificate(name, data, warnings=warnings)
        detail = self.read_certificate(name, now=moment)
        if warnings:
            return detail.model_copy(update={"warnings": warnings})
        return detail

    def delete_certificate(self, name: str) -> None:
        """Удаление; используется образом или провайдером — ``certificate.in_use``."""
        self.validate_certificate_name(name)
        bound = self._library.current()
        refs = bound.reference_index().certificate_referencers(name)
        if refs:
            used_by = sorted(f"{ref.kind}:{PurePosixPath(ref.file).stem}" for ref in refs)
            raise CodeError(
                ErrorBody(
                    code="certificate.in_use",
                    params={"name": name, "usedBy": ", ".join(used_by)},
                    technical=f"certificate {name} is in use: {', '.join(used_by)}",
                )
            )
        if not bound.certificate_path(name).is_file():
            raise _not_found(name)
        bound.delete_certificate(name)

    # --- сертификаты песочницы -----------------------------------------------------

    def sandbox_certificates(
        self, sandbox: str, *, now: datetime | None = None
    ) -> SandboxCertificates:
        """Список сертификатов песочницы: из образа и установленные вручную."""
        client = self.require_client()
        try:
            info = client.inspect(sandbox)
        except SbxError as error:
            if is_sandbox_not_found(error.body, error.raw):
                raise _sandbox_not_found(sandbox, error) from error
            raise
        moment = _utc_now(now)
        bound = self._current_library()
        views: dict[str, CertificateView] = {}
        images: list[tuple[str, Image]] = []
        if bound is not None:
            for view in self._certificate_views(bound, moment):
                views[view.name] = view
            images = self._library_images(bound)
        try:
            templates = client.list_all_templates()
        except SbxError:
            templates = []
        builtin_names = _image_certificates(info, templates, images)
        builtin = [
            SandboxCertificate(
                name=name,
                temporary=False,
                in_image=True,
                certificate=views.get(name),
            )
            for name in builtin_names
        ]
        manual_names: list[str] = []
        if info.state == "running":
            try:
                files = client.list_certificate_files(sandbox)
            except SbxError as error:
                if is_sandbox_not_found(error.body, error.raw):
                    raise _sandbox_not_found(sandbox, error) from error
                raise
            manual_names = sorted(
                {name for file in files if (name := _manual_certificate_name(file)) is not None}
            )
        manual = [
            SandboxCertificate(
                name=name,
                temporary=True,
                in_image=False,
                certificate=views.get(name),
            )
            for name in manual_names
        ]
        return SandboxCertificates(
            builtin=builtin,
            manual=manual,
            installed_count=len(builtin) + len(manual),
        )

    def running_sandbox_certificate_states(self) -> list[SandboxCertificateState]:
        """Сертификаты образов работающих песочниц и файлы их хранилища доверия.

        ``required`` — ``image.certificates`` образов библиотеки, из которых
        собран шаблон песочницы (тот же разбор, что у вкладки «Сертификаты»);
        ``installed`` — имена сертификатов по файлам каталога хранилища доверия:
        ``<имя>.crt`` образа и ``sbx-studio-<имя>.crt`` ручной установки.
        Песочницы без образа библиотеки и без требуемых сертификатов не
        попадают в перечень; остановленные не читаются (``exec`` их будит).
        Ошибки чтения пробрасываются — «Доктор» покажет «неизвестно».
        """
        client = self._client
        if client is None:
            return []
        bound = self._current_library()
        if bound is None:
            return []
        images = self._library_images(bound)
        if not images:
            return []
        running = [summary for summary in client.list_sandboxes() if summary.status == "running"]
        if not running:
            return []
        try:
            templates = client.list_all_templates()
        except SbxError:
            templates = []
        states: list[SandboxCertificateState] = []
        for summary in running:
            try:
                info = client.inspect(summary.name)
            except SbxError as error:
                if is_sandbox_not_found(error.body, error.raw):
                    continue  # песочница исчезла между list и inspect
                raise
            if info.state != "running":
                continue
            required = _image_certificates(info, templates, images)
            if not required:
                continue
            files = client.list_certificate_files(summary.name)
            installed = sorted(
                {name for file_name in files if (name := _installed_certificate_name(file_name))}
            )
            states.append(
                SandboxCertificateState(
                    sandbox=summary.name,
                    required=tuple(required),
                    installed=tuple(installed),
                )
            )
        return states

    def submit_install(self, sandbox: str, certificate_name: str) -> Operation:
        """Подать операцию ``cert.install`` (объект — песочница)."""
        self.require_client()
        return self._engine.submit(
            lambda ctx: run_install(ctx, self, sandbox, certificate_name),
            type="cert.install",
            title=Localized(
                code="op.cert.install",
                params={"name": certificate_name, "sandbox": sandbox},
            ),
            object=sandbox,
        )

    def submit_uninstall(self, sandbox: str, certificate_name: str) -> Operation:
        """Подать операцию ``cert.uninstall`` (объект — песочница)."""
        self.require_client()
        return self._engine.submit(
            lambda ctx: run_uninstall(ctx, self, sandbox, certificate_name),
            type="cert.uninstall",
            title=Localized(
                code="op.cert.uninstall",
                params={"name": certificate_name, "sandbox": sandbox},
            ),
            object=sandbox,
        )

    def submit_tls_check(self, sandbox: str, provider_name: str) -> Operation:
        """Подать операцию ``cert.tls_check`` (объект — песочница)."""
        self.require_client()
        self.find_provider(provider_name)
        return self._engine.submit(
            lambda ctx: run_tls_check(ctx, self, sandbox, provider_name),
            type="cert.tls_check",
            title=Localized(
                code="op.cert.tls_check",
                params={"provider": provider_name, "sandbox": sandbox},
            ),
            object=sandbox,
            params={"sandbox": sandbox, "provider_name": provider_name},
        )

    # --- внутреннее -----------------------------------------------------------------

    def _certificate_views(self, bound: Library, moment: datetime) -> list[CertificateView]:
        bound.check_external_changes()
        folder = bound.root / _CERTIFICATE_DIR
        if not folder.is_dir():
            return []
        usages = self._usages(bound)
        views: list[CertificateView] = []
        for path in sorted(folder.glob("*.pem")):
            if not path.is_file():
                continue
            name = path.stem
            try:
                raw = path.read_bytes()
            except OSError:
                raw = b""
            parsed = load_certificate_bytes(raw, name=name, now=moment)
            usage = usages.get(name, CertificateUsage())
            views.append(_view_from_parsed(name, parsed, usage, moment))
        return views

    def _usages(self, bound: Library) -> dict[str, CertificateUsage]:
        usages: dict[str, CertificateUsage] = {}
        index = bound.reference_index()
        for name, refs in index.certificates.items():
            images = sorted({PurePosixPath(ref.file).stem for ref in refs if ref.kind == "image"})
            providers = sorted(
                {PurePosixPath(ref.file).stem for ref in refs if ref.kind == "provider"}
            )
            usages[name] = CertificateUsage(images=images, providers=providers)
        return usages

    def _current_library(self) -> Library | None:
        try:
            return self._library.current()
        except CodeError as error:
            if error.body.code == "library.no_current":
                return None
            raise

    def _library_images(self, bound: Library) -> list[tuple[str, Image]]:
        return library_images(bound)

    def sandbox_agent_kind(self, info: SandboxInfo, templates: list[TemplateImage]) -> str | None:
        """Вид агента образа песочницы по шаблону; без образа - поле ``agent``."""
        bound = self._current_library()
        if bound is None:
            return info.agent or None
        matches = matching_library_images(info, templates, self._library_images(bound))
        if matches:
            return matches[0][1].agent.kind
        return info.agent or None


def _view_from_parsed(
    name: str,
    parsed: ParsedCertificate,
    usage: CertificateUsage,
    moment: datetime,
) -> CertificateView:
    del moment  # сроки уже посчитаны разбором с тем же моментом
    if parsed.problem is not None or not parsed.chain:
        return CertificateView(
            name=name,
            chain=[],
            used_by=usage,
            problem=parsed.problem,
        )
    chain = parsed.chain
    expired = any(item.expired for item in chain)
    return CertificateView(
        name=name,
        chain=chain,
        first_not_before=min(item.not_before for item in chain),
        last_not_after=max(item.not_after for item in chain),
        days_left=min(item.days_left for item in chain),
        expires_soon=not expired and any(item.expires_soon for item in chain),
        expired=expired,
        used_by=usage,
    )


def _image_certificates(
    info: SandboxInfo,
    templates: list[TemplateImage],
    images: list[tuple[str, Image]],
) -> list[str]:
    """Сертификаты образов библиотеки, из которых собран шаблон песочницы."""
    matched = [template for template in templates if sandbox_uses_template(info, template)]
    names: list[str] = []
    seen: set[str] = set()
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
        for certificate in image.certificates:
            if certificate not in seen:
                seen.add(certificate)
                names.append(certificate)
    return names


def _manual_certificate_name(file_name: str) -> str | None:
    if not (file_name.startswith(CERT_FILE_PREFIX) and file_name.endswith(CERT_FILE_SUFFIX)):
        return None
    name = file_name[len(CERT_FILE_PREFIX) : -len(CERT_FILE_SUFFIX)]
    return name or None


def _installed_certificate_name(file_name: str) -> str | None:
    """Имя сертификата по файлу хранилища доверия: образ `<имя>.crt` или установка приложением."""
    if file_name.startswith(CERT_FILE_PREFIX):
        return _manual_certificate_name(file_name)
    if file_name.endswith(CERT_FILE_SUFFIX):
        name = file_name[: -len(CERT_FILE_SUFFIX)]
        return name or None
    return None


def _content_bytes(content: str) -> bytes:
    """Текст из JSON: DER в виде строки Latin-1 восстанавливается в байты."""
    try:
        return content.encode("latin-1")
    except UnicodeEncodeError:
        return content.encode("utf-8")


def _sandbox_not_found(name: str, error: SbxError) -> CodeError:
    body = error.body
    return CodeError(
        ErrorBody(
            code="sandbox.not_found",
            params={"name": name},
            technical=body.technical or f"sandbox {name} not found",
            details=list(body.details),
            hints=list(body.hints),
            output=body.output,
        )
    )


def _not_found(name: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="certificate.not_found",
            params={"value": name},
            technical=f"certificate {name} not found in library",
        )
    )


def _problem_error(name: str, problem: Issue) -> CodeError:
    params: Params = dict(problem.params)
    return CodeError(
        ErrorBody(
            code=problem.code,
            params=params,
            technical=f"certificate {name} rejected: {problem.code}",
        )
    )


def _utc_now(now: datetime | None) -> datetime:
    if now is None:
        return utcnow()
    if now.tzinfo is None:
        return now.replace(tzinfo=UTC)
    return now.astimezone(UTC)


__all__ = ["CERTIFICATE_HEADER", "CertificateService", "SandboxCertificateState"]
