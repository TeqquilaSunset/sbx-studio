"""Команды обслуживания-чтения адаптера (пакет 3.6): ``df``, ``prune``, ``daemon log-level``.

Примесь настоящего клиента (``MaintenanceReadCommands``) запускает команды через
``_run`` и ``_run_and_parse_json`` хоста (``SbxClient``), примесь подделки
(``MaintenanceReadFake``) отвечает из записей через хост-методы ``FakeSbx``.
Недостающие у примесей атрибуты хостов объявлены под ``TYPE_CHECKING`` — их даёт
класс-владелец; модели и разбор — здесь же (общие ``models.py`` и ``parsers.py``
не расширяются).

``sbx df`` и ``sbx prune --dry-run`` имеют машинный флаг — разбор JSON с
безопасными значениями по умолчанию (неизвестные измерения — ``None``).
``sbx daemon log-level`` машинного флага не имеет — разбор таблицы
«CATEGORY LEVEL», как у ``daemon status``. ``prune --force`` (меняет состояние)
идёт текстовой командой: операции очистки нужен только исход и вывод в журнал,
записи для него синтетические (успех — базовая запись, неудача — вариант по
суффиксу ``--exit1``); то же для ``daemon log-level set``.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Protocol

from pydantic import Field

from sbx_studio.platform.processes import (
    TIMEOUT_FAST_S,
    TIMEOUT_NORMAL_S,
    OutputCallback,
    ProcessResult,
)
from sbx_studio.sbx.commands._results import ensure_ok
from sbx_studio.sbx.models import TolerantModel
from sbx_studio.sbx.parsers import (
    combine_fragments,
    expect_mapping,
    get_int,
    get_sequence,
    get_str,
    get_str_list,
)

if TYPE_CHECKING:
    from collections.abc import Sequence

    from sbx_studio.sbx.fixtures import RecordStore, SbxRecord


# --- сборка аргументов (общая для клиента и подделки) -----------------------


def df_args() -> list[str]:
    return ["df", "--format", "json"]


def prune_args(*, dry_run: bool) -> list[str]:
    """``prune --dry-run --format json`` для чтения; ``prune --force`` для удаления.

    ``--force`` снимает подтверждение CLI **и** разрешает удалить занятую
    песочницу (например, с открытым SSH) — подтверждение вместо него даёт
    интерфейс (10.50). Машинного флага у ``--force`` не проверено, команда
    идёт текстом.
    """
    if dry_run:
        return ["prune", "--dry-run", "--format", "json"]
    return ["prune", "--force"]


def daemon_log_level_args() -> list[str]:
    return ["daemon", "log-level"]


def daemon_log_level_set_args(target: str, level: str) -> list[str]:
    return ["daemon", "log-level", "set", target, level]


# --- модели и разбор --------------------------------------------------------


class DfSummary(TolerantModel):
    """Сводка одного типа ресурсов из ``sbx df``; ``None`` — измерение недоступно."""

    type: str = ""
    size: int | None = None
    reclaimable: int | None = None
    active: int | None = None
    total_count: int | None = None


class DfImage(TolerantModel):
    """Образ из подробностей ``sbx df``."""

    id: str = ""
    names: list[str] = Field(default_factory=list)
    size: int | None = None
    unique_size: int | None = None
    shared_size: int | None = None
    containers: int | None = None
    created_at: str | None = None


class DfContainer(TolerantModel):
    """Контейнер песочницы из подробностей ``sbx df``."""

    id: str = ""
    name: str = ""
    image: str = ""
    state: str = ""
    size: int | None = None
    local_volumes: int | None = None
    created_at: str | None = None


class DfVolume(TolerantModel):
    """Постоянный том из подробностей ``sbx df``."""

    name: str = ""
    size: int | None = None
    links: int | None = None


class DfReport(TolerantModel):
    """Ответ ``sbx df --format json`` целиком."""

    summaries: list[DfSummary] = Field(default_factory=list)
    images: list[DfImage] = Field(default_factory=list)
    containers: list[DfContainer] = Field(default_factory=list)
    volumes: list[DfVolume] = Field(default_factory=list)


class PruneCandidate(TolerantModel):
    """Остановленная песочница, которую уберёт ``prune`` (строка ``would_remove``)."""

    name: str = ""
    agent: str | None = None
    stopped_at: str | None = None
    mounts: list[str] = Field(default_factory=list)
    workspaces: list[str] = Field(default_factory=list)


class PruneReport(TolerantModel):
    """Ответ ``sbx prune --dry-run --format json``."""

    would_remove: list[PruneCandidate] = Field(default_factory=list)
    skipped_unknown_stop: list[str] = Field(default_factory=list)


def _items(data: Any, key: str) -> list[Any]:
    """Список словарей поля; строки и прочее пропускаются (NFR-REL-05)."""
    return [item for item in get_sequence(data, key) if isinstance(item, dict)]


def parse_df(payload: Any, *, raw: str = "") -> DfReport:
    """Разбор ``sbx df``: неизвестные поля пропускаются, измерения — ``None``."""
    data = expect_mapping(payload, what="df", raw=raw)
    return DfReport(
        summaries=[
            DfSummary(
                type=get_str(item, "type"),
                size=get_int(item, "size"),
                reclaimable=get_int(item, "reclaimable"),
                active=get_int(item, "active"),
                total_count=get_int(item, "total_count"),
            )
            for item in _items(data, "summaries")
        ],
        images=[
            DfImage(
                id=get_str(item, "id"),
                names=get_str_list(item, "names"),
                size=get_int(item, "size"),
                unique_size=get_int(item, "unique_size"),
                shared_size=get_int(item, "shared_size"),
                containers=get_int(item, "containers"),
                created_at=get_str(item, "created_at") or None,
            )
            for item in _items(data, "images")
        ],
        containers=[
            DfContainer(
                id=get_str(item, "id"),
                name=get_str(item, "name"),
                image=get_str(item, "image"),
                state=get_str(item, "state"),
                size=get_int(item, "size"),
                local_volumes=get_int(item, "local_volumes"),
                created_at=get_str(item, "created_at") or None,
            )
            for item in _items(data, "containers")
        ],
        volumes=[
            DfVolume(
                name=get_str(item, "name"),
                size=get_int(item, "size"),
                links=get_int(item, "links"),
            )
            for item in _items(data, "volumes")
        ],
    )


def parse_prune(payload: Any, *, raw: str = "") -> PruneReport:
    """Разбор ``prune --dry-run``; ``skipped_unknown_stop`` — имена строкой или из поля ``name``."""
    data = expect_mapping(payload, what="prune --dry-run", raw=raw)
    skipped: list[str] = []
    for item in get_sequence(data, "skipped_unknown_stop"):
        if isinstance(item, str):
            skipped.append(item)
        elif isinstance(item, dict) and isinstance(item.get("name"), str):
            skipped.append(item["name"])
    return PruneReport(
        would_remove=[
            PruneCandidate(
                name=get_str(item, "name"),
                agent=get_str(item, "agent") or None,
                stopped_at=get_str(item, "stopped_at") or None,
                mounts=get_str_list(item, "mounts"),
                workspaces=get_str_list(item, "workspaces"),
            )
            for item in _items(data, "would_remove")
        ],
        skipped_unknown_stop=skipped,
    )


def parse_daemon_log_level(text: str) -> dict[str, str]:
    """Таблица «CATEGORY LEVEL» в словарь; заголовок и неузнанные строки пропускаются."""
    levels: dict[str, str] = {}
    for line in text.splitlines():
        parts = line.split()
        if len(parts) != 2:
            continue
        category, level = parts
        if category.upper() == "CATEGORY":  # строка заголовка таблицы
            continue
        levels[category.lower()] = level.lower()
    return levels


# --- общий протокол и примеси ------------------------------------------------


class MaintenanceReadApi(Protocol):
    """Команды обслуживания-чтения: их реализуют ``SbxClient`` и ``FakeSbx``."""

    def df(self, *, on_output: OutputCallback | None = None) -> DfReport: ...

    def prune(self, *, dry_run: bool, on_output: OutputCallback | None = None) -> PruneReport | str:
        """Сухая прогонка — разобранный перечень; ``--force`` — вывод команды текстом."""

    def daemon_log_level(self, *, on_output: OutputCallback | None = None) -> dict[str, str]: ...

    def daemon_log_level_set(
        self, target: str, level: str, *, on_output: OutputCallback | None = None
    ) -> str: ...


class MaintenanceReadCommands:
    """Примесь настоящего клиента: команды обслуживания-чтения на ``_run`` хоста."""

    if TYPE_CHECKING:
        # Атрибуты хоста (SbxClient): объявлены только для проверки типов.
        def _run(
            self,
            args: Sequence[str],
            *,
            stdin: bytes | None = None,
            timeout: float | None = TIMEOUT_NORMAL_S,
            on_output: OutputCallback | None = None,
        ) -> ProcessResult: ...

        def _run_and_parse_json(
            self,
            args: Sequence[str],
            *,
            what: str,
            stdin: bytes | None = None,
            timeout: float | None = TIMEOUT_NORMAL_S,
            on_output: OutputCallback | None = None,
        ) -> Any: ...

    def df(self, *, on_output: OutputCallback | None = None) -> DfReport:
        payload = self._run_and_parse_json(df_args(), what="df", on_output=on_output)
        return parse_df(payload, raw="")

    def prune(self, *, dry_run: bool, on_output: OutputCallback | None = None) -> PruneReport | str:
        if dry_run:
            payload = self._run_and_parse_json(prune_args(dry_run=True), what="prune --dry-run")
            return parse_prune(payload, raw="")
        args = prune_args(dry_run=False)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "prune --force")
        return combine_fragments(result.stdout, result.stderr)

    def daemon_log_level(self, *, on_output: OutputCallback | None = None) -> dict[str, str]:
        """Уровни журнала демона; машинного флага нет — разбор таблицы (камень 13)."""
        args = daemon_log_level_args()
        result = self._run(args, timeout=TIMEOUT_FAST_S, on_output=on_output)
        ensure_ok(result, args, "daemon log-level")
        return parse_daemon_log_level(result.stdout)

    def daemon_log_level_set(
        self, target: str, level: str, *, on_output: OutputCallback | None = None
    ) -> str:
        args = daemon_log_level_set_args(target, level)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "daemon log-level set")
        return combine_fragments(result.stdout, result.stderr)


class MaintenanceReadFake:
    """Примесь подделки: те же команды из записей (демо-режим, тесты)."""

    if TYPE_CHECKING:
        # Атрибуты хоста (FakeSbx): объявлены только для проверки типов.
        _records: RecordStore

        def _emulate_call(
            self, args: Sequence[str], *, raise_on_error: bool = True
        ) -> SbxRecord: ...

        def _stream(self, record: SbxRecord, on_output: OutputCallback | None) -> None: ...

        def _from_record(self, record: SbxRecord, *, what: str) -> Any: ...

    def df(self, *, on_output: OutputCallback | None = None) -> DfReport:
        args = df_args()
        record = self._emulate_call(args)
        self._stream(record, on_output)
        return parse_df(self._from_record(record, what="df"), raw="")

    def prune(self, *, dry_run: bool, on_output: OutputCallback | None = None) -> PruneReport | str:
        args = prune_args(dry_run=dry_run)
        record = self._emulate_call(args)
        self._stream(record, on_output)
        if dry_run:
            return parse_prune(self._from_record(record, what="prune --dry-run"), raw="")
        return record.output_text()

    def daemon_log_level(self, *, on_output: OutputCallback | None = None) -> dict[str, str]:
        args = daemon_log_level_args()
        record = self._emulate_call(args)
        self._stream(record, on_output)
        return parse_daemon_log_level(record.stdout)

    def daemon_log_level_set(
        self, target: str, level: str, *, on_output: OutputCallback | None = None
    ) -> str:
        # Команда меняет состояние: в демо-режиме операции CLI не вызывают (10.12),
        # а для тестов на подделке есть синтетическая запись успеха под
        # ``set general info``; под другие аргументы — честный ``sbx.demo_no_record``.
        args = daemon_log_level_set_args(target, level)
        record = self._emulate_call(args)
        self._stream(record, on_output)
        return record.output_text()


__all__ = [
    "DfContainer",
    "DfImage",
    "DfReport",
    "DfSummary",
    "DfVolume",
    "MaintenanceReadApi",
    "MaintenanceReadCommands",
    "MaintenanceReadFake",
    "PruneCandidate",
    "PruneReport",
    "daemon_log_level_args",
    "daemon_log_level_set_args",
    "df_args",
    "parse_daemon_log_level",
    "parse_df",
    "parse_prune",
    "prune_args",
]
