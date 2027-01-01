"""Паспорт выпуска до импорта и «использовать без загрузки» (T-3.13.89, FR-REG-11).

Маршрут ``GET /stores/{id}/catalog/passport`` читает паспорт выпуска без
скачивания тара: у OCI-реестра — манифест и конфигурацию (метки
``io.sbx-studio.*``), у файлового хранилища — ``manifest.json`` рядом с таром;
слои и тар не запрашиваются. Ответ — ``StoreReleasePassport``: паспорт
``ReleasePassport`` и источник (хранилище, ссылка, digest).

``use_release`` создаёт (или по ``replace`` обновляет) запись образа
библиотеки по паспорту выпуска OCI-реестра без ``template load`` и
запоминает реестровый выпуск в ``LaunchRecordStore`` — профиль запуска берёт
его по реестровой ссылке (10.48). Существующий образ без ``replace`` даёт
``image.already_exists``; файловое хранилище не поддерживается
(``store.kind_unsupported``): запуск из файлового хранилища не выполняется.
Если паспорт физически недоступен без тара, ответ — ``store.passport_unavailable``
с параметром ``reason``. Пароль реестра читается на время запроса и
регистрируется в фильтре сокрытия; клиент закрывается всегда.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, cast

from pydantic import Field, ValidationError

from sbx_studio.library.models import IMAGE_NAME_PATTERN, IMAGE_VERSION_PATTERN, Store
from sbx_studio.library.service import Library, LibraryService
from sbx_studio.platform.credentials import CredentialStore, registry_password_key
from sbx_studio.registry.launches import LaunchRecord, LaunchRecordStore
from sbx_studio.registry.oci_passport import ReleasePassport, passport_from_config
from sbx_studio.registry.release import save_image_from_passport
from sbx_studio.registry.runtime import (
    build_store_client,
    file_release_reference,
    oci_reference_url,
    scrub_error,
    store_ca_file,
)
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue
from sbx_studio.shared.scrubber import SecretScrubber

_logger = logging.getLogger(__name__)

PassportClientFactory = Callable[[Store, str | None, Path | None], Any]


class StoreReleasePassport(CamelModel):
    """Паспорт выпуска хранилища до импорта и источник выпуска."""

    store: str
    store_title: str | None = None
    reference: str
    digest: str | None = None
    passport: ReleasePassport


class StoreUseResult(CamelModel):
    """Итог создания или обновления образа библиотеки по выпуску реестра."""

    store: str
    image: str
    version: str
    reference: str
    digest: str | None = None
    created: bool = False
    updated: bool = False
    warnings: list[Issue] = Field(default_factory=list)


@dataclass(frozen=True, slots=True)
class PreparedRelease:
    """Выпуск, подготовленный к запуску из каталога (T-3.14.6, FR-REG-15).

    ``created`` — запись образа создана по паспорту этим вызовом; существующая
    запись не перезаписывается. ``warnings`` — побочные записи после основной
    (например, не удалось сохранить запись о запуске).
    """

    library: str
    store: str
    store_title: str | None
    image: str
    version: str
    reference: str
    digest: str | None
    passport: ReleasePassport
    created: bool = False
    warnings: list[Issue] = field(default_factory=list)


@dataclass(frozen=True, slots=True)
class _ReleaseSource:
    """Прочитанный выпуск: ссылка, digest и паспорт."""

    reference: str
    digest: str | None
    passport: ReleasePassport


class StorePassportService:
    """Чтение паспорта выпуска и «использовать без загрузки» по хранилищу."""

    def __init__(
        self,
        library: LibraryService,
        *,
        credentials: CredentialStore | None = None,
        scrubber: SecretScrubber | None = None,
        client_factory: PassportClientFactory | None = None,
        launches: LaunchRecordStore | None = None,
        demo: bool = False,
    ) -> None:
        self._library = library
        self._credentials = credentials
        self._scrubber = scrubber if scrubber is not None else SecretScrubber()
        self._client_factory = client_factory
        self._launches = launches
        self._demo = demo

    @property
    def demo(self) -> bool:
        """Демо-режим: меняющие действия хранилищ отвечают `system.demo`."""
        return self._demo

    async def read_passport(self, store_id: str, image: str, version: str) -> StoreReleasePassport:
        """Паспорт выпуска из хранилища без скачивания тара."""
        self._ensure_not_demo("catalog")
        self._validate_release(image, version)
        bound = self._library.current()
        model = self._read_store(bound, store_id)
        source = await self._load_release(bound, store_id, model, image, version)
        return StoreReleasePassport(
            store=store_id,
            store_title=model.title,
            reference=source.reference,
            digest=source.digest,
            passport=source.passport,
        )

    async def use_release(
        self, store_id: str, image: str, version: str, *, replace: bool = False
    ) -> StoreUseResult:
        """Создать образ библиотеки по выпуску OCI-реестра без загрузки тара."""
        self._ensure_not_demo("use")
        self._validate_release(image, version)
        bound = self._library.current()
        model = self._read_store(bound, store_id)
        if model.kind != "oci":
            raise _kind_unsupported(model.kind)
        source = await self._load_release(bound, store_id, model, image, version)
        image_id, created = await asyncio.to_thread(
            save_image_from_passport, bound, source.passport, replace=replace
        )
        warnings: list[Issue] = []
        await self._remember_launch(bound, store_id, image, version, source, warnings)
        return StoreUseResult(
            store=store_id,
            image=image_id,
            version=version,
            reference=source.reference,
            digest=source.digest,
            created=created,
            updated=not created,
            warnings=warnings,
        )

    async def prepare_release(self, store_id: str, image: str, version: str) -> PreparedRelease:
        """Подготовить выпуск к запуску из каталога (T-3.14.6, FR-REG-15).

        Проверяет хранилище и выпуск (без скачивания тара), создаёт запись
        образа по паспорту, только если её ещё нет (существующая не
        перезаписывается), и запоминает реестровый выпуск в
        ``LaunchRecordStore`` — даже при существующем образе, чтобы запуск из
        реестра работал и после перезапуска (FR-REG-08). Демо-режим —
        ``system.demo``; ошибки — те же, что у «использовать без загрузки».
        """
        self._ensure_not_demo("catalog.launch")
        self._validate_release(image, version)
        bound = self._library.current()
        model = self._read_store(bound, store_id)
        source = await self._load_release(bound, store_id, model, image, version)
        created = False
        try:
            _image_id, created = await asyncio.to_thread(
                save_image_from_passport, bound, source.passport, replace=False
            )
        except CodeError as error:
            if error.body.code != "image.already_exists":
                raise
        warnings: list[Issue] = []
        await self._remember_launch(bound, store_id, image, version, source, warnings)
        return PreparedRelease(
            library=bound.id,
            store=store_id,
            store_title=model.title,
            image=image,
            version=version,
            reference=source.reference,
            digest=source.digest,
            passport=source.passport,
            created=created,
            warnings=warnings,
        )

    # --- чтение выпуска -------------------------------------------------------

    async def _load_release(
        self,
        bound: Library,
        store_id: str,
        model: Store,
        image: str,
        version: str,
    ) -> _ReleaseSource:
        password = self._password_for(store_id, model)
        ca_file = store_ca_file(bound, model)
        registered = bool(password and self._scrubber.register(password))
        client: Any = None
        try:
            try:
                client = self._make_client(model, password, ca_file)
                if model.kind == "oci":
                    return await self._oci_release(store_id, model, client, image, version)
                return await self._file_release(store_id, model, client, image, version)
            except CodeError as error:
                raise scrub_error(error, self._scrubber) from error
        finally:
            if client is not None:
                with contextlib.suppress(Exception):
                    await client.aclose()
            if registered and password:
                self._scrubber.forget(password)

    async def _oci_release(
        self,
        store_id: str,
        store: Store,
        client: Any,
        image: str,
        version: str,
    ) -> _ReleaseSource:
        direct = getattr(client, "_fetch_manifest_for_catalog", None)
        read_config = getattr(client, "_fetch_config_for_catalog", None)
        if callable(direct) and callable(read_config):
            namespace = store.namespace.strip("/")
            repo = f"{namespace}/{image}" if namespace else image
            fetched = await direct(repo, version)
            if fetched is None:
                raise _release_not_found(image, version)
            manifest_digest, config_descriptor = fetched
            config_data = await read_config(repo, config_descriptor)
            try:
                passport = passport_from_config(config_data)
            except ValueError as error:
                raise _passport_invalid(image, version, "passport labels are invalid") from error
            if passport is None:
                raise _passport_unavailable(store_id, image, version, "missing")
            if passport.image != image or passport.version != version:
                raise _passport_invalid(image, version, "passport image or version does not match")
            return _ReleaseSource(
                reference=oci_reference_url(store, repo, version),
                digest=str(manifest_digest),
                passport=passport,
            )
        releases: Sequence[Any] = cast(Sequence[Any], await client.list_releases())
        match = next(
            (item for item in releases if item.image == image and item.version == version),
            None,
        )
        if match is None:
            raise _release_not_found(image, version)
        return _ReleaseSource(
            reference=oci_reference_url(store, match.repository, match.tag),
            digest=match.digest,
            passport=match.passport,
        )

    async def _file_release(
        self,
        store_id: str,
        store: Store,
        client: Any,
        image: str,
        version: str,
    ) -> _ReleaseSource:
        manifest = await _file_manifest(store_id, client, image, version)
        if manifest is None:
            raise _passport_unavailable(store_id, image, version, "missing")
        try:
            passport = ReleasePassport.model_validate(manifest)
        except (ValidationError, ValueError, TypeError) as error:
            raise _passport_invalid(image, version, "release passport is invalid") from error
        if passport.image != image or passport.version != version:
            raise _passport_invalid(image, version, "passport image or version does not match")
        return _ReleaseSource(
            reference=file_release_reference(store, image, version),
            digest=passport.sha256,
            passport=passport,
        )

    # --- вспомогательное ------------------------------------------------------

    def _ensure_not_demo(self, action: str) -> None:
        if self._demo:
            raise CodeError(
                ErrorBody(
                    code="system.demo",
                    params={"action": action},
                    technical=f"store action {action} is unavailable in demo mode",
                )
            )

    def _validate_release(self, image: str, version: str) -> None:
        if re.fullmatch(IMAGE_NAME_PATTERN, image) is None:
            raise _image_invalid(image)
        if re.fullmatch(IMAGE_VERSION_PATTERN, version) is None:
            raise _version_invalid(version)

    def _read_store(self, bound: Library, store_id: str) -> Store:
        try:
            document = bound.read_document("store", store_id)
        except CodeError as error:
            if error.body.code == "file.not_found":
                raise _store_not_found(store_id) from error
            raise
        return cast(Store, document.model)

    def _password_for(self, store_id: str, store: Store) -> str | None:
        if store.auth.method == "anonymous":
            return None
        cs = self._credentials
        if cs is None:
            raise _credential_failed("os", None)
        try:
            if not cs.available():
                raise _credential_failed("os", None)
            return cs.get(registry_password_key(store_id))
        except CodeError:
            raise
        except Exception as error:
            raise _credential_failed("os", error) from error

    def _make_client(self, store: Store, password: str | None, ca_file: Path | None) -> Any:
        if self._client_factory is not None:
            return self._client_factory(store, password, ca_file)
        return build_store_client(
            store, password=password, ca_file=ca_file, scrubber=self._scrubber
        )

    async def _remember_launch(
        self,
        bound: Library,
        store_id: str,
        image: str,
        version: str,
        source: _ReleaseSource,
        warnings: list[Issue],
    ) -> None:
        if self._launches is None:
            return
        record = LaunchRecord(
            library=bound.id,
            store=store_id,
            image=image,
            version=version,
            reference=source.reference,
            digest=source.digest,
        )
        try:
            await asyncio.to_thread(self._launches.record, record)
        except (OSError, CodeError) as error:
            reason = error.body.code if isinstance(error, CodeError) else type(error).__name__
            _logger.warning(
                "cannot save registry launch record for %s:%s in %s: %s",
                image,
                version,
                store_id,
                reason,
            )
            warnings.append(
                Issue(
                    code="registry.launch_record_failed",
                    params={"image": image, "version": version, "store": store_id},
                )
            )


async def _file_manifest(
    store_id: str, client: Any, image: str, version: str
) -> dict[str, Any] | None:
    """Файл паспорта файлового хранилища без скачивания тара."""
    file_type = getattr(client, "file_type", None)
    if file_type == "github-release":
        find = getattr(client, "_github_find_release", None)
        read_manifest = getattr(client, "_github_manifest_and_checksum", None)
        tag_of = getattr(client, "_github_tag", None)
        if not (callable(find) and callable(read_manifest) and callable(tag_of)):
            raise _passport_unavailable(store_id, image, version, "unsupported")
        release = await find(tag_of(image, version), error_code="store.transfer_failed")
        if release is None:
            return None
        manifest, _digest = await read_manifest(
            release, image, version, error_code="store.transfer_failed"
        )
        if not isinstance(manifest, Mapping):
            return None
        return dict(cast(Mapping[str, Any], manifest))
    fetch_manifest = getattr(client, "_fetch_manifest_direct", None)
    if not callable(fetch_manifest):
        raise _passport_unavailable(store_id, image, version, "unsupported")
    manifest = await fetch_manifest(image, version)
    if not isinstance(manifest, Mapping):
        return None
    return dict(cast(Mapping[str, Any], manifest))


def _store_not_found(store_id: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="store.not_found",
            params={"value": store_id},
            technical=f"store {store_id} not found in library",
        )
    )


def _image_invalid(image: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="image.name_invalid",
            params={"name": image},
            technical=f"image name {image!r} is invalid",
        )
    )


def _version_invalid(version: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="store.version_invalid",
            params={"version": version},
            technical=f"release version {version!r} is invalid",
        )
    )


def _kind_unsupported(kind: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="store.kind_unsupported",
            params={"kind": kind},
            technical=f"use without download is supported only for OCI stores, got kind={kind}",
        )
    )


def _release_not_found(image: str, version: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="store.release_not_found",
            params={"image": image, "version": version},
            technical=f"release {image}:{version} is not found in the store",
        )
    )


def _passport_invalid(image: str, version: str, technical: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="store.passport_invalid",
            params={"image": image, "version": version},
            technical=technical,
        )
    )


def _passport_unavailable(store_id: str, image: str, version: str, reason: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="store.passport_unavailable",
            params={"store": store_id, "image": image, "version": version, "reason": reason},
            technical=f"release passport of {image}:{version} is unavailable: {reason}",
        )
    )


def _credential_failed(target: str, error: BaseException | None) -> CodeError:
    if isinstance(error, CodeError):
        reason = error.body.code
    elif error is not None:
        reason = type(error).__name__
    else:
        reason = "unavailable"
    return CodeError(
        ErrorBody(
            code="store.credential_failed",
            params={},
            technical=f"store credential {target} failed: {reason}",
            hints=["store.hint.credential_failed"],
        )
    )


__all__ = [
    "PreparedRelease",
    "StorePassportService",
    "StoreReleasePassport",
    "StoreUseResult",
]
