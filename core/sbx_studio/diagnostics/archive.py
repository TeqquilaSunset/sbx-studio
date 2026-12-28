"""Диагностический архив: модели, коды и служба (FR-DIA-09, NFR-OBS-04; T-3.6.7).

Архив собирается по кнопке в папку, которую назвал пользователь: журналы
приложения и демона, отчёт ``sbx diagnose``, отчёт «Доктора», настройки
приложения и ``sbx``. Секретов и личных путей в нём быть не должно: каждое
текстовое содержимое проходит сокрытие секретов и маскирование личных данных
(``redaction.py``) — сокрытие видно в журнале операции отдельным шагом
``redact`` со счётчиками замен. Состав показывается до экспорта; пользователь
выбирает, что включить. Папку по умолчанию предлагает ядро — папку загрузок
пользователя: пути знает ядро, не интерфейс.

Части, которым нужен демон (журнал демона, ``diagnose``, настройки ``sbx``),
недоступны без работающего демона — в плане они помечены ``available=false`` с
кодом причины, остальной план работает. В демо-режиме архив собирается из
записей и работает целиком.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import platform as sysplatform
import zipfile
from collections.abc import Callable
from enum import StrEnum
from pathlib import Path
from typing import TYPE_CHECKING
from uuid import uuid4

from pydantic import Field

from sbx_studio.diagnostics.redaction import redact_text
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.models import LogLevel, Operation
from sbx_studio.ops.models import StepStatus as OpStepStatus
from sbx_studio.pipeline.runtime import checkpoint
from sbx_studio.platform.folders import dir_writable, downloads_dir
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import DiagnoseReport
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import CamelModel, utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized

if TYPE_CHECKING:
    from datetime import datetime

    from sbx_studio.diagnostics.health import HealthService


class ArchiveEntryId(StrEnum):
    """Составные части архива; ``id`` — они же в запросе на экспорт."""

    APP_LOG = "app_log"
    APP_SETTINGS = "app_settings"
    DOCTOR = "doctor"
    DAEMON_LOG = "daemon_log"
    DIAGNOSE = "diagnose"
    SBX_SETTINGS = "sbx_settings"
    ENVIRONMENT = "environment"


class ArchiveEntry(CamelModel):
    """Строка состава архива: доступна ли часть и включена ли по умолчанию.

    ``reason`` — код, почему часть недоступна (например, ``daemon.not_running``);
    ``sizeBytes`` — оценка, если известна.
    """

    id: ArchiveEntryId
    available: bool = True
    included_by_default: bool = True
    size_bytes: int | None = None
    reason: str | None = None


class ArchivePlan(CamelModel):
    """Состав архива до экспорта и папка, предложенная по умолчанию."""

    entries: list[ArchiveEntry] = Field(default_factory=list)
    default_destination: str | None = None


class ArchiveRequest(CamelModel):
    """Куда сохранить и что включить; ``destination`` — существующая папка."""

    destination: str = Field(min_length=1, max_length=4096)
    entries: list[ArchiveEntryId] = Field(min_length=1)


# --- коды контракта: переведены в словарях интерфейса (common) -----------------
DESTINATION_INVALID_CODE = "archive.destination_invalid"
FAILED_CODE = "archive.failed"

#: Заголовки шагов операции ``system.diagnostics_export``.
ARCHIVE_STEP_CODES = (
    "step.archive.collect",
    "step.archive.redact",
    "step.archive.write",
)


# --- служба -------------------------------------------------------------------

#: Хвост журнала демона в архиве: строк — до 20000 (10.50).
DAEMON_LOG_TAIL_LINES = 20000

#: Имя файла настроек ``sbx`` внутри архива (маска учётных данных включена).
SBX_SETTINGS_FILE_NAME = "sbx-settings.json"


class ArchiveService:
    """Состав архива и операция ``system.diagnostics_export`` (FR-DIA-09)."""

    def __init__(
        self,
        *,
        client: SbxApi | None,
        engine: OperationEngine,
        health: HealthService,
        data_dir: Path,
        app_version: str,
        scrubber: SecretScrubber | None = None,
        demo: bool = False,
        clock: Callable[[], datetime] = utcnow,
        downloads: Callable[[], Path] = downloads_dir,
        writable: Callable[[Path], bool] = dir_writable,
        zip_writer: Callable[[Path, dict[str, str]], None] | None = None,
    ) -> None:
        self._client = client
        self._engine = engine
        self._health = health
        self._settings_file = data_dir / "settings.json"
        self._app_log_file = data_dir / "logs" / "app.log"
        self._app_version = app_version
        self._scrubber = scrubber
        self._demo = demo
        self._clock = clock
        self._downloads = downloads
        self._writable = writable
        self._zip_writer = zip_writer if zip_writer is not None else _write_zip

    # --- план -----------------------------------------------------------------

    def plan(self) -> ArchivePlan:
        """Состав архива и предложенная папка; части без демона помечены недоступными."""
        available = self._daemon_available()
        entries = [
            ArchiveEntry(
                id=ArchiveEntryId.APP_LOG,
                available=self._app_log_file.is_file(),
                included_by_default=True,
                size_bytes=_file_size(self._app_log_file),
            ),
            ArchiveEntry(
                id=ArchiveEntryId.APP_SETTINGS,
                available=self._settings_file.is_file(),
                included_by_default=True,
                size_bytes=_file_size(self._settings_file),
            ),
            ArchiveEntry(id=ArchiveEntryId.DOCTOR, available=True, included_by_default=True),
            ArchiveEntry(
                id=ArchiveEntryId.DAEMON_LOG,
                available=available,
                reason=self._reason(),
            ),
            ArchiveEntry(id=ArchiveEntryId.DIAGNOSE, available=available, reason=self._reason()),
            ArchiveEntry(
                id=ArchiveEntryId.SBX_SETTINGS, available=available, reason=self._reason()
            ),
            ArchiveEntry(id=ArchiveEntryId.ENVIRONMENT, available=True, included_by_default=True),
        ]
        return ArchivePlan(entries=entries, default_destination=str(self._downloads()))

    def submit(self, destination: str, entries: list[ArchiveEntryId]) -> Operation:
        """Операция ``system.diagnostics_export``: собрать архив в папку."""
        _require_destination(destination, self._writable)
        return self._engine.submit(
            lambda ctx: _run_export(ctx, self, destination, list(entries)),
            type="system.diagnostics_export",
            title=Localized(code="op.system.diagnostics_export"),
            params={"entries": [entry.value for entry in entries]},
        )

    # --- сбор частей ----------------------------------------------------------

    def _reason(self) -> str:
        """Код причины недоступности частей, которым нужен демон."""
        if self._client is None:
            return "system.no_sbx"
        return "daemon.not_running"

    def _daemon_available(self) -> bool:
        """Демон работает по ``sbx version --json`` — источник строки «Доктора»."""
        if self._client is None:
            return False
        try:
            version = self._client.version()
        except SbxError:
            return False
        return version.server.state == "running"

    async def _collect(self, entry: ArchiveEntryId) -> dict[str, str] | None:
        """Содержимое части: имя файла → текст; часть недоступна — ``None``."""
        if entry is ArchiveEntryId.APP_LOG:
            return _read_text(self._app_log_file, "app.log")
        if entry is ArchiveEntryId.APP_SETTINGS:
            return _read_text(self._settings_file, "app-settings.json")
        if entry is ArchiveEntryId.DOCTOR:
            try:
                report = await self._health.health()
            except Exception:  # отчёт «Доктора» не собрались — часть не рушит архив
                return None
            return {
                "doctor.json": json.dumps(
                    report.model_dump(mode="json", by_alias=True), ensure_ascii=False, indent=2
                )
            }
        if entry is ArchiveEntryId.DAEMON_LOG:
            if self._client is None:
                return None
            try:
                lines = await asyncio.to_thread(self._client.daemon_logs, DAEMON_LOG_TAIL_LINES)
            except SbxError:
                return None
            return {"daemon.log": "\n".join(lines)}
        if entry is ArchiveEntryId.DIAGNOSE:
            if self._client is None:
                return None
            try:
                diagnose = await asyncio.to_thread(self._client.diagnose)
            except SbxError:
                return None
            return {
                "diagnose.json": json.dumps(
                    diagnose.model_dump(mode="json", by_alias=True), ensure_ascii=False, indent=2
                ),
                "diagnose.txt": _diagnose_table(diagnose),
            }
        if entry is ArchiveEntryId.SBX_SETTINGS:
            if self._client is None:
                return None
            # Проверка демона — CLI в потоке: цикл событий не стоит.
            if not await asyncio.to_thread(self._daemon_available):
                return None
            try:
                entries_raw = await asyncio.to_thread(self._client.settings_list)
            except SbxError:
                return None
            return {
                SBX_SETTINGS_FILE_NAME: json.dumps(
                    [item.model_dump(mode="json", by_alias=True) for item in entries_raw],
                    ensure_ascii=False,
                    indent=2,
                )
            }
        if entry is ArchiveEntryId.ENVIRONMENT:
            environment = await asyncio.to_thread(self._environment_json)
            return {"environment.json": environment}
        return None

    def _environment_json(self) -> str:
        """Сводка окружения: версии, ОС, платформа — без имён пользователя и машины."""
        client_version: str | None = None
        server_version: str | None = None
        if self._client is not None:
            try:
                version = self._client.version()
                client_version = version.client.version or None
                server_version = version.server.version or None
            except SbxError:
                client_version = None
        payload = {
            "appVersion": self._app_version,
            "sbxClientVersion": client_version,
            "sbxServerVersion": server_version,
            "os": sysplatform.system(),
            "osRelease": sysplatform.release(),
            "arch": sysplatform.machine(),
            "python": sysplatform.python_version(),
            "generatedAt": self._clock().isoformat(),
        }
        return json.dumps(payload, ensure_ascii=False, indent=2)


# --- обработчик операции ------------------------------------------------------


def _step(code: str) -> Localized:
    return Localized(code=code)


async def _run_export(
    ctx: OperationContext, service: ArchiveService, destination: str, entries: list[ArchiveEntryId]
) -> None:
    """Сбор → сокрытие → запись zip (10.50); недописанный файл удаляется."""
    collected: dict[str, str] = {}
    archive_path: Path | None = None
    temp_path: Path | None = None
    try:
        await checkpoint(ctx)
        ctx.step("collect", _step("step.archive.collect"), OpStepStatus.RUNNING)
        for entry in entries:
            content = await service._collect(entry)
            if content is None:
                await ctx.log(f"skipped {entry.value}: unavailable", LogLevel.WARNING)
                continue
            collected.update(content)
            await ctx.log(f"collected {entry.value}")
        if not collected:
            ctx.step("collect", _step("step.archive.collect"), OpStepStatus.FAILED)
            raise CodeError(
                ErrorBody(
                    code=FAILED_CODE,
                    params={"reason": "nothing_to_collect"},
                    technical="no archive entries were collected",
                )
            )
        ctx.step(
            "collect",
            _step("step.archive.collect"),
            OpStepStatus.SUCCEEDED,
            detail={"files": len(collected)},
        )

        await checkpoint(ctx)
        ctx.step("redact", _step("step.archive.redact"), OpStepStatus.RUNNING)
        counts: dict[str, int] = {}
        redacted: dict[str, str] = {}
        for name, text in collected.items():
            clean, part_counts = redact_text(
                text, scrubber=service._scrubber, credentials=(name == SBX_SETTINGS_FILE_NAME)
            )
            redacted[name] = clean
            for kind, number in part_counts.items():
                counts[kind] = counts.get(kind, 0) + number
        ctx.step(
            "redact",
            _step("step.archive.redact"),
            OpStepStatus.SUCCEEDED,
            detail=dict(sorted(counts.items())),
        )
        redacted["manifest.json"] = _manifest(service, entries, sorted(redacted), counts)

        await checkpoint(ctx)
        ctx.step("write", _step("step.archive.write"), OpStepStatus.RUNNING)
        archive_path = _unique_path(Path(destination), _archive_name(service._clock))
        temp_path = _temporary_path(archive_path)
        await asyncio.to_thread(service._zip_writer, temp_path, redacted)
        os.replace(temp_path, archive_path)
        temp_path = None
        size = archive_path.stat().st_size
        ctx.step(
            "write",
            _step("step.archive.write"),
            OpStepStatus.SUCCEEDED,
            detail={"path": os.fspath(archive_path), "sizeBytes": size, "files": len(redacted)},
        )
        await ctx.log(f"archive written: {archive_path}")
    except CodeError:
        raise
    except OSError as error:
        raise CodeError(
            ErrorBody(
                code=FAILED_CODE,
                params={"reason": type(error).__name__},
                technical=f"archive build failed: {type(error).__name__}",
            )
        ) from error
    finally:
        _cleanup_partial(temp_path)


def _require_destination(destination: str, writable: Callable[[Path], bool]) -> None:
    """Папка назначения: абсолютный путь к существующей папке с правом записи."""
    path = Path(destination)
    if not path.is_absolute():
        raise _destination_error("not_absolute")
    if not path.is_dir():
        raise _destination_error("not_dir")
    if not writable(path):
        raise _destination_error("not_writable")


def _destination_error(reason: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code=DESTINATION_INVALID_CODE,
            params={"reason": reason},
            technical=f"archive destination is invalid: {reason}",
        )
    )


def _archive_name(clock: Callable[[], datetime]) -> str:
    """Имя архива: ``sbx-studio-diagnostics-YYYYMMDD-HHMMSS.zip`` (UTC)."""
    return f"sbx-studio-diagnostics-{clock():%Y%m%d-%H%M%S}.zip"


def _unique_path(directory: Path, name: str) -> Path:
    """Существующее имя не перезаписывается: добавляется суффикс ``-1``, ``-2``…"""
    candidate = directory / name
    stem = candidate.stem
    suffix = candidate.suffix
    number = 0
    while candidate.exists():
        number += 1
        candidate = directory / f"{stem}-{number}{suffix}"
    return candidate


def _manifest(
    service: ArchiveService, entries: list[ArchiveEntryId], files: list[str], counts: dict[str, int]
) -> str:
    """Состав, версии и время — без личных данных."""
    payload = {
        "appVersion": service._app_version,
        "entries": [entry.value for entry in entries],
        "files": files,
        "redactions": counts,
        "generatedAt": service._clock().isoformat(),
    }
    return json.dumps(payload, ensure_ascii=False, indent=2)


def _temporary_path(target: Path) -> Path:
    """Временный файл в той же папке: замена на целевое имя атомарна."""
    return target.with_name(f".{target.name}.{uuid4().hex}.tmp")


def _write_zip(path: Path, files: dict[str, str]) -> None:
    """Запись zip: файлы текстом в UTF-8; сбой оставляет сборщику недописанный файл."""
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, text in files.items():
            archive.writestr(name, text)


def _cleanup_partial(path: Path | None) -> None:
    """Недописанный временный файл удаляется; записанный архив остаётся."""
    if path is not None:
        with contextlib.suppress(OSError):
            path.unlink(missing_ok=True)


def _read_text(path: Path, name: str) -> dict[str, str] | None:
    """Текст файла в UTF-8 с заменой нечитаемых байтов; файла нет — ``None``."""
    try:
        return {name: path.read_text(encoding="utf-8", errors="replace")}
    except OSError:
        return None


def _file_size(path: Path) -> int | None:
    try:
        return path.stat().st_size
    except OSError:
        return None


def _diagnose_table(report: DiagnoseReport) -> str:
    """Отчёт ``diagnose`` таблицей: идентификатор, статус, сообщение, подсказка."""
    lines = ["id\tstatus\tmessage\thint"]
    for check in report.checks:
        lines.append("\t".join((check.id, check.status, check.message, check.hint)))
    return "\n".join(lines)


__all__ = [
    "ARCHIVE_STEP_CODES",
    "DAEMON_LOG_TAIL_LINES",
    "DESTINATION_INVALID_CODE",
    "FAILED_CODE",
    "ArchiveEntry",
    "ArchiveEntryId",
    "ArchivePlan",
    "ArchiveRequest",
    "ArchiveService",
]
