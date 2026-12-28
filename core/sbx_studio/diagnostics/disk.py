"""Занятое место ``sbx``, очистка, скорость записи: модели, коды и служба (T-3.6.2, T-3.6.3).

FR-DIA-05, FR-DIA-04. Ответы ``sbx df --format json`` (сводки по типам и
подробности) и ``sbx prune --dry-run --format json`` (кандидаты очистки) ядро
передаёт интерфейсу почти как есть: неизвестные измерения остаются ``null``.
Очистка удаляет только остановленные песочницы — те, что пользователь видел в
перечне; если перечень изменился с момента просмотра, ничего не удаляется.
``sbx prune --force`` удаляет сразу все остановленные песочницы и не умеет
выбирать подмножество (фильтр только ``--filter until=…``), поэтому
подтверждается весь перечень ``prune --dry-run``; частичное подтверждение
отклоняется до вызова команды.
Скорость записи — пробная запись в каталог состояния ``sbx`` с вердиктом
«качается» или «стоит».

``df``, ``prune`` и ``settings`` сами подняли бы остановленный демон, поэтому
чтения и очистка сначала проверяют демон тем же источником, что «Доктор»
(``sbx version --json``, ``server.state``) — без работающего демона служба
отвечает ``daemon.not_running``, запуск остаётся за автозапуском и кнопкой
«Запустить демон». Каталог состояния берётся из ``sbx daemon status``
(родитель каталога ``sandboxd`` у поля ``Logs``). После очистки кеш «Доктора»
сбрасывается и публикуется ``sandboxes.changed`` — образы удалённых песочниц
и их списки могли измениться.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from enum import StrEnum
from pathlib import Path
from typing import TYPE_CHECKING, cast

from pydantic import Field, JsonValue

from sbx_studio.diagnostics.daemon import NOT_RUNNING_CODE
from sbx_studio.diagnostics.health import HealthService
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.models import LogLevel, Operation
from sbx_studio.ops.models import StepStatus as OpStepStatus
from sbx_studio.pipeline.runtime import call_cli, checkpoint
from sbx_studio.platform.disk import SpeedProbe, volume_space, write_speed_probe
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.maintenance_read import (
    DfReport,
    PruneReport,
)
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import CamelModel, UtcDateTime, utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized, Params

if TYPE_CHECKING:
    from datetime import datetime

# --- модели -------------------------------------------------------------------


class DiskVolumeSpace(CamelModel):
    """Свободное и полное место на томе, где лежит каталог состояния ``sbx``."""

    free_bytes: int | None = None
    total_bytes: int | None = None


class DiskSummary(CamelModel):
    """Сводка одного типа ресурсов; размеры в байтах, ``null`` — измерение недоступно.

    ``type`` — как у ``sbx df``: ``Images``, ``Containers``, ``Local Volumes``,
    ``Kit Registry Cache``. ``reclaimable`` — оценка того, что освободится
    удалением неиспользуемых ресурсов этого типа (не то, что убирает один
    ``sbx prune``).
    """

    type: str
    size: int | None = None
    reclaimable: int | None = None
    active: int | None = None
    total_count: int | None = None


class DiskImage(CamelModel):
    """Образ из подробностей ``sbx df``."""

    id: str
    names: list[str] = Field(default_factory=list)
    size: int | None = None
    unique_size: int | None = None
    shared_size: int | None = None
    containers: int | None = None
    created_at: str | None = None


class DiskContainer(CamelModel):
    """Контейнер песочницы из подробностей ``sbx df`` (с остановленными)."""

    id: str
    name: str
    image: str
    state: str
    size: int | None = None
    local_volumes: int | None = None
    created_at: str | None = None


class DiskVolume(CamelModel):
    """Постоянный том из подробностей ``sbx df``."""

    name: str
    size: int | None = None
    links: int | None = None


class DiskUsage(CamelModel):
    """Занятое место по ``sbx df`` и место на томе каталога состояния."""

    checked_at: UtcDateTime
    volume: DiskVolumeSpace | None = None
    summaries: list[DiskSummary] = Field(default_factory=list)
    images: list[DiskImage] = Field(default_factory=list)
    containers: list[DiskContainer] = Field(default_factory=list)
    volumes: list[DiskVolume] = Field(default_factory=list)


class DiskCleanupCandidateKind(StrEnum):
    """Какая песочница попадает в очистку: обычная или служебная приложения."""

    REGULAR = "regular"
    #: Сборщик китов ``sbx`` (``sbx-kit-builder``): после очистки создаётся заново.
    KIT_BUILDER = "kit_builder"
    #: Сборочная или проверочная песочница приложения (``sbxstudio-*``).
    APP_BUILD = "app_build"


class DiskCleanupCandidate(CamelModel):
    """Остановленная песочница, которую уберёт очистка (строка ``would_remove``)."""

    name: str
    agent: str | None = None
    stopped_at: str | None = None
    mounts: list[str] = Field(default_factory=list)
    workspaces: list[str] = Field(default_factory=list)
    kind: DiskCleanupCandidateKind = DiskCleanupCandidateKind.REGULAR


class DiskCleanupPreview(CamelModel):
    """Перечень того, что будет удалено: ответ ``sbx prune --dry-run --format json``."""

    checked_at: UtcDateTime
    candidates: list[DiskCleanupCandidate] = Field(default_factory=list)
    #: Песочницы, время остановки которых демон не знает: очистка их не трогает.
    skipped_unknown_stop: int = 0


class DiskSpeedVerdict(StrEnum):
    """Вердикт замера: запись идёт («качается») или практически стоит."""

    FLOWING = "flowing"
    STALLED = "stalled"


class DiskSpeed(CamelModel):
    """Итог пробной записи в каталог состояния ``sbx`` (FR-DIA-04)."""

    checked_at: UtcDateTime
    bytes_written: int
    elapsed_ms: int
    bytes_per_second: int
    verdict: DiskSpeedVerdict
    threshold_bytes_per_second: int


# --- коды контракта: переведены в словарях интерфейса (common) -----------------

USAGE_UNAVAILABLE_CODE = "disk_usage.unavailable"
PREVIEW_FAILED_CODE = "cleanup.preview_failed"
CLEANUP_EMPTY_CODE = "cleanup.empty"
PREVIEW_CHANGED_CODE = "cleanup.preview_changed"
CLEANUP_FAILED_CODE = "cleanup.failed"
STATE_DIR_UNKNOWN_CODE = "disk_speed.state_dir_unknown"
WRITE_FAILED_CODE = "disk_speed.write_failed"

#: Заголовки шагов операции ``system.disk_cleanup``.
CLEANUP_STEP_CODES = (
    "step.disk_cleanup.preview",
    "step.disk_cleanup.command",
    "step.disk_cleanup.verify",
)

#: Порог вердикта «стоит»: меньше 1 МиБ/с запись практически не идёт
#: (диск переполнен или умирает); число осознанно круглое — это оценка.
SPEED_STALLED_BYTES_PER_SECOND = 1024 * 1024

#: Имя служебной песочницы сборщика китов: в очистке она помечается отдельно.
KIT_BUILDER_NAME = "sbx-kit-builder"

#: Префиксы сборочных и проверочных песочниц приложения (конвейер сборки).
APP_BUILD_PREFIXES = ("sbxstudio-build-", "sbxstudio-check-")


def cleanup_kind(name: str) -> DiskCleanupCandidateKind:
    """Род кандидата очистки по имени: сборщик китов, сборочная или обычная."""
    if name == KIT_BUILDER_NAME:
        return DiskCleanupCandidateKind.KIT_BUILDER
    if name.startswith(APP_BUILD_PREFIXES):
        return DiskCleanupCandidateKind.APP_BUILD
    return DiskCleanupCandidateKind.REGULAR


# --- служба -------------------------------------------------------------------


class DiskService:
    """Занятое место, перечень очистки, очистка и скорость записи (FR-DIA-05, FR-DIA-04)."""

    def __init__(
        self,
        *,
        client: SbxApi | None,
        engine: OperationEngine,
        health: HealthService,
        data_dir: Path,
        publish: Callable[[str, Params], object] | None = None,
        demo: bool = False,
        clock: Callable[[], datetime] = utcnow,
        volume_space_of: Callable[[Path], tuple[int, int]] = volume_space,
        probe: Callable[..., SpeedProbe] = write_speed_probe,
    ) -> None:
        self._client = client
        self._engine = engine
        self._health = health
        self._data_dir = data_dir
        self._publish = publish
        self._demo = demo
        self._clock = clock
        self._volume_space_of = volume_space_of
        self._probe = probe

    # --- чтения ---------------------------------------------------------------

    def usage(self) -> DiskUsage:
        """Занятое место по ``sbx df`` и место на томе каталога состояния."""
        self._require_running()
        client = self._require_client()
        try:
            report = client.df()
        except SbxError as error:
            raise _command_error(USAGE_UNAVAILABLE_CODE, error, "sbx df failed") from error
        volume: DiskVolumeSpace | None = None
        state_dir = self._state_dir()
        if state_dir is not None:
            free, total = self._volume_space_of(state_dir)
            volume = DiskVolumeSpace(free_bytes=free, total_bytes=total)
        return DiskUsage(
            checked_at=self._clock(),
            volume=volume,
            summaries=_summaries(report),
            images=[
                DiskImage(
                    id=item.id,
                    names=list(item.names),
                    size=item.size,
                    unique_size=item.unique_size,
                    shared_size=item.shared_size,
                    containers=item.containers,
                    created_at=item.created_at,
                )
                for item in report.images
            ],
            containers=[
                DiskContainer(
                    id=item.id,
                    name=item.name,
                    image=item.image,
                    state=item.state,
                    size=item.size,
                    local_volumes=item.local_volumes,
                    created_at=item.created_at,
                )
                for item in report.containers
            ],
            volumes=[
                DiskVolume(name=item.name, size=item.size, links=item.links)
                for item in report.volumes
            ],
        )

    def cleanup_preview(self) -> DiskCleanupPreview:
        """Перечень остановленных песочниц, которые уберёт очистка (чтение)."""
        report = self._read_dry_run()
        return DiskCleanupPreview(
            checked_at=self._clock(),
            candidates=[
                DiskCleanupCandidate(
                    name=item.name,
                    agent=item.agent,
                    stopped_at=item.stopped_at,
                    mounts=list(item.mounts),
                    workspaces=list(item.workspaces),
                    kind=cleanup_kind(item.name),
                )
                for item in report.would_remove
            ],
            skipped_unknown_stop=len(report.skipped_unknown_stop),
        )

    def speed(self) -> DiskSpeed:
        """Пробная запись в каталог состояния ``sbx``: скорость и вердикт.

        Демон для замера не нужен (проверки демона нет), но каталог состояния
        берётся из ``sbx daemon status``; в демо-режиме пути из записи на машине
        не существуют — проба идёт в каталоге данных приложения.
        """
        state_dir = self._state_dir()
        if state_dir is None or not state_dir.is_dir():
            if self._demo:
                state_dir = self._data_dir
            else:
                raise CodeError(
                    ErrorBody(
                        code=STATE_DIR_UNKNOWN_CODE,
                        technical="sbx state directory was not found or is not a directory",
                    )
                )
        try:
            result = self._probe(state_dir)
        except OSError as error:
            raise CodeError(
                ErrorBody(
                    code=WRITE_FAILED_CODE,
                    params={"reason": type(error).__name__},
                    technical=f"speed probe failed: {type(error).__name__}",
                )
            ) from error
        elapsed = max(result.elapsed_sec, 1e-6)
        per_second = int(result.bytes_written / elapsed)
        verdict = (
            DiskSpeedVerdict.STALLED
            if per_second < SPEED_STALLED_BYTES_PER_SECOND
            else DiskSpeedVerdict.FLOWING
        )
        return DiskSpeed(
            checked_at=self._clock(),
            bytes_written=result.bytes_written,
            elapsed_ms=int(result.elapsed_sec * 1000),
            bytes_per_second=per_second,
            verdict=verdict,
            threshold_bytes_per_second=SPEED_STALLED_BYTES_PER_SECOND,
        )

    # --- подача очистки -------------------------------------------------------

    def submit_cleanup(self, candidates: list[str]) -> Operation:
        """Операция ``system.disk_cleanup``: подтверждается весь перечень кандидатов.

        ``sbx prune --force`` не умеет адресной очистки, поэтому перечень
        подтверждается целиком; частичный перечень отвергается сверкой.
        """
        if not candidates:
            raise CodeError(
                ErrorBody(code=CLEANUP_EMPTY_CODE, technical="cleanup candidates list is empty")
            )
        client = self._require_client()
        confirmed = list(dict.fromkeys(candidates))  # порядок и без повторов
        params: Params = {"candidates": cast(JsonValue, confirmed)}
        return self._engine.submit(
            lambda ctx: _run_cleanup(ctx, client, self, confirmed),
            type="system.disk_cleanup",
            title=Localized(code="op.system.disk_cleanup"),
            params=params,
        )

    # --- внутреннее -----------------------------------------------------------

    def _require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client

    def _require_running(self) -> None:
        """Демон работает по ``sbx version --json`` — источник строки «Доктора»."""
        client = self._require_client()
        try:
            version = client.version()
        except SbxError as error:
            raise CodeError(
                ErrorBody(
                    code=NOT_RUNNING_CODE,
                    technical=f"daemon state check failed: {error.body.technical}",
                )
            ) from error
        if version.server.state != "running":
            raise CodeError(
                ErrorBody(
                    code=NOT_RUNNING_CODE,
                    params={"state": version.server.state},
                    technical=f"daemon is not running (state: {version.server.state})",
                )
            )

    def _state_dir(self) -> Path | None:
        """Каталог состояния ``sbx``: родитель каталога ``sandboxd`` у поля ``Logs``."""
        if self._client is None:
            return None
        try:
            status = self._client.daemon_status()
        except SbxError:
            return None
        if not status.logs_path:
            return None
        # ``<каталог состояния>/sandboxd/daemon.log`` — два шага вверх.
        return Path(status.logs_path).parent.parent

    def _read_dry_run(self) -> PruneReport:
        """``prune --dry-run`` с проверкой демона: команда подняла бы его сама."""
        self._require_running()
        client = self._require_client()
        try:
            report = client.prune(dry_run=True)
        except SbxError as error:
            raise _command_error(
                PREVIEW_FAILED_CODE, error, "sbx prune --dry-run failed"
            ) from error
        assert isinstance(report, PruneReport)
        return report


# --- обработчик операции ------------------------------------------------------


def _step(code: str) -> Localized:
    return Localized(code=code)


async def _run_cleanup(
    ctx: OperationContext, client: SbxApi, service: DiskService, confirmed: list[str]
) -> None:
    """Сверка перечня → ``sbx prune --force`` → повторная сверка (10.50)."""
    try:
        if service._demo:
            await _demo_steps(ctx)
            return
        # Проверка демона — CLI в потоке: цикл событий не стоит, пока отвечает `sbx`.
        await asyncio.to_thread(service._require_running)

        await checkpoint(ctx)
        ctx.step("preview", _step("step.disk_cleanup.preview"), OpStepStatus.RUNNING)
        before = await _read_names(ctx, client, service, "preview")
        added = before - set(confirmed)
        removed = set(confirmed) - before
        if added or removed:
            ctx.step("preview", _step("step.disk_cleanup.preview"), OpStepStatus.FAILED)
            await ctx.log(
                f"cleanup list changed: {len(added)} added, {len(removed)} removed", LogLevel.ERROR
            )
            raise CodeError(
                ErrorBody(
                    code=PREVIEW_CHANGED_CODE,
                    params={"added": len(added), "removed": len(removed)},
                    technical="confirmed cleanup list differs from the fresh prune dry-run",
                )
            )
        ctx.step(
            "preview",
            _step("step.disk_cleanup.preview"),
            OpStepStatus.SUCCEEDED,
            detail={"candidates": len(confirmed)},
        )

        await checkpoint(ctx)
        ctx.step("command", _step("step.disk_cleanup.command"), OpStepStatus.RUNNING)
        await ctx.log("running sbx prune --force", LogLevel.WARNING)
        await ctx.log(
            "open SSH connections to the removed sandboxes will be dropped", LogLevel.WARNING
        )
        await _prune_force(ctx, client)
        ctx.step("command", _step("step.disk_cleanup.command"), OpStepStatus.SUCCEEDED)
        ctx.set_cancellable(False)
        await ctx.log("cleanup is done; the operation continues without cancellation")

        await checkpoint(ctx)
        ctx.step("verify", _step("step.disk_cleanup.verify"), OpStepStatus.RUNNING)
        after = await _read_names(ctx, client, service, "verify")
        remaining = len(after & set(confirmed))
        if remaining:
            ctx.step("verify", _step("step.disk_cleanup.verify"), OpStepStatus.FAILED)
            await ctx.log(
                f"{remaining} confirmed sandbox(es) are still in the prune list", LogLevel.ERROR
            )
            raise CodeError(
                ErrorBody(
                    code=CLEANUP_FAILED_CODE,
                    technical="confirmed sandboxes are still in the fresh prune dry-run",
                )
            )
        ctx.step(
            "verify",
            _step("step.disk_cleanup.verify"),
            OpStepStatus.SUCCEEDED,
            detail={"removed": len(confirmed), "remaining": 0},
        )
        await ctx.log(f"cleanup removed {len(confirmed)} sandbox(es)")
        if service._publish is not None:
            service._publish("sandboxes.changed", {"reason": "disk_cleanup"})
    finally:
        service._health.invalidate()


async def _demo_steps(ctx: OperationContext) -> None:
    """Демо-режим: шаги отмечаются успешными без вызова CLI (10.12)."""
    await checkpoint(ctx)
    ctx.step("preview", _step("step.disk_cleanup.preview"), OpStepStatus.SUCCEEDED)
    await ctx.log("demo mode: cleanup preview is simulated")
    ctx.step("command", _step("step.disk_cleanup.command"), OpStepStatus.SUCCEEDED)
    await ctx.log("demo mode: sbx prune --force is simulated")
    ctx.step("verify", _step("step.disk_cleanup.verify"), OpStepStatus.SUCCEEDED)
    await ctx.log("demo mode: cleanup result is simulated")


async def _read_names(
    ctx: OperationContext, client: SbxApi, service: DiskService, step: str
) -> set[str]:
    """Имена остановленных песочниц из свежего ``prune --dry-run``; сбой — код этапа."""
    try:
        report = await asyncio.to_thread(client.prune, dry_run=True)
    except SbxError as error:
        code = PREVIEW_FAILED_CODE if step == "preview" else CLEANUP_FAILED_CODE
        for line in error.body.output.splitlines():
            await ctx.log(line, LogLevel.ERROR)
        raise CodeError(
            ErrorBody(
                code=code,
                params={"exitCode": error.body.params.get("exitCode")},
                technical=error.body.technical or "sbx prune --dry-run failed",
                output=error.body.output,
            )
        ) from error
    assert isinstance(report, PruneReport)
    return {item.name for item in report.would_remove}


async def _prune_force(ctx: OperationContext, client: SbxApi) -> None:
    """``prune --force`` в потоке с живым журналом; сбой — ``cleanup.failed``."""
    try:
        await call_cli(ctx, client, client.prune, dry_run=False)
    except SbxError as error:
        for line in error.body.output.splitlines():
            await ctx.log(line, LogLevel.ERROR)
        raise CodeError(
            ErrorBody(
                code=CLEANUP_FAILED_CODE,
                params={"exitCode": error.body.params.get("exitCode")},
                technical=error.body.technical or "sbx prune --force failed",
                output=error.body.output,
            )
        ) from error


def _command_error(code: str, error: SbxError, technical: str) -> CodeError:
    """Сбой команды CLI в код службы; вывод команды идёт в тело ошибки."""
    return CodeError(
        ErrorBody(
            code=code,
            params={"exitCode": error.body.params.get("exitCode")},
            technical=error.body.technical or technical,
            output=error.body.output,
        )
    )


def _summaries(report: DfReport) -> list[DiskSummary]:
    return [
        DiskSummary(
            type=item.type,
            size=item.size,
            reclaimable=item.reclaimable,
            active=item.active,
            total_count=item.total_count,
        )
        for item in report.summaries
    ]


__all__ = [
    "CLEANUP_EMPTY_CODE",
    "CLEANUP_FAILED_CODE",
    "CLEANUP_STEP_CODES",
    "PREVIEW_CHANGED_CODE",
    "PREVIEW_FAILED_CODE",
    "SPEED_STALLED_BYTES_PER_SECOND",
    "STATE_DIR_UNKNOWN_CODE",
    "USAGE_UNAVAILABLE_CODE",
    "WRITE_FAILED_CODE",
    "DiskCleanupCandidate",
    "DiskCleanupCandidateKind",
    "DiskCleanupPreview",
    "DiskContainer",
    "DiskImage",
    "DiskService",
    "DiskSpeed",
    "DiskSpeedVerdict",
    "DiskSummary",
    "DiskUsage",
    "DiskVolume",
    "DiskVolumeSpace",
    "cleanup_kind",
]
