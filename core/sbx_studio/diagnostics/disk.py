"""Занятое место ``sbx``, очистка и скорость записи: модели и коды контракта (T-3.6.2, T-3.6.3).

FR-DIA-05, FR-DIA-04. Ответы ``sbx df --format json`` (сводки по типам и
подробности) и ``sbx prune --dry-run --format json`` (кандидаты очистки) ядро
передаёт интерфейсу почти как есть: неизвестные измерения остаются ``null``.
Очистка удаляет только остановленные песочницы — те, что пользователь видел в
перечне; если перечень изменился с момента просмотра, ничего не удаляется.
Скорость записи — пробная запись в каталог состояния ``sbx`` с вердиктом
«качается» или «стоит».
"""

from __future__ import annotations

from enum import StrEnum

from pydantic import Field

from sbx_studio.shared.models import CamelModel, UtcDateTime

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

__all__ = [
    "CLEANUP_EMPTY_CODE",
    "CLEANUP_FAILED_CODE",
    "CLEANUP_STEP_CODES",
    "PREVIEW_CHANGED_CODE",
    "PREVIEW_FAILED_CODE",
    "STATE_DIR_UNKNOWN_CODE",
    "USAGE_UNAVAILABLE_CODE",
    "WRITE_FAILED_CODE",
    "DiskCleanupCandidate",
    "DiskCleanupCandidateKind",
    "DiskCleanupPreview",
    "DiskContainer",
    "DiskImage",
    "DiskSpeed",
    "DiskSpeedVerdict",
    "DiskSummary",
    "DiskUsage",
    "DiskVolume",
    "DiskVolumeSpace",
]
