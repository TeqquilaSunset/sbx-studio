"""Диагностический архив: модели и коды контракта (FR-DIA-09, NFR-OBS-04; T-3.6.7).

Архив собирается по кнопке в папку, которую назвал пользователь: журналы
приложения и демона, отчёт ``sbx diagnose``, отчёт «Доктора», настройки
приложения и ``sbx``. Секретов и личных путей в нём быть не должно: каждое
текстовое содержимое проходит сокрытие секретов и маскирование личных данных
(домашний каталог, имя пользователя и машины, адреса). Состав показывается
до экспорта; пользователь выбирает, что включить.
"""

from __future__ import annotations

from enum import StrEnum

from pydantic import Field

from sbx_studio.shared.models import CamelModel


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

__all__ = [
    "ARCHIVE_STEP_CODES",
    "DESTINATION_INVALID_CODE",
    "FAILED_CODE",
    "ArchiveEntry",
    "ArchiveEntryId",
    "ArchivePlan",
    "ArchiveRequest",
]
