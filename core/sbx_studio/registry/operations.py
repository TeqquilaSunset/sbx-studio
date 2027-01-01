"""Операции хранилищ и служба каталога/публикаций (T-3.1.7, T-3.1.8, T-3.1.10).

Модуль связывает клиенты хранилищ (`registry.oci`, `registry.files`) с
двигателем операций и библиотекой:

- `RegistryOperations` подаёт операции `store.check`, `store.publish`,
  `store.fetch` и `dist.push` (публикация кита v3 через Buildx и OCI-клиент),
  читает каталог хранилища (`catalog`) и список публикаций текущей библиотеки
  (`publications`);
- проверка соединения идёт по шагам клиента (`dns`, `tls`, `auth`, `catalog`);
  ожидаемые сетевые сбои не поднимают исключение — шаг получает статус и
  объяснение кодом, операция при этом завершается `succeeded` (FR-REG-04);
- публикация готовит тар выпуска общей функцией экспорта
  (`distribution.operations.save_sandbox_to_tar`) во временном файле, собирает
  паспорт (`registry.release`), отправляет его клиентом (OCI — подписями
  конфигурации, файловое хранилище — `manifest.json`), сверяет digest после
  отправки и пишет запись о публикации; локальные тар, сумма и паспорт
  раздачи заменяются вместе только после успешной загрузки содержимого, а сбой
  сверки или записи оставляет их нетронутыми и сообщает `stage` и `tagSent`;
  ход подготовки и отправки виден по байтам, скорость считается по скользящему
  окну, простой передачи отмечается признаком `stalled` в `detail` шага;
- публикация кита собирает каталог кита в OCI-layout тар через Buildx
  (`BuilderManager.build_kit_oci`, CH-25), отправляет его OCI-клиентом как
  образ `<образ>-kit:<версия>` и сверяет digest; паспорт и запись о публикации
  для кита не создаются (каталог пропускает образы без паспорта);
- импорт скачивает выпуск во временный файл в `<data_dir>/registry/tmp`,
  проверяет паспорт, сумму/размер, загружает шаблон через `sbx template load`
  и создаёт недостающий образ библиотеки по паспорту.

Учётные данные: пароль реестра читается из хранилища ОС при подаче/выполнении
операции, передаётся клиенту аргументом и регистрируется в фильтре сокрытия
(`ctx.secret` на время операции, локально — на время запроса каталога). В
параметры операции и историю пароль не попадает; `params=None` у операций
хранилищ — повтор публикации/импорта не заводится (перезапись тега — действие
третьего класса опасности, подтверждение проверяется при подаче).
Библиотека фиксируется при подаче операции и используется в обработчике: смена
текущей библиотеки во время операции не меняет её цель; запись публикации
относится к зафиксированной библиотеке. Если библиотеку или хранилище удалили
до выполнения — кодированная ошибка.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import logging
import math
import os
import re
import shutil
import time
from collections import deque
from collections.abc import AsyncIterator, Callable, Sequence
from contextlib import asynccontextmanager
from datetime import datetime
from functools import partial
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

from pydantic import Field, ValidationError

from sbx_studio.distribution.operations import (
    export_sandbox_name,
    image_template_reference,
    load_template_tar,
    read_sbx_version,
    save_sandbox_to_tar,
    verify_template_loaded,
)
from sbx_studio.distribution.passport import (
    PASSPORT_SCHEMA,
    ReplaceFailed,
    checksum_path_for,
    passport_path_for,
    replace_with_backups,
    write_checksum,
    write_passport,
)
from sbx_studio.launch.operations import template_for_image_present
from sbx_studio.library.models import (
    IMAGE_NAME_PATTERN,
    IMAGE_VERSION_PATTERN,
    Image,
    LibraryManifest,
    Store,
)
from sbx_studio.library.service import Library, LibraryService
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.models import LogLevel, Operation, StepStatus
from sbx_studio.pipeline.models import TarPassport
from sbx_studio.pipeline.ports import BuilderPort
from sbx_studio.pipeline.runtime import LogBridge, call_cli, checkpoint, close_quietly
from sbx_studio.platform.credentials import (
    CredentialStore,
    credential_failure_reason,
    registry_password_key,
)
from sbx_studio.registry.files_models import (
    FileStoreFetchResult,
    FileStoreRelease,
    StoreCheckStep,
)
from sbx_studio.registry.oci import FetchResult, ReleaseInfo, StepResult
from sbx_studio.registry.oci_layout import OciLayout, OciLayoutError, unique_blob_descriptors
from sbx_studio.registry.oci_passport import ReleasePassport, passport_from_config
from sbx_studio.registry.publications import (
    Publication,
    PublicationStore,
    source_hash_for_image,
)
from sbx_studio.registry.release import (
    ensure_image_from_passport,
    manifest_json_for_passport,
    release_passport_for_image,
)
from sbx_studio.registry.runtime import (
    build_store_client,
    file_release_reference,
    oci_reference_url,
    scrub_error,
    store_ca_file,
)
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import TemplateImage
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import (
    CamelModel,
    DownloadProgress,
    UtcDateTime,
    format_utc,
    utcnow,
)
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized, Params

_logger = logging.getLogger(__name__)

StoreClientFactory = Callable[[Store, str | None, Path | None], Any]

_CHECK_STEP_NAMES: tuple[str, ...] = ("dns", "tls", "auth", "catalog")
_CHECK_STEP_TITLES: dict[str, str] = {
    "dns": "step.store.check.dns",
    "tls": "step.store.check.tls",
    "auth": "step.store.check.auth",
    "catalog": "step.store.check.catalog",
}
_PUBLISH_STEPS: dict[str, str] = {
    "prepare": "step.store.publish.prepare",
    "passport": "step.store.publish.passport",
    "upload": "step.store.publish.upload",
    "verify": "step.store.publish.verify",
    "record": "step.store.publish.record",
}
_FETCH_STEPS: dict[str, str] = {
    "download": "step.store.fetch.download",
    "verify": "step.store.fetch.verify",
    "load": "step.store.fetch.load",
    "image": "step.store.fetch.image",
}
#: Шаги публикации кита v3 в OCI-хранилище (T-3.1.10, CH-25).
_PUSH_STEPS: dict[str, str] = {
    "builder": "step.dist.push.builder",
    "build": "step.dist.push.build",
    "push": "step.dist.push.push",
    "verify": "step.dist.push.verify",
}
#: Подсказки к ошибкам сборщика buildx в публикации кита.
_BUILDER_HINTS: dict[str, str] = {
    "builder.daemon_unreachable": "builder.hint.start_docker",
    "builder.bootstrap_failed": "builder.hint.start_docker",
    "builder.create_failed": "builder.hint.start_docker",
    "builder.docker_missing": "builder.hint.install_docker",
}
#: Описатель каталога кита: без него рендер образа не выполнялся.
_KIT_DESCRIPTOR_NAME = "kit.yaml"
#: Предельный возраст остатков импорта в ``<data_dir>/registry/tmp`` (секунды).
REGISTRY_TMP_MAX_AGE_S = 3600.0
#: Предел чтения каталога хранилища в HTTP-маршруте ``GET /stores/{id}/catalog`` (секунды).
CATALOG_TIMEOUT_S = 30.0
_CHECK_STATUS: dict[str, StepStatus] = {
    "ok": StepStatus.SUCCEEDED,
    "skipped": StepStatus.SKIPPED,
    # «Требует входа» — не сбой: путь до хранилища исправен, нужны учётные данные.
    "requires_auth": StepStatus.SUCCEEDED,
    "failed": StepStatus.FAILED,
}
#: Окно скользящей скорости прогресса передачи (последние байты), секунды.
PROGRESS_WINDOW_SECONDS = 5.0
#: Порог простоя передачи: после него прогресс помечается «стоит», секунды.
PUBLISH_STALL_SECONDS = 10.0
#: Период проверки простоя передачи, секунды.
PUBLISH_WATCH_SECONDS = 0.5
#: Период опроса размера собираемого тара, секунды.
PREPARE_POLL_SECONDS = 0.2
#: Период событий прогресса при расчёте суммы тара, секунды.
HASH_PROGRESS_SECONDS = 0.1
#: Размер блока чтения тара при расчёте суммы, байты (1 МиБ).
HASH_CHUNK_BYTES = 1024 * 1024
#: Тема события хода чтения каталога хранилища (T-3.13.19).
TOPIC_CATALOG_PROGRESS = "store.catalog_progress"
#: Минимальный интервал событий хода чтения каталога (не чаще 4 раз в секунду), секунды.
CATALOG_PROGRESS_INTERVAL_S = 0.25


class CatalogItem(CamelModel):
    """Выпуск каталога хранилища с отметками наличия и публикации (FR-REG-05)."""

    image: str
    version: str
    title: str | None = None
    size: int | None = None
    created_at: str | None = None
    digest: str | None = None
    reference: str
    present: bool = False
    published: bool = False


class StoreCatalog(CamelModel):
    """Каталог хранилища: идентификатор хранилища, время чтения и выпуски."""

    store: str
    checked_at: UtcDateTime
    items: list[CatalogItem] = Field(default_factory=list)


class PublicationView(CamelModel):
    """Запись о публикации с названием хранилища и признаком устаревания (FR-REG-09)."""

    store: str
    store_title: str | None = None
    image: str
    version: str
    title: str | None = None
    reference: str
    digest: str | None = None
    size: int | None = None
    published_at: UtcDateTime
    stale: bool = False


class StorePublishPreview(CamelModel):
    """Предпросмотр публикации: что уйдёт в выпуске до подтверждения (FR-REG-12)."""

    store: str
    store_title: str | None = None
    image: str
    version: str
    title: str
    anonymous: bool
    passport: ReleasePassport


class _CheckStep:
    """Шаг проверки соединения, приведённый к общему виду OCI и файлового клиента."""

    __slots__ = ("code", "error", "hint", "name", "params", "status")

    def __init__(
        self,
        *,
        name: str,
        status: str,
        code: str,
        params: Params,
        hint: str | None,
        error: str | None,
    ) -> None:
        self.name = name
        self.status = status
        self.code = code
        self.params = params
        self.hint = hint
        self.error = error


class _RateWindow:
    """Скользящая скорость по байтам за последние `window` секунд."""

    __slots__ = ("_samples", "_window")

    def __init__(self, window: float | None = None) -> None:
        self._window = PROGRESS_WINDOW_SECONDS if window is None else window
        self._samples: deque[tuple[float, int]] = deque()

    def add(self, now: float, done: int) -> float | None:
        """Добавляет отсчёт `(время, байты)` и возвращает скорость по окну."""
        self._samples.append((now, done))
        cutoff = now - self._window
        while len(self._samples) > 1 and self._samples[0][0] < cutoff:
            self._samples.popleft()
        if len(self._samples) < 2:
            return None
        base_time, base_done = self._samples[0]
        moved = done - base_done
        if moved <= 0:
            return None
        span = now - base_time
        if span <= 0:
            return 0.0
        return moved / span


class _CatalogProgress:
    """Ход чтения каталога: событие `store.catalog_progress` не чаще 4 раз в секунду."""

    __slots__ = ("_clock", "_last", "_publish", "_store_id")

    def __init__(
        self,
        publish: Callable[[str, Params], object] | None,
        store_id: str,
        *,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._publish = publish
        self._store_id = store_id
        self._clock = clock
        self._last: float | None = None

    def __call__(self, repositories: int, total: int | None) -> None:
        if self._publish is None:
            return
        now = self._clock()
        if self._last is not None and now - self._last < CATALOG_PROGRESS_INTERVAL_S:
            return
        self._last = now
        try:
            self._publish(
                TOPIC_CATALOG_PROGRESS,
                {
                    "store": self._store_id,
                    "repositories": repositories,
                    "total": total,
                },
            )
        except Exception:
            _logger.exception("event publish failed: %s", TOPIC_CATALOG_PROGRESS)


class _UploadProgress:
    """Прогресс байтов шага публикации: скользящая скорость, простой и его снятие."""

    def __init__(
        self,
        ctx: OperationContext,
        *,
        step_id: str | None = None,
        title: Localized | None = None,
        subject: str = "upload",
        stall_seconds: float | None = None,
    ) -> None:
        self._ctx = ctx
        self._step_id = step_id
        self._title = title
        self._subject = subject
        self._stall_seconds = PUBLISH_STALL_SECONDS if stall_seconds is None else stall_seconds
        self._window = _RateWindow()
        self._done = 0
        self._total: int | None = None
        self._last_done: int | None = None
        self._last_change = time.monotonic()
        self._stalled = False
        self._closed = False
        self._window.add(self._last_change, 0)
        self._watcher: asyncio.Task[None] | None = None
        self._logs: set[asyncio.Task[None]] = set()
        if step_id is not None and title is not None:
            self._watcher = asyncio.get_running_loop().create_task(self._watch())

    def __call__(self, done: int, total: int | None) -> None:
        self._report(done, total)

    def report_download(self, progress: DownloadProgress) -> None:
        self._report(progress.done, progress.total)

    async def close(self) -> None:
        self._closed = True
        if self._watcher is not None:
            self._watcher.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._watcher
            self._watcher = None
        if self._logs:
            await asyncio.gather(*self._logs, return_exceptions=True)

    def _report(self, done: int, total: int | None) -> None:
        now = time.monotonic()
        self._done = done
        if total is not None:
            self._total = total
        increased = self._last_done is None or done > self._last_done
        if increased:
            self._last_done = done
            self._last_change = now
        rate = self._window.add(now, done)
        if increased and self._stalled:
            self._stalled = False
            self._set_stalled_detail(False)
            self._spawn_log(f"{self._subject} resumed")
        self._ctx.progress(done, self._total, unit="bytes", rate=rate)

    async def _watch(self) -> None:
        interval = min(PUBLISH_WATCH_SECONDS, max(self._stall_seconds / 4, 0.01))
        while True:
            await asyncio.sleep(interval)
            if self._closed:
                return
            if self._stalled:
                continue
            if time.monotonic() - self._last_change < self._stall_seconds:
                continue
            self._stalled = True
            self._ctx.progress(self._done, self._total, unit="bytes", rate=0.0)
            self._set_stalled_detail(True)
            await self._ctx.log(
                f"{self._subject} stalled: no data for {self._stall_seconds:g} s",
                level=LogLevel.WARNING,
            )

    def _set_stalled_detail(self, stalled: bool) -> None:
        if self._step_id is None or self._title is None:
            return
        detail: Params = {"stalled": True} if stalled else {}
        self._ctx.step(self._step_id, self._title, StepStatus.RUNNING, detail=detail)

    def _spawn_log(self, text: str) -> None:
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        task = loop.create_task(self._ctx.log(text))
        self._logs.add(task)
        task.add_done_callback(self._logs.discard)


class RegistryOperations:
    """Операции хранилищ, каталог, публикации и проверка соединения."""

    def __init__(
        self,
        engine: OperationEngine,
        library: LibraryService,
        stores: Any,
        publications: PublicationStore,
        credentials: CredentialStore | None = None,
        client_provider: Callable[[], SbxApi | None] | None = None,
        scrubber: SecretScrubber | None = None,
        *,
        demo: bool = False,
        data_dir: Path | None = None,
        store_client_factory: StoreClientFactory | None = None,
        kit_dir: Callable[[str], Path] | None = None,
        builder: BuilderPort | None = None,
        catalog_timeout: float | None = None,
        publish: Callable[[str, Params], object] | None = None,
    ) -> None:
        self._engine = engine
        self._library = library
        self._stores = stores
        self._publications = publications
        self._credentials = credentials
        self._client_provider = client_provider
        self._scrubber = scrubber if scrubber is not None else SecretScrubber()
        self._demo = demo
        self._data_dir = data_dir
        self._store_client_factory = store_client_factory
        self._kit_dir = kit_dir
        self._builder = builder
        self._catalog_timeout = catalog_timeout
        self._publish = publish

    @property
    def engine(self) -> OperationEngine:
        return self._engine

    @property
    def library(self) -> LibraryService:
        return self._library

    @property
    def publications_store(self) -> PublicationStore:
        return self._publications

    # --- подача операций -----------------------------------------------------

    def submit_check(self, store_id: str) -> Operation:
        """Подать операцию `store.check` (класс очереди `store:<id>`)."""
        self._ensure_not_demo("check")
        bound = self._library.current()
        model = self._read_store(bound, store_id)
        return self._engine.submit(
            lambda ctx: run_check(ctx, self, bound.id, store_id),
            type="store.check",
            title=Localized(code="op.store.check", params={"store": model.title}),
            object=store_id,
            params=None,
        )

    async def submit_publish(
        self,
        store_id: str,
        image: str,
        version: str | None = None,
        *,
        replace: bool = False,
        confirmed_tag: str | None = None,
    ) -> Operation:
        """Подать операцию `store.publish`: проверки до создания операции.

        Версия по умолчанию — из документа образа. Перезапись существующего
        тега требует `replace=True` и `confirmed_tag`, равного версии; иначе
        ошибка `store.replace_unconfirmed`. При `replace=False` наличие тега
        проверяется в хранилище (сеть): есть — `store.tag_exists`, недоступно —
        кодированная ошибка клиента.
        """
        self._ensure_not_demo("publish")
        bound = self._library.current()
        model = self._read_store(bound, store_id)
        target = _require_image(bound, image)
        resolved_version = version if version is not None else target.version
        if re.fullmatch(IMAGE_VERSION_PATTERN, resolved_version) is None:
            raise _version_invalid(resolved_version)
        if replace and confirmed_tag != resolved_version:
            raise CodeError(
                ErrorBody(
                    code="store.replace_unconfirmed",
                    params={"image": image, "version": resolved_version},
                    hints=["store.hint.replace_unconfirmed"],
                    technical=(
                        "replacing an existing tag requires confirmedTag equal to the version"
                    ),
                )
            )
        self._require_sbx()
        if not replace:
            exists = await self._release_exists_in_store(
                bound, store_id, model, image, resolved_version
            )
            if exists:
                raise _tag_exists(image, resolved_version)
        return self._engine.submit(
            lambda ctx: run_publish(
                ctx, self, bound.id, store_id, image, resolved_version, replace
            ),
            type="store.publish",
            title=Localized(
                code="op.store.publish",
                params={"store": model.title, "image": image, "version": resolved_version},
            ),
            object=store_id,
            params=None,
        )

    async def submit_publish_kit(
        self,
        image_id: str,
        store_id: str,
        *,
        replace: bool = False,
        confirmed_tag: str | None = None,
    ) -> Operation:
        """Подать операцию `dist.push`: сборка кита v3 через Buildx и отправка в OCI-хранилище.

        Проверки до постановки: хранилище есть и имеет вид `oci`; образ библиотеки
        существует и отрендерен (каталог кита с `kit.yaml`); перезапись тега
        подтверждена версией; сборщик настроен; при `replace=False` тег
        `<образ>-kit:<версия>` проверяется в хранилище (сеть): есть —
        `store.tag_exists`. Очередь — `store:<id>`, параметры повтора не пишутся.
        """
        self._ensure_not_demo("publish")
        bound = self._library.current()
        model = self._read_store(bound, store_id)
        if model.kind != "oci":
            raise _kind_unsupported(model.kind)
        target = _require_image(bound, image_id)
        version = target.version
        if re.fullmatch(IMAGE_VERSION_PATTERN, version) is None:
            raise _version_invalid(version)
        kit_image = _kit_image(image_id)
        kit = self._kit_dir_for(bound, image_id)
        if not (kit / _KIT_DESCRIPTOR_NAME).is_file():
            raise _not_rendered(image_id)
        if replace and confirmed_tag != version:
            raise CodeError(
                ErrorBody(
                    code="store.replace_unconfirmed",
                    params={"image": kit_image, "version": version},
                    hints=["store.hint.replace_unconfirmed"],
                    technical=(
                        "replacing an existing tag requires confirmedTag equal to the version"
                    ),
                )
            )
        if self._builder is None:
            raise CodeError(
                ErrorBody(
                    code="builder.docker_missing",
                    hints=["builder.hint.install_docker"],
                    technical="builder is not configured",
                )
            )
        if not replace:
            exists = await self._release_exists_in_store(bound, store_id, model, kit_image, version)
            if exists:
                raise _tag_exists(kit_image, version)
        return self._engine.submit(
            lambda ctx: run_publish_kit(ctx, self, bound.id, store_id, image_id, version, replace),
            type="dist.push",
            title=Localized(
                code="op.dist.push",
                params={"store": model.title, "image": image_id, "version": version},
            ),
            object=store_id,
            params=None,
        )

    async def submit_fetch(self, store_id: str, image: str, version: str) -> Operation:
        """Подать операцию `store.fetch`: проверка имён и отсутствия шаблона."""
        self._ensure_not_demo("fetch")
        bound = self._library.current()
        model = self._read_store(bound, store_id)
        if re.fullmatch(IMAGE_NAME_PATTERN, image) is None:
            raise _image_invalid(image)
        if re.fullmatch(IMAGE_VERSION_PATTERN, version) is None:
            raise _version_invalid(version)
        sbx = self._require_sbx()
        try:
            templates = await asyncio.to_thread(sbx.list_all_templates)
        except CodeError as error:
            raise scrub_error(error, self._scrubber) from error
        if template_for_image_present(templates, image, version):
            raise CodeError(
                ErrorBody(
                    code="store.already_present",
                    params={"image": image, "version": version},
                    technical=f"template for {image}:{version} is already present on this machine",
                )
            )
        return self._engine.submit(
            lambda ctx: run_fetch(ctx, self, bound.id, store_id, image, version),
            type="store.fetch",
            title=Localized(
                code="op.store.fetch",
                params={"store": model.title, "image": image, "version": version},
            ),
            object=store_id,
            params=None,
        )

    # --- каталог и публикации ------------------------------------------------

    async def publish_preview(
        self, store_id: str, image: str, version: str | None = None
    ) -> StorePublishPreview:
        """Состав паспорта выпуска до подтверждения публикации (FR-REG-12).

        Тар не готовится: `size`/`sha256` паспорта — `null`; `anonymous` —
        признак хранилища без входа (предупреждение с подтверждением).
        """
        bound = self._library.current()
        model = self._read_store(bound, store_id)
        target = await asyncio.to_thread(_require_image, bound, image)
        resolved_version = version if version is not None else target.version
        if re.fullmatch(IMAGE_VERSION_PATTERN, resolved_version) is None:
            raise _version_invalid(resolved_version)
        manifest = cast(LibraryManifest, bound.manifest().model)
        passport = await asyncio.to_thread(
            release_passport_for_image,
            bound,
            image,
            version=resolved_version,
            library_schema=int(manifest.schema_version),
        )
        return StorePublishPreview(
            store=store_id,
            store_title=model.title,
            image=image,
            version=resolved_version,
            title=target.title,
            anonymous=model.auth.method == "anonymous",
            passport=passport,
        )

    async def catalog(
        self,
        store_id: str,
        *,
        is_cancelled: Callable[[], bool] | None = None,
    ) -> StoreCatalog:
        """Каталог хранилища с отметками наличия шаблона и записи о публикации.

        `is_cancelled` — сигнал отмены чтения (отключение клиента): клиент
        OCI проверяет его между репозиториями, тегами и страницами каталога,
        затем соединение закрывается; файловый клиент читает каталог одним запросом.
        """
        self._ensure_not_demo("catalog")
        bound = self._library.current()
        model = self._read_store(bound, store_id)
        password = self._password_for(store_id, model)
        ca_file = store_ca_file(bound, model)
        timeout = CATALOG_TIMEOUT_S if self._catalog_timeout is None else self._catalog_timeout
        on_progress = _CatalogProgress(self._publish, store_id)
        try:
            async with asyncio.timeout(timeout):
                async with self._opened(model, password, ca_file, store_id=store_id) as client:
                    if model.kind == "oci":
                        releases: Sequence[Any] = cast(
                            Sequence[Any],
                            await client.list_releases(
                                is_cancelled=is_cancelled,
                                on_progress=on_progress,
                            ),
                        )
                    else:
                        releases = cast(Sequence[Any], await client.list_releases())
        except TimeoutError as error:
            raise _catalog_timeout(store_id, timeout) from error
        templates = await self._local_templates()
        records = await asyncio.to_thread(self._publications.list_records, None, store_id, bound.id)
        published_keys = {(record.image, record.version) for record in records}
        items = _catalog_items(model, releases, templates, published_keys)
        return StoreCatalog(store=store_id, checked_at=utcnow(), items=items)

    async def publications(
        self, image: str | None = None, store: str | None = None
    ) -> list[PublicationView]:
        """Записи о публикациях текущей библиотеки с отметкой устаревания.

        Устаревшей считается публикация, у которой хеш описания образа
        разошёлся с текущим, а также публикация образа, которого в библиотеке
        уже нет (подтвердить актуальность нельзя). Новые — первыми.
        """
        bound = self._library.current()
        await asyncio.to_thread(bound.check_external_changes)
        records = await asyncio.to_thread(self._publications.list_records, image, store, bound.id)
        titles = await asyncio.to_thread(_store_titles, bound, {record.store for record in records})
        hashes: dict[str, str | None] = {}
        views: list[PublicationView] = []
        for record in records:
            if record.image not in hashes:
                hashes[record.image] = await asyncio.to_thread(
                    _current_source_hash, bound, record.image
                )
            current_hash = hashes[record.image]
            stale = current_hash is None or record.source_hash != current_hash
            views.append(
                PublicationView(
                    store=record.store,
                    store_title=titles.get(record.store),
                    image=record.image,
                    version=record.version,
                    title=record.title,
                    reference=record.reference,
                    digest=record.digest,
                    size=record.size,
                    published_at=record.published_at,
                    stale=stale,
                )
            )
        views.sort(
            key=lambda item: (item.published_at, item.image, item.version, item.store),
            reverse=True,
        )
        return views

    # --- общие части обработчиков --------------------------------------------

    def _ensure_not_demo(self, action: str) -> None:
        if self._demo:
            raise CodeError(
                ErrorBody(
                    code="system.demo",
                    params={"action": action},
                    technical=f"store action {action} is unavailable in demo mode",
                )
            )

    def _require_sbx(self) -> SbxApi:
        provider = self._client_provider
        client: SbxApi | None = None
        if provider is not None:
            try:
                client = provider()
            except Exception as error:
                _logger.warning("sbx client provider failed: %s", type(error).__name__)
        if client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return client

    def _sbx(self) -> SbxApi | None:
        provider = self._client_provider
        if provider is None:
            return None
        try:
            return provider()
        except Exception as error:
            _logger.warning("sbx client provider failed: %s", type(error).__name__)
            return None

    async def _local_templates(self) -> list[TemplateImage]:
        sbx = self._sbx()
        if sbx is None:
            return []
        try:
            return await asyncio.to_thread(sbx.list_all_templates)
        except (SbxError, OSError) as error:
            _logger.warning("store catalog: cannot list local templates: %s", type(error).__name__)
            return []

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
        if self._store_client_factory is not None:
            return self._store_client_factory(store, password, ca_file)
        return build_store_client(
            store, password=password, ca_file=ca_file, scrubber=self._scrubber
        )

    @staticmethod
    async def _close(client: Any) -> None:
        with contextlib.suppress(Exception):
            await client.aclose()

    @asynccontextmanager
    async def _opened(
        self, store: Store, password: str | None, ca_file: Path | None, *, store_id: str
    ) -> AsyncIterator[Any]:
        """Клиент на время запроса вне операции: пароль в фильтре и закрытие."""
        registered = bool(password and self._scrubber.register(password))
        client: Any = None
        try:
            try:
                try:
                    client = self._make_client(store, password, ca_file)
                except ValueError as error:
                    raise _config_invalid(store_id, error) from error
                yield client
            except CodeError as error:
                raise scrub_error(error, self._scrubber) from error
        finally:
            if client is not None:
                await self._close(client)
            if registered and password:
                self._scrubber.forget(password)

    @asynccontextmanager
    async def _client_ctx(
        self, ctx: OperationContext, bound: Library, store: Store, store_id: str
    ) -> AsyncIterator[Any]:
        """Клиент для обработчика: пароль через `ctx.secret`, закрытие в `finally`."""
        password = self._password_for(store_id, store)
        if password:
            ctx.secret(password)
        ca_file = store_ca_file(bound, store)
        client: Any = None
        try:
            try:
                client = self._make_client(store, password, ca_file)
            except ValueError as error:
                raise _config_invalid(store_id, error) from error
            yield client
        finally:
            if client is not None:
                await self._close(client)

    async def _release_exists(self, client: Any, store: Store, image: str, version: str) -> bool:
        if store.kind == "oci":
            return bool(await client.tag_exists(image, version))
        return bool(await client.release_complete(image, version))

    async def _release_exists_in_store(
        self,
        bound: Library,
        store_id: str,
        store: Store,
        image: str,
        version: str,
    ) -> bool:
        password = self._password_for(store_id, store)
        ca_file = store_ca_file(bound, store)
        async with self._opened(store, password, ca_file, store_id=store_id) as client:
            return await self._release_exists(client, store, image, version)

    def _fetch_dir(self, op_id: str) -> Path:
        data_dir = (
            self._data_dir if self._data_dir is not None else self._publications.directory.parent
        )
        safe_id = re.sub(r"[^A-Za-z0-9_.-]", "_", op_id)
        return data_dir / "registry" / "tmp" / safe_id

    def _push_dir(self, op_id: str) -> Path:
        """Временный каталог публикации кита — тот же корень, что у импорта."""
        return self._fetch_dir(op_id)

    def _kit_dir_for(self, bound: Library, image_id: str) -> Path:
        """Каталог кита образа: через шлюз рендера или в `.studio` библиотеки."""
        if self._kit_dir is not None:
            return self._kit_dir(image_id)
        return bound.root / ".studio" / "images" / image_id / "kit"

    @staticmethod
    def _oci_progress(
        ctx: OperationContext,
        *,
        step_id: str | None = None,
        title: Localized | None = None,
        subject: str = "upload",
    ) -> _UploadProgress:
        return _UploadProgress(ctx, step_id=step_id, title=title, subject=subject)

    @staticmethod
    def _file_progress(ctx: OperationContext) -> Callable[[DownloadProgress], None]:
        def report(progress: DownloadProgress) -> None:
            ctx.progress(progress.done, progress.total, unit="bytes", rate=progress.rate)

        return report


# --- обработчики операций ----------------------------------------------------


async def run_check(
    ctx: OperationContext, service: RegistryOperations, library_id: str, store_id: str
) -> None:
    """Проверка соединения по шагам; сетевые сбои — в шагах, не исключением."""
    bound = service._library.get(library_id)
    model = service._read_store(bound, store_id)
    async with service._client_ctx(ctx, bound, model, store_id) as client:
        for name in _CHECK_STEP_NAMES:
            ctx.step(name, _title(_CHECK_STEP_TITLES[name]), StepStatus.PENDING)
        await ctx.log(f"checking store {store_id}")
        if model.kind == "oci":
            raw_oci = await client.check_steps()
            outcomes = _from_oci_steps(cast(Sequence[StepResult], raw_oci))
        else:
            raw_file = await client.check_steps()
            outcomes = _from_file_steps(cast(Sequence[StoreCheckStep], raw_file))
        by_name = {outcome.name: outcome for outcome in outcomes}
        for name in _CHECK_STEP_NAMES:
            title = _title(_CHECK_STEP_TITLES[name])
            outcome = by_name.get(name) or _CheckStep(
                name=name,
                status="failed",
                code="store.step.skipped",
                params={},
                hint=None,
                error=None,
            )
            ctx.step(name, title, StepStatus.RUNNING)
            status = _CHECK_STATUS.get(outcome.status, StepStatus.FAILED)
            ctx.step(name, title, status, detail=_check_detail(outcome))
            if outcome.error:
                await ctx.log(
                    f"check step {name}: {outcome.code} {outcome.error}", level=LogLevel.WARNING
                )
            elif outcome.status != "ok":
                await ctx.log(
                    f"check step {name}: {outcome.status} {outcome.code}",
                    level=LogLevel.WARNING,
                )


async def run_publish(
    ctx: OperationContext,
    service: RegistryOperations,
    library_id: str,
    store_id: str,
    image: str,
    version: str,
    replace: bool,
) -> None:
    """Публикация выпуска: тар → паспорт → отправка → сверка digest → запись."""
    bound = service._library.get(library_id)
    model = service._read_store(bound, store_id)
    image_model = _require_image(bound, image)
    sbx = service._require_sbx()
    dist_dir = bound.root / ".studio" / "dist"
    tar_path = dist_dir / f"{image}-{version}.tar"
    checksum_path = checksum_path_for(tar_path)
    passport_path = passport_path_for(tar_path)
    token = uuid4().hex[:8]
    temp_tar = dist_dir / f"{image}-{version}.{token}.tmp.tar"
    temp_checksum = dist_dir / f"{image}-{version}.{token}.tmp.sha256"
    temp_passport = dist_dir / f"{image}-{version}.{token}.tmp.txt"
    temps = (temp_tar, temp_checksum, temp_passport)
    size = 0
    digest = ""
    try:
        async with service._client_ctx(ctx, bound, model, store_id) as client:
            ctx.step("prepare", _title(_PUBLISH_STEPS["prepare"]), StepStatus.RUNNING)
            try:
                template_ref = image_template_reference(image, version)
                templates = await call_cli(ctx, sbx, sbx.list_all_templates)
                if not template_for_image_present(templates, image, version):
                    await ctx.log(
                        f"template {template_ref} is not in the sbx store; "
                        f"build image {image} first",
                        level=LogLevel.ERROR,
                    )
                    ctx.step("prepare", _title(_PUBLISH_STEPS["prepare"]), StepStatus.FAILED)
                    raise CodeError(
                        ErrorBody(
                            code="template.not_found",
                            params={"reference": template_ref, "name": image},
                            hints=["template.hint.build_first"],
                            technical=f"template {template_ref} is not in the sbx store",
                        )
                    )
                await asyncio.to_thread(dist_dir.mkdir, parents=True, exist_ok=True)
                ctx.progress(0, None, unit="bytes")
                sandbox = export_sandbox_name(image, ctx.op_id)
                async with _poll_tar_bytes(ctx, temp_tar):
                    await save_sandbox_to_tar(
                        ctx,
                        sbx,
                        name=image,
                        version=version,
                        expected_reference=template_ref,
                        tar_path=temp_tar,
                        sandbox=sandbox,
                    )
                await checkpoint(ctx)
                try:
                    size = await asyncio.to_thread(lambda: temp_tar.stat().st_size)
                except OSError as error:
                    raise CodeError(
                        ErrorBody(
                            code="store.transfer_failed",
                            params={"operation": "prepare"},
                            technical=f"cannot stat release tar: {type(error).__name__}",
                        )
                    ) from error
                hashing_started = time.monotonic()
                digest = await _hash_tar_with_progress(ctx, temp_tar, size)
                hashing_seconds = round(time.monotonic() - hashing_started, 1)
                try:
                    await asyncio.to_thread(write_checksum, temp_checksum, digest, tar_path.name)
                except OSError as error:
                    raise CodeError(
                        ErrorBody(
                            code="store.transfer_failed",
                            params={"operation": "prepare"},
                            technical=f"cannot store release files: {type(error).__name__}",
                        )
                    ) from error
                await ctx.log(f"sha256 {digest[:12]}… in {hashing_seconds} s ({size} bytes)")
                ctx.step(
                    "prepare",
                    _title(_PUBLISH_STEPS["prepare"]),
                    StepStatus.SUCCEEDED,
                    detail={"tar": tar_path.name, "size": size, "sha256": digest},
                )
            except asyncio.CancelledError:
                raise
            except CodeError as error:
                if _is_cancel_error(error, ctx):
                    raise
                ctx.step("prepare", _title(_PUBLISH_STEPS["prepare"]), StepStatus.FAILED)
                raise
            except OSError as error:
                ctx.step("prepare", _title(_PUBLISH_STEPS["prepare"]), StepStatus.FAILED)
                raise CodeError(
                    ErrorBody(
                        code="store.transfer_failed",
                        params={"operation": "prepare"},
                        technical=f"release tar preparation failed: {type(error).__name__}",
                    )
                ) from error

            ctx.step("passport", _title(_PUBLISH_STEPS["passport"]), StepStatus.RUNNING)
            try:
                manifest = cast(LibraryManifest, bound.manifest().model)
                sbx_version = await read_sbx_version(ctx, sbx)
                passport = await asyncio.to_thread(
                    release_passport_for_image,
                    bound,
                    image,
                    version=version,
                    sbx_version=sbx_version,
                    library_schema=int(manifest.schema_version),
                    size=size,
                    sha256=digest,
                )
                tar_passport = _tar_passport_for(
                    passport,
                    template=template_ref,
                    tar_name=tar_path.name,
                )
                await asyncio.to_thread(
                    write_passport, temp_passport, tar_passport, scrubber=service._scrubber
                )
            except CodeError:
                ctx.step("passport", _title(_PUBLISH_STEPS["passport"]), StepStatus.FAILED)
                raise
            except OSError as error:
                ctx.step("passport", _title(_PUBLISH_STEPS["passport"]), StepStatus.FAILED)
                raise CodeError(
                    ErrorBody(
                        code="store.transfer_failed",
                        params={"operation": "passport"},
                        technical=f"cannot store release passport: {type(error).__name__}",
                    )
                ) from error
            ctx.step(
                "passport",
                _title(_PUBLISH_STEPS["passport"]),
                StepStatus.SUCCEEDED,
                detail={
                    "image": passport.image,
                    "version": passport.version,
                    "size": size,
                    "sha256": digest,
                },
            )

            ctx.step("upload", _title(_PUBLISH_STEPS["upload"]), StepStatus.RUNNING)
            try:
                if not replace:
                    exists = await service._release_exists(client, model, image, version)
                    if exists:
                        raise _tag_exists(image, version)
                upload_progress = service._oci_progress(
                    ctx,
                    step_id="upload",
                    title=_title(_PUBLISH_STEPS["upload"]),
                    subject=f"upload {image}:{version}",
                )
                try:
                    if model.kind == "oci":
                        oci_result = await client.publish(
                            temp_tar,
                            image,
                            version,
                            progress=upload_progress,
                            is_cancelled=ctx.cancel.is_set,
                            passport=passport,
                        )
                        reference = str(oci_result.url)
                        digest_value = str(oci_result.digest)
                        size_value = int(oci_result.size)
                    else:
                        file_result = await client.publish(
                            image,
                            version,
                            temp_tar,
                            manifest_json_for_passport(passport),
                            progress=upload_progress.report_download,
                            is_cancelled=ctx.cancel.is_set,
                            overwrite=replace,
                        )
                        reference = str(file_result.url)
                        digest_value = str(file_result.sha256)
                        size_value = int(file_result.size)
                finally:
                    await upload_progress.close()
                await _commit_published_files(
                    temp_tar,
                    temp_checksum,
                    temp_passport,
                    tar_path,
                    checksum_path,
                    passport_path,
                )
            except asyncio.CancelledError:
                raise
            except CodeError as error:
                if _is_cancel_error(error, ctx):
                    raise
                if error.body.params.get("manifestSent") is True:
                    ctx.step(
                        "upload",
                        _title(_PUBLISH_STEPS["upload"]),
                        StepStatus.FAILED,
                        detail={"stage": "verify", "tagSent": True},
                    )
                    await ctx.log(
                        f"tag {image}:{version} was sent to store {store_id}, "
                        f"but publication failed: {error.body.code}",
                        level=LogLevel.ERROR,
                    )
                    await _commit_published_files(
                        temp_tar,
                        temp_checksum,
                        temp_passport,
                        tar_path,
                        checksum_path,
                        passport_path,
                    )
                    raise _publish_stage_error(error, "verify") from error
                ctx.step("upload", _title(_PUBLISH_STEPS["upload"]), StepStatus.FAILED)
                raise
            ctx.step(
                "upload",
                _title(_PUBLISH_STEPS["upload"]),
                StepStatus.SUCCEEDED,
                detail={"reference": reference, "digest": digest_value, "size": size_value},
            )
            await ctx.log(f"uploaded {image}:{version} to store {store_id}: {reference}")

            ctx.step("verify", _title(_PUBLISH_STEPS["verify"]), StepStatus.RUNNING)
            try:
                await _verify_published(client, model, image, version, digest_value, size_value)
            except asyncio.CancelledError:
                raise
            except CodeError as error:
                ctx.step(
                    "verify",
                    _title(_PUBLISH_STEPS["verify"]),
                    StepStatus.FAILED,
                    detail={"stage": "verify", "tagSent": True},
                )
                await ctx.log(
                    f"tag {image}:{version} was sent to store {store_id}, "
                    f"but verification failed: {error.body.code}",
                    level=LogLevel.ERROR,
                )
                raise _publish_stage_error(error, "verify") from error
            ctx.step(
                "verify",
                _title(_PUBLISH_STEPS["verify"]),
                StepStatus.SUCCEEDED,
                detail={"digest": digest_value, "size": size_value},
            )

            ctx.step("record", _title(_PUBLISH_STEPS["record"]), StepStatus.RUNNING)
            publication = Publication(
                library=library_id,
                store=store_id,
                image=image,
                version=version,
                title=image_model.title,
                reference=reference,
                digest=digest_value,
                size=size_value,
                published_at=utcnow(),
                source_hash=source_hash_for_image(image_model),
            )
            try:
                await asyncio.to_thread(service._publications.record, publication)
            except (OSError, CodeError) as error:
                ctx.step(
                    "record",
                    _title(_PUBLISH_STEPS["record"]),
                    StepStatus.FAILED,
                    detail={"stage": "record", "tagSent": True},
                )
                reason = error.body.code if isinstance(error, CodeError) else type(error).__name__
                await ctx.log(
                    f"tag {image}:{version} was sent to store {store_id}, "
                    f"but recording the publication failed: {reason}",
                    level=LogLevel.ERROR,
                )
                raise CodeError(
                    ErrorBody(
                        code="store.record_failed",
                        params={
                            "image": image,
                            "version": version,
                            "store": store_id,
                            "tagSent": True,
                        },
                        hints=["store.hint.record_failed"],
                        technical=(
                            f"tag {image}:{version} is in store {store_id}, "
                            f"but publication record failed: {reason}"
                        ),
                    )
                ) from error
            ctx.step(
                "record",
                _title(_PUBLISH_STEPS["record"]),
                StepStatus.SUCCEEDED,
                detail={"reference": reference, "digest": digest_value},
            )
            await ctx.log(f"published {image}:{version} to store {store_id}: {reference}")
    finally:
        for temp_path in temps:
            with contextlib.suppress(OSError):
                await asyncio.to_thread(temp_path.unlink, missing_ok=True)


async def run_publish_kit(
    ctx: OperationContext,
    service: RegistryOperations,
    library_id: str,
    store_id: str,
    image_id: str,
    version: str,
    replace: bool,
) -> None:
    """Публикация кита v3: сборка OCI-layout образа Buildx → отправка → сверка digest.

    Кит — образ `<образ>-kit:<версия>`; паспорт и запись о публикации не создаются
    (каталог хранилища пропускает образы без паспорта). Временный OCI-layout тар
    лежит в `<data_dir>/registry/tmp/<операция>` и удаляется всегда.
    """
    bound = service._library.get(library_id)
    model = service._read_store(bound, store_id)
    if model.kind != "oci":
        raise _kind_unsupported(model.kind)
    _require_image(bound, image_id)
    kit_dir = service._kit_dir_for(bound, image_id)
    if not (kit_dir / _KIT_DESCRIPTOR_NAME).is_file():
        raise _not_rendered(image_id)
    builder = service._builder
    if builder is None:
        raise CodeError(
            ErrorBody(code="builder.docker_missing", technical="builder is not configured")
        )
    kit_image = _kit_image(image_id)
    tag = f"{kit_image}:{version}"
    workdir = service._push_dir(ctx.op_id)
    try:
        await asyncio.to_thread(workdir.mkdir, parents=True, exist_ok=True)
    except OSError as error:
        raise CodeError(
            ErrorBody(
                code="store.transfer_failed",
                params={"operation": "push"},
                technical=f"cannot create temporary directory: {type(error).__name__}",
            )
        ) from error
    oci_tar = workdir / f"{kit_image}-{version}.oci.tar"
    bridge = LogBridge(ctx, asyncio.get_running_loop())
    try:
        async with service._client_ctx(ctx, bound, model, store_id) as client:
            ctx.step("builder", _title(_PUSH_STEPS["builder"]), StepStatus.RUNNING)
            try:
                state = await asyncio.to_thread(partial(builder.ensure, on_output=bridge.emit))
            except asyncio.CancelledError:
                raise
            except CodeError as error:
                if _is_cancel_error(error, ctx):
                    raise
                ctx.step("builder", _title(_PUSH_STEPS["builder"]), StepStatus.FAILED)
                raise _with_builder_hint(error) from error
            if state.error is not None or not state.running:
                code = state.error.code if state.error is not None else "builder.bootstrap_failed"
                params: Params = (
                    dict(state.error.params)
                    if state.error is not None
                    else {"exitCode": None, "reason": "not_running"}
                )
                ctx.step("builder", _title(_PUSH_STEPS["builder"]), StepStatus.FAILED)
                state_error = CodeError(
                    ErrorBody(
                        code=code,
                        params=params,
                        technical=f"builder {state.name} is not running",
                    )
                )
                raise _with_builder_hint(state_error) from state_error
            ctx.step(
                "builder",
                _title(_PUSH_STEPS["builder"]),
                StepStatus.SUCCEEDED,
                detail={"builder": state.name, "driver": state.driver},
            )
            await checkpoint(ctx)

            ctx.step("build", _title(_PUSH_STEPS["build"]), StepStatus.RUNNING)
            build_started = time.monotonic()
            try:
                await ctx.log(f"building kit image {tag} from rendered kit")
                await asyncio.to_thread(
                    partial(
                        builder.build_kit_oci,
                        kit_dir,
                        tag,
                        oci_tar,
                        on_output=bridge.emit,
                        is_cancelled=ctx.cancel.is_set,
                    )
                )
            except asyncio.CancelledError:
                raise
            except CodeError as error:
                if _is_cancel_error(error, ctx):
                    raise
                ctx.step("build", _title(_PUSH_STEPS["build"]), StepStatus.FAILED)
                raise _with_builder_hint(error) from error
            build_seconds = round(time.monotonic() - build_started, 1)
            try:
                tar_size = await asyncio.to_thread(lambda: oci_tar.stat().st_size)
            except OSError as error:
                ctx.step("build", _title(_PUSH_STEPS["build"]), StepStatus.FAILED)
                raise CodeError(
                    ErrorBody(
                        code="store.transfer_failed",
                        params={"operation": "build"},
                        technical=f"cannot stat kit OCI tar: {type(error).__name__}",
                    )
                ) from error
            ctx.step(
                "build",
                _title(_PUSH_STEPS["build"]),
                StepStatus.SUCCEEDED,
                detail={"tag": tag, "size": tar_size, "seconds": build_seconds},
            )
            await ctx.log(f"built kit image {tag} in {build_seconds} s ({tar_size} bytes)")
            await checkpoint(ctx)

            ctx.step("push", _title(_PUSH_STEPS["push"]), StepStatus.RUNNING)
            try:
                if not replace:
                    exists = await service._release_exists(client, model, kit_image, version)
                    if exists:
                        raise _tag_exists(kit_image, version)
                oci_result = await client.publish(
                    oci_tar,
                    kit_image,
                    version,
                    progress=service._oci_progress(ctx),
                    is_cancelled=ctx.cancel.is_set,
                )
                reference = str(oci_result.url)
                digest_value = str(oci_result.digest)
                size_value = int(oci_result.size)
            except asyncio.CancelledError:
                raise
            except CodeError as error:
                if _is_cancel_error(error, ctx):
                    raise
                ctx.step("push", _title(_PUSH_STEPS["push"]), StepStatus.FAILED)
                raise
            result_detail: Params = {
                "reference": reference,
                "digest": digest_value,
                "size": size_value,
            }
            ctx.step(
                "push",
                _title(_PUSH_STEPS["push"]),
                StepStatus.SUCCEEDED,
                detail=result_detail,
            )
            await ctx.log(
                f"uploaded kit image {kit_image}:{version} to store {store_id}: {reference}"
            )

            ctx.step("verify", _title(_PUSH_STEPS["verify"]), StepStatus.RUNNING)
            try:
                actual = await client.get_manifest_digest(kit_image, version)
                if actual is None:
                    raise CodeError(
                        ErrorBody(
                            code="store.transfer_failed",
                            params={"operation": "verify"},
                            technical="kit manifest is missing after publish",
                        )
                    )
                if str(actual).strip().lower() != digest_value.strip().lower():
                    raise _digest_mismatch(
                        digest_value, str(actual), "kit manifest digest mismatch after publish"
                    )
            except asyncio.CancelledError:
                raise
            except CodeError as error:
                if _is_cancel_error(error, ctx):
                    raise
                ctx.step("verify", _title(_PUSH_STEPS["verify"]), StepStatus.FAILED)
                raise
            ctx.step(
                "verify",
                _title(_PUSH_STEPS["verify"]),
                StepStatus.SUCCEEDED,
                detail=result_detail,
            )
            await ctx.log(
                f"published kit image {kit_image}:{version} to store {store_id}: {reference}"
            )
    finally:
        await close_quietly(bridge)
        with contextlib.suppress(asyncio.CancelledError, OSError):
            await asyncio.to_thread(shutil.rmtree, workdir, ignore_errors=True)


async def run_fetch(
    ctx: OperationContext,
    service: RegistryOperations,
    library_id: str,
    store_id: str,
    image: str,
    version: str,
) -> None:
    """Импорт выпуска: скачивание → проверка → шаблон → образ библиотеки."""
    bound = service._library.get(library_id)
    model = service._read_store(bound, store_id)
    sbx = service._require_sbx()
    workdir = service._fetch_dir(ctx.op_id)
    try:
        await asyncio.to_thread(workdir.mkdir, parents=True, exist_ok=True)
    except OSError as error:
        raise CodeError(
            ErrorBody(
                code="store.transfer_failed",
                params={"operation": "fetch"},
                technical=f"cannot create temporary directory: {type(error).__name__}",
            )
        ) from error
    temp_tar = workdir / f"{image}-{version}.tar"
    try:
        async with service._client_ctx(ctx, bound, model, store_id) as client:
            ctx.step("download", _title(_FETCH_STEPS["download"]), StepStatus.RUNNING)
            try:
                fetched: Any
                if model.kind == "oci":
                    fetched = await client.fetch(
                        image,
                        version,
                        temp_tar,
                        progress=service._oci_progress(ctx),
                        is_cancelled=ctx.cancel.is_set,
                    )
                else:
                    fetched = await client.fetch(
                        image,
                        version,
                        temp_tar,
                        progress=service._file_progress(ctx),
                        is_cancelled=ctx.cancel.is_set,
                    )
            except asyncio.CancelledError:
                raise
            except CodeError as error:
                if _is_cancel_error(error, ctx):
                    raise
                ctx.step("download", _title(_FETCH_STEPS["download"]), StepStatus.FAILED)
                raise
            download_size = _fetched_bytes(fetched)
            ctx.step(
                "download",
                _title(_FETCH_STEPS["download"]),
                StepStatus.SUCCEEDED,
                detail={"size": download_size},
            )
            await ctx.log(
                f"downloaded {image}:{version} from store {store_id} ({download_size} bytes)"
            )

            ctx.step("verify", _title(_FETCH_STEPS["verify"]), StepStatus.RUNNING)
            try:
                if model.kind == "oci":
                    passport = await asyncio.to_thread(
                        _verify_oci_fetch, temp_tar, image, version, cast(FetchResult, fetched)
                    )
                else:
                    passport = await asyncio.to_thread(
                        _verify_file_fetch,
                        temp_tar,
                        image,
                        version,
                        cast(FileStoreFetchResult, fetched),
                    )
            except CodeError:
                ctx.step("verify", _title(_FETCH_STEPS["verify"]), StepStatus.FAILED)
                raise
            ctx.step(
                "verify",
                _title(_FETCH_STEPS["verify"]),
                StepStatus.SUCCEEDED,
                detail={
                    "image": passport.image,
                    "version": passport.version,
                    "title": passport.title,
                },
            )

            ctx.step("load", _title(_FETCH_STEPS["load"]), StepStatus.RUNNING)
            template_ref = image_template_reference(image, version)
            try:
                await load_template_tar(ctx, sbx, str(temp_tar))
                await verify_template_loaded(ctx, sbx, template_ref)
            except asyncio.CancelledError:
                raise
            except CodeError as error:
                if _is_cancel_error(error, ctx):
                    raise
                await ctx.log(f"template load failed: {error.body.code}", level=LogLevel.ERROR)
                ctx.step("load", _title(_FETCH_STEPS["load"]), StepStatus.FAILED)
                exit_code = error.body.params.get("exitCode")
                if (
                    exit_code is None
                    and isinstance(error, SbxError)
                    and error.exit_code is not None
                ):
                    exit_code = error.exit_code
                technical = f"template load failed: {error.body.code}"
                if error.body.technical:
                    technical = f"{technical}: {error.body.technical}"
                raise CodeError(
                    ErrorBody(
                        code="store.template_load_failed",
                        params={
                            "image": image,
                            "version": version,
                            "exitCode": exit_code,
                        },
                        technical=technical,
                        details=list(error.body.details),
                        hints=list(error.body.hints),
                        output=service._scrubber.hide(error.body.output),
                    )
                ) from error
            ctx.step(
                "load",
                _title(_FETCH_STEPS["load"]),
                StepStatus.SUCCEEDED,
                detail={"template": template_ref},
            )
            await ctx.log(f"template {template_ref} loaded")

            ctx.step("image", _title(_FETCH_STEPS["image"]), StepStatus.RUNNING)
            try:
                image_id, created = await asyncio.to_thread(_ensure_image, bound, passport)
            except CodeError:
                ctx.step("image", _title(_FETCH_STEPS["image"]), StepStatus.FAILED)
                raise
            ctx.step(
                "image",
                _title(_FETCH_STEPS["image"]),
                StepStatus.SUCCEEDED,
                detail={"image": image_id, "created": created},
            )
            await ctx.log(
                f"image {image_id} {'created' if created else 'already exists'} in library"
            )
    finally:
        await asyncio.to_thread(shutil.rmtree, workdir, ignore_errors=True)


# --- подготовка тара и проверка публикации ---------------------------------


@asynccontextmanager
async def _poll_tar_bytes(ctx: OperationContext, path: Path) -> AsyncIterator[None]:
    """Сообщает о росте собираемого тара, пока внешняя команда пишет файл."""
    window = _RateWindow()
    last = -1

    async def poll() -> None:
        nonlocal last
        while True:
            try:
                size = (await asyncio.to_thread(path.stat)).st_size
            except OSError:
                size = 0
            if size != last:
                last = size
                rate = window.add(time.monotonic(), size)
                ctx.progress(size, None, unit="bytes", rate=rate)
            await asyncio.sleep(PREPARE_POLL_SECONDS)

    task = asyncio.create_task(poll())
    try:
        yield
    finally:
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task


async def _hash_tar_with_progress(ctx: OperationContext, path: Path, size: int) -> str:
    """Считает sha256 тара блоками, сообщая прогресс в байтах и скользящую скорость."""
    hasher = hashlib.sha256()
    window = _RateWindow()
    done = 0
    last_emit = 0.0
    ctx.progress(0, size, unit="bytes")
    handle = await asyncio.to_thread(path.open, "rb")
    try:
        while True:
            await checkpoint(ctx)
            block = await asyncio.to_thread(handle.read, HASH_CHUNK_BYTES)
            if not block:
                break
            hasher.update(block)
            done += len(block)
            now = time.monotonic()
            if now - last_emit >= HASH_PROGRESS_SECONDS:
                last_emit = now
                ctx.progress(done, size, unit="bytes", rate=window.add(now, done))
    finally:
        with contextlib.suppress(OSError):
            await asyncio.to_thread(handle.close)
    digest = hasher.hexdigest()
    ctx.progress(done, size, unit="bytes", rate=window.add(time.monotonic(), done))
    return digest


# --- проверка публикации и импорта ------------------------------------------


def _tar_passport_for(
    passport: ReleasePassport,
    *,
    template: str,
    tar_name: str,
) -> TarPassport:
    """Локальный паспорт тара раздачи по паспорту выпуска (5.9.1)."""
    # Схема паспорта тара своя (5.9.1): описывает тар и не растёт вместе с паспортом выпуска.
    return TarPassport(
        schema=PASSPORT_SCHEMA,
        image=passport.image,
        version=passport.version,
        title=passport.title,
        agent_kind=passport.agent_kind,
        agent_release=passport.agent_release,
        server_port=passport.server_port,
        network_allow=list(passport.network_allow),
        env=list(passport.env),
        provider=passport.provider,
        certificates=list(passport.certificates),
        sbx_version=passport.sbx_version,
        library_schema=passport.library_schema if passport.library_schema is not None else 1,
        created_at=utcnow(),
        size=passport.size if passport.size is not None else 0,
        sha256=passport.sha256 if passport.sha256 is not None else "",
        template=template,
        tar=tar_name,
    )


async def _commit_published_files(
    temp_tar: Path,
    temp_checksum: Path,
    temp_passport: Path,
    tar_path: Path,
    checksum_path: Path,
    passport_path: Path,
) -> None:
    """Заменяет локальные тар, сумму и паспорт вместе после успешной отправки."""
    replacements = (
        (temp_tar, tar_path, "tar"),
        (temp_checksum, checksum_path, "checksum"),
        (temp_passport, passport_path, "passport"),
    )
    try:
        await asyncio.to_thread(replace_with_backups, replacements)
    except ReplaceFailed as failed:
        raise CodeError(
            ErrorBody(
                code="store.transfer_failed",
                params={"operation": "publish", "stage": failed.stage, "tagSent": True},
                technical=(
                    f"cannot store release files at stage {failed.stage}: "
                    f"{type(failed.error).__name__}"
                ),
            )
        ) from failed


def _publish_stage_error(error: CodeError, stage: str) -> CodeError:
    """Добавляет к ошибке после отправки тега стадию и признак `tagSent`."""
    body = error.body
    params = dict(body.params)
    params["stage"] = stage
    params["tagSent"] = True
    params.pop("manifestSent", None)
    return CodeError(
        ErrorBody(
            code=body.code,
            params=params,
            technical=body.technical,
            details=list(body.details),
            hints=list(body.hints),
            output=body.output,
        )
    )


async def _verify_published(
    client: Any,
    store: Store,
    image: str,
    version: str,
    digest: str,
    size: int,
) -> None:
    """Сверяет выпуск в хранилище после отправки: digest (и размер для файлов)."""
    if store.kind == "oci":
        actual = await client.get_manifest_digest(image, version)
        if actual is None:
            raise CodeError(
                ErrorBody(
                    code="store.transfer_failed",
                    params={"operation": "verify"},
                    technical="manifest is missing after publish",
                )
            )
        if str(actual).strip().lower() != digest.strip().lower():
            raise _digest_mismatch(digest, str(actual), "manifest digest mismatch after publish")
        return
    head = await client.head(image, version)  # outbound: registry.transfer
    if not head.exists:
        raise CodeError(
            ErrorBody(
                code="store.transfer_failed",
                params={"operation": "verify"},
                technical="release tar is missing after publish",
            )
        )
    if head.size is not None and int(head.size) != size:
        raise _digest_mismatch(str(size), str(head.size), "release size mismatch after publish")
    if not head.sha256:
        raise CodeError(
            ErrorBody(
                code="store.checksum_missing",
                params={"image": image, "version": version},
                technical="release checksum is missing after publish",
            )
        )
    if str(head.sha256).strip().lower() != digest.strip().lower():
        raise _digest_mismatch(digest, str(head.sha256), "release checksum mismatch after publish")


def _verify_oci_fetch(
    tar_path: Path, image: str, version: str, fetched: FetchResult
) -> ReleasePassport:
    passport = fetched.passport
    if passport is None:
        raise _passport_invalid(image, version, "passport labels are missing")
    if passport.image != image or passport.version != version:
        raise _passport_invalid(image, version, "passport image or version does not match")
    try:
        layout = OciLayout(tar_path)
    except OciLayoutError as error:
        raise _layout_error(error) from error
    try:
        if layout.manifest_digest != fetched.digest:
            raise _digest_mismatch(
                fetched.digest, layout.manifest_digest, "manifest digest mismatch"
            )
        try:
            layout_passport = passport_from_config(layout.config_data)
        except ValueError:
            layout_passport = None
        if layout_passport != passport:
            raise _passport_invalid(
                image, version, "passport in layout does not match the registry labels"
            )
        total = len(layout.manifest_bytes) + sum(
            item.size for item in unique_blob_descriptors(layout.config, layout.layers)
        )
        if total != fetched.size:
            raise _digest_mismatch(str(fetched.size), str(total), "layout content size mismatch")
        try:
            tar_size = tar_path.stat().st_size
        except OSError as error:
            raise CodeError(
                ErrorBody(
                    code="store.transfer_failed",
                    params={"operation": "verify"},
                    technical=f"cannot stat fetched tar: {type(error).__name__}",
                )
            ) from error
        if tar_size != fetched.tar_size:
            raise _digest_mismatch(str(fetched.tar_size), str(tar_size), "layout tar size mismatch")
    except OciLayoutError as error:
        raise _layout_error(error) from error
    finally:
        layout.close()
    return passport


def _verify_file_fetch(
    tar_path: Path, image: str, version: str, fetched: FileStoreFetchResult
) -> ReleasePassport:
    if not fetched.manifest:
        raise _passport_invalid(image, version, "release manifest is missing")
    try:
        passport = ReleasePassport.model_validate(fetched.manifest)
    except (ValidationError, ValueError, TypeError) as error:
        raise _passport_invalid(image, version, "release passport is invalid") from error
    if passport.image != image or passport.version != version:
        raise _passport_invalid(image, version, "passport image or version does not match")
    if (
        passport.sha256 is not None
        and passport.sha256.strip().lower() != fetched.sha256.strip().lower()
    ):
        raise _digest_mismatch(
            passport.sha256, fetched.sha256, "passport sha256 does not match downloaded tar"
        )
    if passport.size is not None and passport.size != fetched.size:
        raise _digest_mismatch(
            str(passport.size), str(fetched.size), "passport size does not match downloaded tar"
        )
    try:
        tar_size = tar_path.stat().st_size
    except OSError as error:
        raise CodeError(
            ErrorBody(
                code="store.transfer_failed",
                params={"operation": "verify"},
                technical=f"cannot stat fetched tar: {type(error).__name__}",
            )
        ) from error
    if tar_size != fetched.size:
        raise _digest_mismatch(str(fetched.size), str(tar_size), "downloaded tar size mismatch")
    return passport


def _ensure_image(bound: Library, passport: ReleasePassport) -> tuple[str, bool]:
    return ensure_image_from_passport(bound, passport)


def _catalog_items(
    store: Store,
    releases: Sequence[Any],
    templates: Sequence[TemplateImage],
    published_keys: set[tuple[str, str]],
) -> list[CatalogItem]:
    items: list[CatalogItem] = []
    if store.kind == "oci":
        oci_releases = cast(Sequence[ReleaseInfo], releases)
        for oci_release in oci_releases:
            image, version = oci_release.image, oci_release.version
            items.append(
                CatalogItem(
                    image=image,
                    version=version,
                    title=oci_release.title or None,
                    size=oci_release.size,
                    created_at=oci_release.created_at,
                    digest=oci_release.digest,
                    reference=oci_reference_url(store, oci_release.repository, oci_release.tag),
                    present=template_for_image_present(templates, image, version),
                    published=(image, version) in published_keys,
                )
            )
    else:
        file_releases = cast(Sequence[FileStoreRelease], releases)
        for file_release in file_releases:
            image, version = file_release.image, file_release.version
            reference = file_release.reference or file_release_reference(store, image, version)
            items.append(
                CatalogItem(
                    image=image,
                    version=version,
                    title=file_release.title,
                    size=file_release.size,
                    created_at=_format_created(file_release.created_at),
                    digest=file_release.digest or file_release.sha256,
                    reference=reference,
                    present=template_for_image_present(templates, image, version),
                    published=(image, version) in published_keys,
                )
            )
    items.sort(key=lambda item: (item.image, item.version, item.reference))
    return items


def _format_created(value: datetime | None) -> str | None:
    return format_utc(value) if value is not None else None


def _store_titles(bound: Library, store_ids: set[str]) -> dict[str, str | None]:
    titles: dict[str, str | None] = {}
    for store_id in sorted(store_ids):
        try:
            document = bound.read_document("store", store_id, check_changes=False)
        except (CodeError, OSError):
            titles[store_id] = None
            continue
        titles[store_id] = cast(Store, document.model).title
    return titles


def _current_source_hash(bound: Library, image: str) -> str | None:
    try:
        document = bound.read_document("image", image, check_changes=False)
    except (CodeError, OSError):
        return None
    return source_hash_for_image(cast(Image, document.model))


def _from_oci_steps(steps: Sequence[StepResult]) -> list[_CheckStep]:
    return [
        _CheckStep(
            name=step.name,
            status=step.status.value,
            code=step.code,
            params=dict(step.params),
            hint=step.hint,
            error=step.error,
        )
        for step in steps
    ]


def _from_file_steps(steps: Sequence[StoreCheckStep]) -> list[_CheckStep]:
    return [
        _CheckStep(
            name=step.code,
            status=step.status,
            code=step.explanation.code,
            params=dict(step.explanation.params),
            hint=step.hint,
            error=None,
        )
        for step in steps
    ]


def _check_detail(step: _CheckStep) -> Params:
    detail: Params = {"status": step.status, "code": step.code}
    if step.params:
        detail["params"] = step.params
    if step.hint is not None:
        detail["hint"] = step.hint
    if step.status == "requires_auth":
        # Шаг успешен, но интерфейс показывает его предупреждением: не хватает входа.
        detail["authRequired"] = True
    return detail


def _fetched_bytes(fetched: Any) -> int:
    value = getattr(fetched, "tar_size", None)
    if isinstance(value, int):
        return value
    size = getattr(fetched, "size", 0)
    return int(size) if isinstance(size, int) else 0


def _require_image(bound: Library, image: str) -> Image:
    if re.fullmatch(IMAGE_NAME_PATTERN, image) is None:
        raise _image_not_found(image)
    try:
        document = bound.read_document("image", image)
    except (CodeError, OSError) as error:
        raise _image_not_found(image) from error
    return cast(Image, document.model)


# --- очистка временных каталогов --------------------------------------------


def cleanup_stale_tmp(
    data_dir: Path,
    *,
    max_age: float = REGISTRY_TMP_MAX_AGE_S,
    now: float | None = None,
) -> int:
    """Удаляет записи ``<data_dir>/registry/tmp`` старше ``max_age`` секунд.

    Возвращает число удалённых записей верхнего уровня. Ошибки чтения и
    удаления журналируются и не поднимаются: очистка при старте ядра не
    должна мешать запуску. Каталог удаляется, только если старше порога всё
    его содержимое, — идущий импорт с более свежими файлами остаётся.
    """
    tmp_dir = data_dir / "registry" / "tmp"
    if not tmp_dir.is_dir():
        return 0
    reference = time.time() if now is None else now
    try:
        entries = list(os.scandir(tmp_dir))
    except OSError as error:
        _logger.warning("registry tmp cleanup: cannot read directory: %s", type(error).__name__)
        return 0
    removed = 0
    for entry in entries:
        try:
            path = Path(entry.path)
            if reference - _newest_mtime(path) <= max_age:
                continue
            if entry.is_dir(follow_symlinks=False):
                shutil.rmtree(path)
            else:
                os.unlink(path)
            removed += 1
        except OSError as error:
            _logger.warning(
                "registry tmp cleanup: cannot remove %s: %s",
                entry.name,
                type(error).__name__,
            )
    return removed


def _newest_mtime(path: Path) -> float:
    """Самая свежая метка времени в записи (без перехода по символическим ссылкам)."""
    newest = path.lstat().st_mtime
    if path.is_symlink() or not path.is_dir():
        return newest
    try:
        children = list(os.scandir(path))
    except OSError:
        return newest
    for child in children:
        try:
            newest = max(newest, _newest_mtime(Path(child.path)))
        except OSError:
            continue
    return newest


def _title(code: str) -> Localized:
    return Localized(code=code)


def _is_cancel_error(error: CodeError, ctx: OperationContext) -> bool:
    return ctx.cancel.is_set() or error.body.code == "store.transfer_cancelled"


def _with_builder_hint(error: CodeError) -> CodeError:
    """Добавляет подсказку к ошибке сборщика buildx, если её ещё нет."""
    if error.body.hints:
        return error
    hint = _BUILDER_HINTS.get(error.body.code)
    if hint is None:
        return error
    body = error.body
    return CodeError(
        ErrorBody(
            code=body.code,
            params=dict(body.params),
            technical=body.technical,
            details=list(body.details),
            hints=[hint],
            output=body.output,
        )
    )


def _kit_image(image_id: str) -> str:
    """Имя образа кита в хранилище: `<образ>-kit` (CH-25)."""
    return f"{image_id}-kit"


def _not_rendered(image_id: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="render.not_rendered",
            params={"name": image_id},
            hints=["render.hint.render_first"],
            technical=f"kit descriptor is missing for image {image_id}",
        )
    )


def _kind_unsupported(kind: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="store.kind_unsupported",
            params={"kind": kind},
            technical=f"kit publication is supported only for OCI stores, got kind={kind}",
        )
    )


def _store_not_found(store_id: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="store.not_found",
            params={"value": store_id},
            technical=f"store {store_id} not found in library",
        )
    )


def _image_not_found(image: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="render.image_not_found",
            params={"name": image},
            technical=f"image {image} not found",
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


def _tag_exists(image: str, version: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="store.tag_exists",
            params={"image": image, "version": version},
            hints=["store.hint.tag_exists"],
            technical=f"tag {image}:{version} already exists in the store",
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


def _digest_mismatch(expected: str, actual: str, technical: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="store.digest_mismatch",
            params={"expected": expected, "actual": actual},
            technical=technical,
        )
    )


def _layout_error(error: OciLayoutError) -> CodeError:
    params: Params = {}
    if error.expected is not None:
        params["expected"] = error.expected
    if error.actual is not None:
        params["actual"] = error.actual
    return CodeError(ErrorBody(code=error.code, params=params, technical=error.reason))


def _catalog_timeout(store_id: str, timeout: float) -> CodeError:
    return CodeError(
        ErrorBody(
            code="store.catalog_timeout",
            params={"store": store_id, "timeout": max(1, math.ceil(timeout))},
            technical=f"store {store_id} catalog read timed out after {timeout:g} s",
        )
    )


def _config_invalid(store_id: str, error: BaseException) -> CodeError:
    return CodeError(
        ErrorBody(
            code="store.config_invalid",
            params={"store": store_id, "reason": type(error).__name__},
            technical=(
                f"store {store_id} configuration is invalid: {type(error).__name__}: {error}"
            ),
        )
    )


def _credential_failed(target: str, error: BaseException | None) -> CodeError:
    reason = credential_failure_reason(target, error)
    if isinstance(error, CodeError):
        detail = error.body.code
    elif error is not None:
        detail = type(error).__name__
    else:
        detail = "unavailable"
    return CodeError(
        ErrorBody(
            code="store.credential_failed",
            params={"reason": reason},
            technical=f"store credential {target} failed: {reason} ({detail})",
            hints=["store.hint.credential_failed"],
        )
    )


__all__ = [
    "CATALOG_TIMEOUT_S",
    "REGISTRY_TMP_MAX_AGE_S",
    "TOPIC_CATALOG_PROGRESS",
    "CatalogItem",
    "PublicationView",
    "RegistryOperations",
    "StoreCatalog",
    "StorePublishPreview",
    "cleanup_stale_tmp",
    "run_check",
    "run_fetch",
    "run_publish",
    "run_publish_kit",
]
