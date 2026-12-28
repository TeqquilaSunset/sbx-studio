"""Операции рендера: `image.render`, `image.validate`, `library.check` (T-1.6.5).

Шаги и журнал по каждому шагу (10.6.2, FR-GEN-02). Чистая функция рендера не
касается диска и сети; всё побочное — здесь: чтение библиотеки через протокол,
живые метаданные выпусков, скачивание ассетов, запись кита. Реализации
протоколов (двигатель операций, HTTP-клиент `platform.http`) подставляет
композиция в `app/`; тесты — свои заглушки.
"""

from __future__ import annotations

import asyncio
import hashlib
import re
import shutil
import time
from collections.abc import Mapping
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from pydantic import JsonValue

from sbx_studio.catalogs.models import AssetArch, Catalog, Release, ToolRecord, VersionKind
from sbx_studio.library.models import IMAGE_NAME_PATTERN, Image
from sbx_studio.ops.models import LogLevel, Operation, StepStatus
from sbx_studio.render.file import (
    MAX_CONTENT_BYTES,
    RenderFile,
    decode_render_file,
    resolve_kit_file,
)
from sbx_studio.render.ports import (
    AssetFetcher,
    AssetRef,
    AssetStore,
    CertificateSource,
    GroupSource,
    LibraryChecker,
    LibraryPort,
    MetadataFetcher,
    OperationContext,
    OperationEngine,
    ProviderSource,
)
from sbx_studio.render.render import RenderResult, certificate_target, render_image
from sbx_studio.render.sources import SourceInputs
from sbx_studio.render.sources import source_inputs as build_source_inputs
from sbx_studio.render.validate import validate_kit
from sbx_studio.render.versions import (
    apply_tool_overrides,
    metadata_url,
    parse_dotnet_metadata,
    pinned_tool_version,
    validate_params,
    version_param_name,
)
from sbx_studio.render.writer import (
    previous_kit_dir,
    read_manifest_json,
    verify_kit,
    write_kit,
)
from sbx_studio.shared.models import DownloadProgress
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized

#: Ревизия рендера для чтения манифеста и файла кита: текущая или архивная.
RenderRevision = Literal["current", "previous"]

#: Такт, с которым журнал операции выгребает строки о прогрессе загрузки.
PROGRESS_PUMP_SEC = 0.2
#: Строка состояния загрузки — не чаще, чем раз в секунду, и при смене состояния.
PROGRESS_LOG_INTERVAL_SEC = 1.0

_RENDER_STEP_TITLES: dict[str, str] = {
    "load": "step.render.load",
    "resolve": "step.render.resolve",
    "render": "step.render.render",
    "assets": "step.render.assets",
    "write": "step.render.write",
    "verify": "step.render.verify",
}

# Схема файловых ассетов (сертификаты библиотеки): источник — файл, не сеть.
_FILE_SCHEME = "file:"


@dataclass(frozen=True)
class LibraryInputs:
    """Входы рендера из библиотеки: описание плюс разрешённые ссылки."""

    name: str
    image: Image
    groups: list[GroupSource]
    provider: ProviderSource | None
    certificates: list[CertificateSource]


class RenderService:
    """Служба рендера: операции `image.render`, `image.validate`, `library.check`."""

    def __init__(
        self,
        *,
        engine: OperationEngine,
        library: LibraryPort,
        catalog: Catalog,
        studio_dir: Path,
        asset_store: AssetStore | None = None,
        asset_fetcher: AssetFetcher | None = None,
        metadata_fetcher: MetadataFetcher | None = None,
        library_checker: LibraryChecker | None = None,
        arch: AssetArch = AssetArch.X64,
        verify_assets: bool = True,
        scrubber: SecretScrubber | None = None,
    ) -> None:
        self._engine = engine
        self._library = library
        self._catalog = catalog
        self._studio_dir = studio_dir
        self._asset_store = asset_store
        self._asset_fetcher = asset_fetcher
        self._metadata_fetcher = metadata_fetcher
        self._library_checker = library_checker
        self._arch = arch
        self._scrubber = scrubber if scrubber is not None else SecretScrubber()
        # В демо-режиме ассеты — имитация загрузки: их байты не совпадают с
        # контрольными суммами каталога, поэтому проверяются только файлы кита.
        self._verify_assets = verify_assets

    def kit_dir(self, name: str) -> Path:
        """Каталог кита образа: `<библиотека>/.studio/images/<имя>/kit/` (5.2.6)."""
        return self._studio_dir / "images" / name / "kit"

    def previous_dir(self, name: str) -> Path:
        """Каталог архива предыдущего рендера: `<библиотека>/.studio/images/<имя>/previous-kit/`."""
        return previous_kit_dir(self.kit_dir(name))

    def _render_root(self, name: str, revision: RenderRevision) -> Path:
        return self.previous_dir(name) if revision == "previous" else self.kit_dir(name)

    def asset_cached(self, digest: str) -> bool:
        """Есть ли файл ассета в кэше хоста (предпроверка сборки, T-2.3.2)."""
        if self._asset_store is None:
            return False
        return self._asset_store.locate(digest) is not None

    def asset_ready(self, name: str, target: str, digest: str, algorithm: str) -> bool:
        """Загрузка не потребуется: ассет уже в ките с нужным хешем или в кэше хоста.

        Чтение большого файла хешируется — вызывать в потоке.
        """
        if self.asset_cached(digest):
            return True
        return _file_matches(self.place_asset(name, target), digest, algorithm)

    def validate_image(self, name: str) -> list[Issue]:
        """Замечания проверки библиотеки по самому образу: схема, значения, ссылки."""
        self.ensure_image(name)
        file = f"images/{name}.yaml"
        return [issue for issue in self._library.validate_issues() if issue.file == file]

    async def run_in_operation(
        self,
        ctx: OperationContext,
        name: str,
        *,
        tool_overrides: Mapping[str, str] | None = None,
    ) -> None:
        """Рендер внутри чужой операции; подмены версий действуют только на кит."""
        await _run_render(ctx, self, name, tool_overrides=tool_overrides)

    def source_inputs(self, name: str) -> SourceInputs:
        """Текущие хеши состава образа по документу библиотеки (FR-IMG-17)."""
        inputs = self.resolve_inputs(name)
        return build_source_inputs(
            image=inputs.image,
            groups=inputs.groups,
            provider=inputs.provider,
            certificates=inputs.certificates,
        )

    def validate_tool_overrides(self, name: str, overrides: Mapping[str, str]) -> None:
        """Проверка подмен версий инструментов при подаче сборки (T-3.9.7)."""
        if not overrides:
            return
        image = self.ensure_image(name)
        entries: dict[str, dict[str, JsonValue] | None] = {}
        for entry in image.tools:
            tool_name, options = _tool_entry(entry)
            if tool_name:
                entries[tool_name] = options
        for tool, version in overrides.items():
            record = self._catalog.tools.get(tool)
            valid = record is not None and tool in entries
            if valid:
                assert record is not None  # для проверки типов; valid уже это гарантирует
                valid = record.version_kind in (
                    VersionKind.METADATA,
                    VersionKind.RELEASE_TABLE,
                )
            if valid:
                assert record is not None
                param_name = version_param_name(record)
                if param_name is None:
                    valid = False
                else:
                    params: dict[str, JsonValue] = {
                        **record.default_params,
                        **(entries[tool] or {}),
                        param_name: version,
                    }
                    try:
                        validate_params(record, params)
                    except CodeError:
                        valid = False
            if not valid:
                raise CodeError(
                    ErrorBody(
                        code="pipeline.override_invalid",
                        params={"name": name, "tool": tool},
                        details=[
                            Issue(
                                key=f"toolOverrides.{tool}",
                                code="tool.version_invalid",
                                params={"version": version},
                            )
                        ],
                        technical=f"tool override for {tool} is invalid for image {name}",
                    )
                )

    @property
    def verify_assets(self) -> bool:
        """Проверять ли хеши ассетов кита (ложь — только для имитации загрузки)."""
        return self._verify_assets

    async def submit_render(self, name: str) -> Operation:
        """Запустить операцию рендера; образ должен существовать."""
        self.ensure_image(name)
        return self._engine.submit(
            lambda ctx: _run_render(ctx, self, name),
            type="image.render",
            title=Localized(code="op.image.render", params={"name": name}),
            object=name,
            cancellable=True,
            params={"name": name},
        )

    async def submit_validate(self, name: str) -> Operation:
        """Запустить операцию проверки перед сборкой; образ должен существовать."""
        self.ensure_image(name)
        return self._engine.submit(
            lambda ctx: _run_validate(ctx, self, name),
            type="image.validate",
            title=Localized(code="op.image.validate", params={"name": name}),
            object=name,
            cancellable=True,
            params={"name": name},
        )

    async def submit_library_check(self) -> Operation:
        """Запустить проверку библиотеки (обработчик пакета библиотеки, через протокол)."""
        return self._engine.submit(
            lambda ctx: _run_library_check(ctx, self),
            type="library.check",
            title=Localized(code="op.library.check"),
            cancellable=True,
            params={},
        )

    def ensure_image(self, name: str) -> Image:
        """Описание образа по имени; не найден или имя неверно — render.image_not_found."""
        if not re.fullmatch(IMAGE_NAME_PATTERN, name):
            raise _image_not_found(name)
        try:
            return self._library.image(name)
        except (CodeError, FileNotFoundError, OSError) as error:
            raise _image_not_found(name) from error

    def resolve_inputs(self, name: str) -> LibraryInputs:
        """Разобрать ссылки образа: группы, провайдер, сертификаты (4.5.4, шаг 1)."""
        image = self.ensure_image(name)
        group_ids = list(image.network.groups)
        provider: ProviderSource | None = None
        if image.provider:
            provider = self._library.provider(image.provider)
            for group_id in provider.model.network.groups:
                if group_id not in group_ids:
                    group_ids.append(group_id)
        groups = self._library.network_groups(group_ids)
        cert_names = list(image.certificates)
        if provider is not None:
            for cert_name in provider.model.certificates:
                if cert_name not in cert_names:
                    cert_names.append(cert_name)
        certificates = [self._library.certificate(cert_name) for cert_name in cert_names]
        return LibraryInputs(
            name=name, image=image, groups=groups, provider=provider, certificates=certificates
        )

    async def resolve_metadata(
        self, ctx: OperationContext, inputs: LibraryInputs
    ) -> dict[str, Release]:
        """Живые метаданные для инструментов, чей выпуск не закреплён в каталоге.

        Закреплённая версия берётся из параметров образа; адрес — `versionSource`
        записи с подставленным каналом; запрос делает `MetadataFetcher`
        (реализация — `platform.http`, 4.13.1).
        """
        resolved: dict[str, Release] = {}
        for entry in inputs.image.tools:
            tool_name, options = _tool_entry(entry)
            record = self._catalog.tools.get(tool_name)
            if record is None:
                continue  # неизвестный инструмент отдаёт ошибку чистый рендер
            params: dict[str, JsonValue] = {**record.default_params, **(options or {})}
            validate_params(record, params)
            pinned = pinned_tool_version(record, params)
            if pinned is None or _in_catalog(record, pinned):
                continue
            url = metadata_url(record, pinned, self._arch)
            release = await self._fetch_metadata(ctx, record, pinned, url)
            resolved[record.id] = release
        return resolved

    async def _fetch_metadata(
        self, ctx: OperationContext, record: ToolRecord, version: str, url: str
    ) -> Release:
        if self._metadata_fetcher is None:
            raise CodeError(
                ErrorBody(
                    code="render.metadata_unavailable",
                    params={"tool": record.id, "version": version},
                    technical="no metadata fetcher configured",
                )
            )
        await ctx.log(f"fetching release metadata for {record.id} {version} from {url}")
        payload = await self._metadata_fetcher.fetch_json(url)
        return parse_dotnet_metadata(payload, record, version, self._arch)

    def read_manifest(self, name: str, revision: RenderRevision = "current") -> dict[str, object]:
        """`render.json` выбранного рендера; нет его — render.not_rendered или previous_missing."""
        self.ensure_image(name)
        root = self._render_root(name, revision)
        try:
            return read_manifest_json(root)
        except (OSError, ValueError) as error:
            previous = revision == "previous"
            raise CodeError(
                ErrorBody(
                    code="render.previous_missing" if previous else "render.not_rendered",
                    params={"name": name},
                    technical=(
                        f"no previous render manifest for image {name}: {error}"
                        if previous
                        else f"no render manifest for image {name}: {error}"
                    ),
                )
            ) from error

    def read_file(
        self, name: str, relative: str, revision: RenderRevision = "current"
    ) -> RenderFile:
        """Файл кита для предпросмотра (FR-IMG-07): только из outputs выбранного рендера.

        Содержание пропускается через фильтр сокрытия и в журнал ядра не пишется.
        """
        self.ensure_image(name)
        root = self._render_root(name, revision)
        normalized, target = resolve_kit_file(root, relative)
        manifest = self.read_manifest(name, revision)
        outputs = manifest.get("outputs")
        if not isinstance(outputs, dict) or normalized not in outputs:
            raise _file_not_found(normalized)
        if not target.is_file():
            raise _file_not_found(normalized)
        try:
            with target.open("rb") as handle:
                data = handle.read(MAX_CONTENT_BYTES + 1)
        except OSError as error:
            raise _file_not_found(normalized) from error
        truncated = len(data) > MAX_CONTENT_BYTES
        render_file = decode_render_file(normalized, data[:MAX_CONTENT_BYTES], truncated=truncated)
        # Значения ключей скрываются фильтром ядра, как в отчёте рендера (10.23).
        return render_file.model_copy(update={"content": self._scrubber.hide(render_file.content)})

    def place_asset(self, name: str, target: str) -> Path:
        """Целевой путь ассета в каталоге кита (target — относительный путь ассета)."""
        return self.kit_dir(name) / target


def _image_not_found(name: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="render.image_not_found",
            params={"name": name},
            technical=f"image {name} not found",
        )
    )


def _file_not_found(path: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="render.file_not_found",
            params={"path": path},
            technical=f"kit file {path!r} is missing or not in the render outputs",
        )
    )


def _in_catalog(record: ToolRecord, version: str) -> bool:
    return any(release.version == version for release in record.releases)


def _tool_entry(entry: object) -> tuple[str, dict[str, JsonValue] | None]:
    """Инструмент образа: имя или `{имя: параметры}`; повтор логики чистого рендера."""
    if isinstance(entry, str):
        return entry, None
    if isinstance(entry, dict) and len(entry) == 1:
        tool_name, options = next(iter(entry.items()))
        if isinstance(options, dict):
            return str(tool_name), dict(options)
        return str(tool_name), None
    return "", None


def _step_title(id: str) -> Localized:  # noqa: A002 - имя шага совпадает с контрактом ops
    return Localized(code=_RENDER_STEP_TITLES.get(id, f"step.{id}"))


async def _checkpoint(ctx: OperationContext) -> None:
    """Точка отмены: движок даёт обработчику время на завершение (10.6.6)."""
    if ctx.cancel.is_set():
        raise asyncio.CancelledError


async def _run_render(
    ctx: OperationContext,
    service: RenderService,
    name: str,
    *,
    tool_overrides: Mapping[str, str] | None = None,
) -> None:
    await _checkpoint(ctx)
    ctx.step("load", _step_title("load"), StepStatus.RUNNING)
    # Чтение YAML библиотеки и хеширование — в потоке: цикл событий не замирает (10.3.1).
    inputs = await asyncio.to_thread(service.resolve_inputs, name)
    if tool_overrides:
        inputs = replace(
            inputs,
            image=apply_tool_overrides(inputs.image, tool_overrides, catalog=service._catalog),
        )
    await ctx.log(
        f"image {name} v{inputs.image.version}: agent={inputs.image.agent.kind},"
        f" tools={list(inputs.image.tools)},"
        f" groups={[group.name for group in inputs.groups]},"
        f" certificates={[cert.name for cert in inputs.certificates]}"
    )
    ctx.step(
        "load",
        _step_title("load"),
        StepStatus.SUCCEEDED,
        detail={"groups": len(inputs.groups), "certificates": len(inputs.certificates)},
    )

    await _checkpoint(ctx)
    ctx.step("resolve", _step_title("resolve"), StepStatus.RUNNING)
    metadata = await service.resolve_metadata(ctx, inputs)
    ctx.step(
        "resolve", _step_title("resolve"), StepStatus.SUCCEEDED, detail={"metadata": len(metadata)}
    )

    await _checkpoint(ctx)
    ctx.step("render", _step_title("render"), StepStatus.RUNNING)
    result = render_image(
        name=name,
        image=inputs.image,
        catalog=service._catalog,
        groups=inputs.groups,
        provider=inputs.provider,
        certificates=inputs.certificates,
        metadata_releases=metadata,
    )
    await ctx.log(f"rendered {len(result.files)} files, {len(result.assets)} assets")
    ctx.step(
        "render",
        _step_title("render"),
        StepStatus.SUCCEEDED,
        detail={"files": len(result.files), "assets": len(result.assets)},
    )

    await _checkpoint(ctx)
    ctx.step("assets", _step_title("assets"), StepStatus.RUNNING)
    missing = await _place_assets(ctx, service, result, inputs.certificates)
    ctx.step(
        "assets",
        _step_title("assets"),
        StepStatus.SUCCEEDED,
        detail={"assets": len(result.assets), "missing": missing},
    )

    await _checkpoint(ctx)
    ctx.step("write", _step_title("write"), StepStatus.RUNNING)
    report = await asyncio.to_thread(write_kit, service.kit_dir(name), result)
    await ctx.log(
        f"kit written: {len(report.written)} written, {len(report.unchanged)} unchanged,"
        f" {len(report.removed)} removed"
    )
    ctx.step(
        "write",
        _step_title("write"),
        StepStatus.SUCCEEDED,
        detail={"written": len(report.written), "unchanged": len(report.unchanged)},
    )

    await _checkpoint(ctx)
    ctx.step("verify", _step_title("verify"), StepStatus.RUNNING)
    # Ассеты проверяются по хешам, только когда все на месте и они настоящие:
    # без загрузчика они честно помечены «missing», в демо-режиме — имитация
    # (NFR-PKG-05); в обоих случаях проверяются только файлы кита.
    if not await asyncio.to_thread(
        verify_kit,
        service.kit_dir(name),
        result,
        with_assets=service.verify_assets and missing == 0,
    ):
        raise CodeError(
            ErrorBody(
                code="render.verify_failed",
                params={"name": name},
                technical="files on disk do not match the render manifest hashes",
            )
        )
    await ctx.log(
        "re-render check: files match manifest hashes"
        + (", no file changed" if report.clean else "")
    )
    ctx.step(
        "verify", _step_title("verify"), StepStatus.SUCCEEDED, detail={"unchanged": report.clean}
    )


async def _place_assets(
    ctx: OperationContext,
    service: RenderService,
    result: RenderResult,
    certificates: list[CertificateSource],
) -> int:
    """Ассеты в каталог кита: из кэша на хосте или скачиванием; возвращает число нехватающих.

    Файловые ассеты (сертификаты, источник `file:`) копируются из библиотеки.
    Хеширование и копирование больших файлов — в потоке: цикл событий свободен.
    Кэш переиспользуется только с совпадающим хешем; битый файл удаляется.
    """
    kit_dir = service.kit_dir(result.name)
    cert_paths = {certificate_target(cert.name): cert.path for cert in certificates}
    missing = 0
    total = len(result.assets)
    for index, asset in enumerate(result.assets, start=1):
        await _checkpoint(ctx)
        destination = kit_dir / asset.target
        if await asyncio.to_thread(_file_matches, destination, asset.digest, asset.algorithm):
            await ctx.log(f"asset {asset.target}: already present")
        elif asset.url.startswith(_FILE_SCHEME):
            source = cert_paths.get(asset.target)
            if source is not None and await asyncio.to_thread(source.is_file):
                kit_dir.mkdir(parents=True, exist_ok=True)
                destination.parent.mkdir(parents=True, exist_ok=True)
                await asyncio.to_thread(shutil.copyfile, source, destination)
                await ctx.log(f"asset {asset.target}: copied from library")
            else:
                missing += 1
                await ctx.log(
                    f"asset {asset.target}: missing (certificate source not found)",
                    level=LogLevel.WARNING,
                )
        else:
            cached = (
                await _locate_valid(service._asset_store, asset) if service._asset_store else None
            )
            if cached is not None:
                kit_dir.mkdir(parents=True, exist_ok=True)
                destination.parent.mkdir(parents=True, exist_ok=True)
                await asyncio.to_thread(shutil.copyfile, cached, destination)
                await ctx.log(f"asset {asset.target}: copied from cache")
            elif service._asset_fetcher is not None:
                await _fetch_asset(ctx, service._asset_fetcher, asset, destination)
                if service._asset_store is not None and service.verify_assets:
                    # Скачанное пополняет кеш хоста: другой образ с тем же ассетом
                    # больше не выйдет в сеть. Ассеты демо — имитация, в кеш не идут.
                    await asyncio.to_thread(service._asset_store.store, asset.digest, destination)
                await ctx.log(f"asset {asset.target}: downloaded")
            else:
                missing += 1
                await ctx.log(
                    f"asset {asset.target}: missing (no asset fetcher configured)",
                    level=LogLevel.WARNING,
                )
        ctx.progress(done=index, total=total, unit="asset")
    return missing


async def _fetch_asset(
    ctx: OperationContext, fetcher: AssetFetcher, asset: AssetRef, destination: Path
) -> None:
    """Загрузка ассета не задерживает отмену: снимается, как только отмена пришла.

    Загрузчик об отмене операции не знает — у него нет контекста. Без гонки с
    событием отмены точка отмены стояла бы только между ассетами: имитация
    демо-режима «качает» ассет 7 секунд, и отменённая операция дожидалась бы
    льготного таймера движка. Недописанный файл загрузчик убирает сам.

    Прогресс загрузки идёт в операцию (FR-IMG-10): счётчик `progress` обновляется
    сразу — сколько скачано, скорость, «стоит»; строка состояния пишется в
    журнал по ходу загрузки, не чаще раза в секунду и при смене состояния,
    чтобы этап не оставался без строки (FR-GEN-02).
    """
    state = _ProgressState(asset)
    pending: asyncio.Queue[str] = asyncio.Queue()

    def on_progress(progress: DownloadProgress) -> None:
        # Вызывается из цикла событий: журнал операции — асинхронный, строка
        # уходит в очередь и записывается тактом ниже.
        line = state.update(progress)
        if line is not None:
            pending.put_nowait(line)
        ctx.progress(
            done=progress.done,
            total=progress.total,
            unit="bytes",
            rate=0.0 if progress.stalled else progress.rate,
        )

    await ctx.log(_download_started(asset))
    fetch = asyncio.ensure_future(fetcher.fetch(asset, destination, on_progress=on_progress))
    cancelled = asyncio.ensure_future(ctx.cancel.wait())
    try:
        while not fetch.done() and not ctx.cancel.is_set():
            await asyncio.wait(
                {fetch, cancelled}, timeout=PROGRESS_PUMP_SEC, return_when=asyncio.FIRST_COMPLETED
            )
            await _flush_lines(ctx, pending)
        if ctx.cancel.is_set():
            await _checkpoint(ctx)
        await fetch
        await _flush_lines(ctx, pending)
    finally:
        # Осиротевших задач не остаётся ни при отмене операции, ни при снятии обработчика
        for task in (fetch, cancelled):
            task.cancel()
        await asyncio.gather(fetch, cancelled, return_exceptions=True)


async def _flush_lines(ctx: OperationContext, pending: asyncio.Queue[str]) -> None:
    while not pending.empty():
        await ctx.log(pending.get_nowait())


class _ProgressState:
    """Строка состояния загрузки: при смене состояния и не чаще раза в секунду."""

    def __init__(self, asset: AssetRef) -> None:
        self._target = asset.target
        self._last_emit = 0.0
        self._stalled: bool | None = None

    def update(self, progress: DownloadProgress) -> str | None:
        now = time.monotonic()
        changed = self._stalled is None or self._stalled != progress.stalled
        if not changed and now - self._last_emit < PROGRESS_LOG_INTERVAL_SEC:
            return None
        self._stalled = progress.stalled
        self._last_emit = now
        return f"asset {self._target}: {_progress_line(progress)}"


def _download_started(asset: AssetRef) -> str:
    """Чего ждём: имя ассета, размер (если известен) и хост — без адреса с токенами."""
    size = f" {_format_bytes(asset.size)}" if asset.size else ""
    host = urlsplit(asset.url).hostname or "remote host"
    return f"asset {asset.target}: downloading{size} from {host}"


def _progress_line(progress: DownloadProgress) -> str:
    done = _format_bytes(progress.done)
    part = f"{done} / {_format_bytes(progress.total)}" if progress.total else done
    if progress.total:
        part += f" ({progress.done * 100 // progress.total}%)"
    if progress.stalled:
        return f"{part} - stalled, waiting for data"
    rate = "" if not progress.rate else f", {_format_bytes(int(progress.rate))}/s"
    return f"{part} - downloading{rate}"


def _format_bytes(count: int) -> str:
    value = float(count)
    for unit in ("B", "KiB", "MiB"):
        if value < 1024:
            return f"{value:.0f} {unit}" if unit == "B" else f"{value:.1f} {unit}"
        value /= 1024
    return f"{value:.1f} GiB"


async def _locate_valid(store: AssetStore, asset: AssetRef) -> Path | None:
    """Путь ассета в кэше с совпадающим хешем; битый файл удаляется и перезаливается.

    Имя файла в кэше — это хеш, но содержание могло не дойти до конца прошлой
    загрузки: переиспользовать без проверки нельзя (NFR-REL-05).
    """
    cached = store.locate(asset.digest)
    if cached is None:
        return None
    if await asyncio.to_thread(_file_matches, cached, asset.digest, asset.algorithm):
        return cached
    await asyncio.to_thread(cached.unlink, missing_ok=True)
    return None


def _file_matches(path: Path, digest: str, algorithm: str) -> bool:
    """Файл на месте и его хеш совпадает с ожидаемым."""
    if not path.is_file():
        return False
    hasher = hashlib.new(algorithm)
    with path.open("rb") as handle:
        while chunk := handle.read(1024 * 1024):
            hasher.update(chunk)
    return hasher.hexdigest() == digest.lower()


async def _run_validate(ctx: OperationContext, service: RenderService, name: str) -> None:
    await _checkpoint(ctx)
    ctx.step("load", _step_title("load"), StepStatus.RUNNING)
    inputs = await asyncio.to_thread(service.resolve_inputs, name)
    await ctx.log(f"validating image {name} v{inputs.image.version}")
    ctx.step("load", _step_title("load"), StepStatus.SUCCEEDED)

    await _checkpoint(ctx)
    ctx.step("resolve", _step_title("resolve"), StepStatus.RUNNING)
    metadata = await service.resolve_metadata(ctx, inputs)
    ctx.step(
        "resolve", _step_title("resolve"), StepStatus.SUCCEEDED, detail={"metadata": len(metadata)}
    )

    await _checkpoint(ctx)
    ctx.step("render", _step_title("render"), StepStatus.RUNNING)
    result = render_image(
        name=name,
        image=inputs.image,
        catalog=service._catalog,
        groups=inputs.groups,
        provider=inputs.provider,
        certificates=inputs.certificates,
        metadata_releases=metadata,
    )
    ctx.step(
        "render", _step_title("render"), StepStatus.SUCCEEDED, detail={"files": len(result.files)}
    )

    await _checkpoint(ctx)
    ctx.step("assets", _step_title("assets"), StepStatus.RUNNING)
    cert_paths = {certificate_target(cert.name): cert.path for cert in inputs.certificates}
    cached = 0
    total = len(result.assets)
    for index, asset in enumerate(result.assets, start=1):
        await _checkpoint(ctx)
        present = await asyncio.to_thread(
            _file_matches, service.kit_dir(name) / asset.target, asset.digest, asset.algorithm
        )
        if asset.url.startswith(_FILE_SCHEME):
            source = cert_paths.get(asset.target)
            ready = present or (source is not None and await asyncio.to_thread(source.is_file))
        else:
            in_store = (
                await _locate_valid(service._asset_store, asset) if service._asset_store else None
            )
            ready = present or in_store is not None
        if ready:
            cached += 1
        size = "unknown" if asset.size is None else str(asset.size)
        await ctx.log(
            f"asset {asset.target}: size={size}, digest={asset.algorithm}:"
            f"{asset.digest[:12]}..., {'cached' if ready else 'to download'}"
        )
        ctx.progress(done=index, total=total, unit="asset")
    ctx.step(
        "assets",
        _step_title("assets"),
        StepStatus.SUCCEEDED,
        detail={"assets": total, "cached": cached},
    )

    await _checkpoint(ctx)
    ctx.step("kit", _step_title("kit"), StepStatus.RUNNING)
    issues = validate_kit(result)
    for issue in issues:
        await ctx.log(f"kit issue: {issue.code} ({issue.params})", level=LogLevel.ERROR)
    if issues:
        ctx.step("kit", _step_title("kit"), StepStatus.FAILED, detail={"issues": len(issues)})
        raise CodeError(
            ErrorBody(
                code="render.kit_invalid",
                params={"name": name},
                details=issues,
                technical=f"own kit check found {len(issues)} issue(s)",
            )
        )
    await ctx.log("own kit check passed: descriptor, recipes, files, assets")
    ctx.step("kit", _step_title("kit"), StepStatus.SUCCEEDED, detail={"issues": 0})


async def _run_library_check(ctx: OperationContext, service: RenderService) -> None:
    """`library.check`: проверка тем обработчиком, что даёт пакет библиотеки."""
    if service._library_checker is None:
        raise CodeError(
            ErrorBody(
                code="render.library_check_unavailable",
                technical="no library checker configured",
            )
        )
    await _checkpoint(ctx)
    ctx.step("check", _step_title("check"), StepStatus.RUNNING)
    issues = list(await service._library_checker(ctx))
    ctx.step(
        "check",
        _step_title("check"),
        StepStatus.SUCCEEDED if not issues else StepStatus.FAILED,
        detail={"issues": len(issues)},
    )

    await _checkpoint(ctx)
    ctx.step("report", _step_title("report"), StepStatus.RUNNING)
    for issue in issues:
        await ctx.log(f"library issue: {issue.code} ({issue.params})", level=LogLevel.ERROR)
    ctx.step("report", _step_title("report"), StepStatus.SUCCEEDED, detail={"issues": len(issues)})
    if issues:
        raise CodeError(
            ErrorBody(
                code="render.library_invalid",
                details=issues,
                technical=f"library check found {len(issues)} issue(s)",
            )
        )
