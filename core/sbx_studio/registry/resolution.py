"""Разрешение выпуска из подключённого OCI-хранилища для запуска профиля (T-3.1.9).

FR-REG-08 (сценарий R-4): если шаблона на машине нет, запуск профиля ищет
выпуск ``<образ>:<версия>`` в подключённых OCI-хранилищах текущей библиотеки.
Источники сведений:

- локальные записи публикаций ``PublicationStore`` (``store``, ``image``,
  ``version``, ``reference``, ``digest``) — основной путь;
- локальные записи прошлых реестровых запусков ``LaunchRecordStore``
  (``<data_dir>/registry/launches.json``) — для повторного запуска без сети,
  когда выпуск был найден в каталоге реестра без локальной публикации;
- каталог подключённого OCI-реестра (``list_releases``) — если локальных
  записей нет (выпуск опубликован с другой машины); найденный выпуск
  запоминается в ``LaunchRecordStore`` (это не публикация).

Перед использованием реестровой ссылки приложение само проверяет доступность
реестра и digest тега через ``get_manifest_digest`` с таймаутами HTTP-клиента
(не дольше ``PROBE_TIMEOUT_S`` на проверку, ``CATALOG_TIMEOUT_S`` на чтение
каталога). Исход разрешения:

- ``ready`` — реестр ответил, digest совпал с записанным (если он известен);
  при отсутствии записи берётся digest из реестра; запуск идёт с полной
  реестровой ссылкой ``<endpoint>/<pathPrefix?>/<repo>:<tag>`` без схемы
  (``oci_reference_url``) и ``--pull always``;
- ``mismatch`` — реестр доступен, но digest тега разошёлся с записанным
  ``Publication.digest`` (или digest из каталога): запуск останавливается
  ошибкой ``launch.release_changed``, чтобы не запустить подменённый образ;
- ``cache`` — реестр недоступен (сеть, таймаут, 401/403, ошибка клиента или
  хранилища учётных данных), но есть локальная запись о выпуске: запуск
  пробует создать песочницу с той же реестровой ссылкой и ``--pull always``
  (по CH-21 ``sbx`` при недоступном реестре молча берёт образ из кеша);
  результат помечается «запущено из кеша — реестр недоступен».

Пароль реестра читается из ``CredentialStore`` по ключу
``registry_password_key(store_id)`` (для ``anonymous`` не читается), сразу
регистрируется в фильтре сокрытия операции (``register_secret``) и передаётся
клиенту только аргументом; CA — ``store_ca_file`` из ``certs/`` библиотеки,
клиент создаётся ``runtime.build_store_client``. В файловых хранилищах запуск
без импорта не поддерживается (``sbx`` не умеет тянуть тар): такие хранилища
не рассматриваются, и при отсутствии OCI-выпуска остаётся прежнее поведение
``launch.template_missing``.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Callable
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from typing import Any, Literal, Protocol, cast

from sbx_studio.library.models import Store
from sbx_studio.library.service import Library
from sbx_studio.platform.credentials import (
    CredentialStore,
    credential_failure_reason,
    registry_password_key,
)
from sbx_studio.registry.launches import LaunchRecord, LaunchRecordStore
from sbx_studio.registry.publications import PublicationStore
from sbx_studio.registry.runtime import build_store_client, oci_reference_url, store_ca_file
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber

_logger = logging.getLogger(__name__)

#: Предел проверки доступности тега (HTTP-клиент ядра тоже ограничен таймаутами).
PROBE_TIMEOUT_S = 10.0
#: Предел чтения каталога реестра при поиске выпуска без локальной записи.
CATALOG_TIMEOUT_S = 30.0

RegistryClientFactory = Callable[[Store, str | None, Path | None], Any]


class RegistryReleaseState(StrEnum):
    """Исход разрешения реестрового выпуска."""

    READY = "ready"
    CACHE = "cache"
    MISMATCH = "mismatch"


@dataclass(frozen=True, slots=True)
class RegistryReleaseResolution:
    """Результат поиска и проверки выпуска в OCI-хранилище."""

    state: RegistryReleaseState
    store: str
    store_title: str
    image: str
    version: str
    reference: str
    digest: str | None = None
    expected_digest: str | None = None
    actual_digest: str | None = None
    source: Literal["publication", "launch", "catalog"] = "publication"
    reason: str | None = None

    @property
    def cache(self) -> bool:
        """Выпуск берётся из кеша ``sbx``: реестр недоступен."""
        return self.state is RegistryReleaseState.CACHE

    @property
    def registry_available(self) -> bool:
        return self.state is RegistryReleaseState.READY


class RegistryReleaseResolver(Protocol):
    """Порт поиска реестрового выпуска для запуска профиля."""

    async def resolve(
        self,
        library: Library,
        image: str,
        version: str,
        *,
        register_secret: Callable[[str], None] | None = None,
    ) -> RegistryReleaseResolution | None: ...


@dataclass(frozen=True, slots=True)
class _Candidate:
    store_id: str
    store: Store
    source: Literal["publication", "launch"]
    expected_digest: str | None
    reference: str


@dataclass(frozen=True, slots=True)
class _Probe:
    kind: Literal["ready", "mismatch", "unavailable", "missing"]
    digest: str | None = None
    reason: str | None = None


def _repo_for(store: Store, image: str) -> str:
    namespace = store.namespace.strip("/")
    name = image.strip("/")
    return f"{namespace}/{name}" if namespace else name


def _reference_for(store: Store, image: str, version: str) -> str:
    return oci_reference_url(store, _repo_for(store, image), version)


def _digest_matches(expected: str, actual: str) -> bool:
    return expected.strip().lower() == actual.strip().lower()


def _oci_stores(bound: Library) -> list[tuple[str, Store]]:
    """Подключённые OCI-хранилища библиотеки в порядке идентификаторов."""
    stores: list[tuple[str, Store]] = []
    try:
        summaries = bound.list_documents("store")
    except (CodeError, OSError) as error:
        _logger.warning("registry release: cannot list stores: %s", type(error).__name__)
        return []
    for summary in summaries:
        try:
            document = bound.read_document("store", summary.id, check_changes=False)
        except (CodeError, OSError) as error:
            _logger.warning(
                "registry release: cannot read store %s: %s", summary.id, type(error).__name__
            )
            continue
        model = cast(Store, document.model)
        if model.kind == "oci":
            stores.append((summary.id, model))
    stores.sort(key=lambda item: item[0])
    return stores


class DefaultRegistryReleaseResolver:
    """Поиск выпуска в OCI-хранилищах, проверка digest и запись для офлайн-повтора."""

    def __init__(
        self,
        *,
        publications: PublicationStore,
        launches: LaunchRecordStore,
        credentials: CredentialStore | None = None,
        scrubber: SecretScrubber | None = None,
        client_factory: RegistryClientFactory | None = None,
        probe_timeout: float = PROBE_TIMEOUT_S,
        catalog_timeout: float = CATALOG_TIMEOUT_S,
    ) -> None:
        self._publications = publications
        self._launches = launches
        self._credentials = credentials
        self._scrubber = scrubber if scrubber is not None else SecretScrubber()
        self._client_factory = client_factory
        self._probe_timeout = probe_timeout
        self._catalog_timeout = catalog_timeout

    async def resolve(
        self,
        library: Library,
        image: str,
        version: str,
        *,
        register_secret: Callable[[str], None] | None = None,
    ) -> RegistryReleaseResolution | None:
        """Ищет выпуск ``image:version`` в OCI-хранилищах библиотеки и проверяет реестр."""
        stores = _oci_stores(library)
        if not stores:
            return None
        store_map = dict(stores)
        publications = await asyncio.to_thread(
            self._publications.list_records, image=image, library_id=library.id
        )
        launch_records = await asyncio.to_thread(
            self._launches.list_records, image, version, None, library.id
        )
        launches_by_store = {
            record.store: record for record in launch_records if record.store in store_map
        }
        candidates: list[_Candidate] = []
        seen: set[str] = set()
        ordered_publications = sorted(
            (item for item in publications if item.version == version),
            key=lambda item: (item.published_at, item.store),
            reverse=True,
        )
        for publication in ordered_publications:
            if publication.store not in store_map or publication.store in seen:
                continue
            seen.add(publication.store)
            store = store_map[publication.store]
            launch_record = launches_by_store.get(publication.store)
            expected = publication.digest
            if expected is None and launch_record is not None:
                expected = launch_record.digest
            candidates.append(
                _Candidate(
                    store_id=publication.store,
                    store=store,
                    source="publication",
                    expected_digest=expected,
                    reference=_reference_for(store, image, version),
                )
            )
        for store_id, store in stores:
            if store_id in seen or store_id not in launches_by_store:
                continue
            seen.add(store_id)
            record = launches_by_store[store_id]
            candidates.append(
                _Candidate(
                    store_id=store_id,
                    store=store,
                    source="launch",
                    expected_digest=record.digest,
                    reference=_reference_for(store, image, version),
                )
            )

        first_unavailable: RegistryReleaseResolution | None = None
        attempted: set[str] = set()
        for candidate in candidates:
            attempted.add(candidate.store_id)
            probe = await self._probe(
                library, candidate, image, version, register_secret=register_secret
            )
            if probe.kind == "ready":
                assert probe.digest is not None
                resolution = self._resolution(
                    candidate,
                    state=RegistryReleaseState.READY,
                    image=image,
                    version=version,
                    digest=probe.digest,
                    actual_digest=probe.digest,
                )
                if candidate.source == "launch" and candidate.expected_digest is None:
                    await self._remember(
                        library,
                        candidate.store_id,
                        image,
                        version,
                        candidate.reference,
                        probe.digest,
                    )
                return resolution
            if probe.kind == "mismatch":
                return self._resolution(
                    candidate,
                    state=RegistryReleaseState.MISMATCH,
                    image=image,
                    version=version,
                    digest=probe.digest,
                    actual_digest=probe.digest,
                )
            if probe.kind == "unavailable":
                resolution = self._resolution(
                    candidate,
                    state=RegistryReleaseState.CACHE,
                    image=image,
                    version=version,
                    digest=candidate.expected_digest,
                    reason=probe.reason,
                )
                if first_unavailable is None:
                    first_unavailable = resolution
                continue
            # Выпуск отсутствует в доступном реестре без записанного digest:
            # другой кандидат или каталог может его знать.

        for store_id, store in stores:
            if store_id in attempted:
                continue
            attempted.add(store_id)
            discovered = await self._discover_in_catalog(
                library, store_id, store, image, version, register_secret=register_secret
            )
            if discovered is None:
                continue
            if discovered.state is RegistryReleaseState.MISMATCH:
                return discovered
            await self._remember(
                library,
                store_id,
                image,
                version,
                discovered.reference,
                discovered.digest or "",
            )
            return discovered

        return first_unavailable

    def _resolution(
        self,
        candidate: _Candidate,
        *,
        state: RegistryReleaseState,
        image: str,
        version: str,
        digest: str | None,
        actual_digest: str | None = None,
        reason: str | None = None,
    ) -> RegistryReleaseResolution:
        return RegistryReleaseResolution(
            state=state,
            store=candidate.store_id,
            store_title=candidate.store.title,
            image=image,
            version=version,
            reference=candidate.reference,
            digest=digest,
            expected_digest=candidate.expected_digest,
            actual_digest=actual_digest,
            source=candidate.source,
            reason=reason,
        )

    async def _probe(
        self,
        library: Library,
        candidate: _Candidate,
        image: str,
        version: str,
        *,
        register_secret: Callable[[str], None] | None,
    ) -> _Probe:
        client: Any = None
        try:
            client = self._open_client(
                library, candidate.store_id, candidate.store, register_secret=register_secret
            )
            digest = await asyncio.wait_for(
                client.get_manifest_digest(image, version), timeout=self._probe_timeout
            )
        except asyncio.CancelledError:
            raise
        except TimeoutError:
            return _Probe(kind="unavailable", reason="timeout")
        except CodeError as error:
            return _Probe(kind="unavailable", reason=error.body.code)
        except (OSError, ValueError) as error:
            return _Probe(kind="unavailable", reason=f"{type(error).__name__}")
        finally:
            if client is not None:
                await self._close(client)
        if digest is None:
            if candidate.expected_digest:
                return _Probe(kind="mismatch", digest=None)
            return _Probe(kind="missing")
        actual = str(digest).strip()
        if candidate.expected_digest and not _digest_matches(candidate.expected_digest, actual):
            return _Probe(kind="mismatch", digest=actual)
        return _Probe(kind="ready", digest=actual)

    async def _discover_in_catalog(
        self,
        library: Library,
        store_id: str,
        store: Store,
        image: str,
        version: str,
        *,
        register_secret: Callable[[str], None] | None,
    ) -> RegistryReleaseResolution | None:
        client: Any = None
        try:
            client = self._open_client(library, store_id, store, register_secret=register_secret)
            releases = await asyncio.wait_for(client.list_releases(), timeout=self._catalog_timeout)
            match = next(
                (
                    release
                    for release in releases
                    if release.image == image and release.version == version
                ),
                None,
            )
            if match is None:
                return None
            digest = await asyncio.wait_for(
                client.get_manifest_digest(image, version), timeout=self._probe_timeout
            )
        except asyncio.CancelledError:
            raise
        except TimeoutError:
            _logger.warning("registry store %s catalog probe timed out", store_id)
            return None
        except CodeError as error:
            _logger.warning("registry store %s catalog probe failed: %s", store_id, error.body.code)
            return None
        except (OSError, ValueError) as error:
            _logger.warning(
                "registry store %s catalog probe failed: %s", store_id, type(error).__name__
            )
            return None
        finally:
            if client is not None:
                await self._close(client)
        if digest is None:
            return None
        actual = str(digest).strip()
        reference = oci_reference_url(store, match.repository, match.tag)
        if match.digest and not _digest_matches(match.digest, actual):
            return RegistryReleaseResolution(
                state=RegistryReleaseState.MISMATCH,
                store=store_id,
                store_title=store.title,
                image=image,
                version=version,
                reference=reference,
                digest=actual,
                expected_digest=match.digest,
                actual_digest=actual,
                source="catalog",
            )
        return RegistryReleaseResolution(
            state=RegistryReleaseState.READY,
            store=store_id,
            store_title=store.title,
            image=image,
            version=version,
            reference=reference,
            digest=actual,
            expected_digest=match.digest,
            actual_digest=actual,
            source="catalog",
        )

    def _open_client(
        self,
        library: Library,
        store_id: str,
        store: Store,
        *,
        register_secret: Callable[[str], None] | None,
    ) -> Any:
        password = self._password_for(store_id, store, register_secret=register_secret)
        ca_file = store_ca_file(library, store)
        if self._client_factory is not None:
            return self._client_factory(store, password, ca_file)
        try:
            return build_store_client(
                store, password=password, ca_file=ca_file, scrubber=self._scrubber
            )
        except CodeError:
            raise
        except (OSError, ValueError) as error:
            raise _store_failed(error, ca_file is not None) from error

    def _password_for(
        self,
        store_id: str,
        store: Store,
        *,
        register_secret: Callable[[str], None] | None,
    ) -> str | None:
        if store.auth.method == "anonymous":
            return None
        cs = self._credentials
        if cs is None:
            raise _credential_error("credential store is not configured", "os_store_unavailable")
        try:
            available = cs.available()
        except Exception as error:
            raise _credential_error(
                f"availability check: {type(error).__name__}",
                credential_failure_reason("os", error),
            ) from error
        if not available:
            raise _credential_error("credential store is unavailable", "os_store_unavailable")
        try:
            password = cs.get(registry_password_key(store_id))
        except CodeError as error:
            raise _credential_error(
                error.body.code, credential_failure_reason("os", error)
            ) from error
        except Exception as error:
            raise _credential_error(
                f"read failed: {type(error).__name__}",
                credential_failure_reason("os", error),
            ) from error
        if password and register_secret is not None:
            register_secret(password)
        return password

    @staticmethod
    async def _close(client: Any) -> None:
        with contextlib.suppress(Exception):
            close = getattr(client, "aclose", None)
            if close is not None:
                await close()

    async def _remember(
        self,
        library: Library,
        store_id: str,
        image: str,
        version: str,
        reference: str,
        digest: str,
    ) -> None:
        record = LaunchRecord(
            library=library.id,
            store=store_id,
            image=image,
            version=version,
            reference=reference,
            digest=digest or None,
        )
        try:
            await asyncio.to_thread(self._launches.record, record)
        except OSError as error:
            _logger.warning(
                "cannot save registry launch record for %s:%s in %s: %s",
                image,
                version,
                store_id,
                type(error).__name__,
            )


def _credential_error(technical: str, reason: str = "unknown") -> CodeError:
    return CodeError(
        ErrorBody(
            code="store.credential_failed",
            params={"reason": reason},
            technical=f"registry credential failed: {technical}",
        )
    )


def _store_failed(error: BaseException, has_ca: bool) -> CodeError:
    code = "store.ca_invalid" if has_ca else "store.unreachable"
    return CodeError(
        ErrorBody(
            code=code,
            params={},
            technical=f"store client cannot be created: {type(error).__name__}",
        )
    )


__all__ = [
    "CATALOG_TIMEOUT_S",
    "PROBE_TIMEOUT_S",
    "DefaultRegistryReleaseResolver",
    "RegistryClientFactory",
    "RegistryReleaseResolution",
    "RegistryReleaseResolver",
    "RegistryReleaseState",
]
