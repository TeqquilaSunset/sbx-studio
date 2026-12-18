"""Команды постоянных томов: список и удаление (FR-VOL-01…03).

Примесь настоящего клиента (``VolumesCommands``) работает через ``_run`` и
``_run_and_parse_json`` хоста (``SbxClient``); примесь подделки (``VolumesFake``)
отвечает из записи ``volume-ls.json`` и честно отказывает в удалении
(``sbx.demo_no_record``). Локально ``sbx`` умеет только ``volume ls`` и
``volume rm``: тома объявляет кит образа, удаление — только после удаления
песочницы (флаг ``--force`` обязателен: без него CLI ждёт подтверждения).

Запись ``volume-ls.json`` синтетическая — составлена по справке 7.x и перечню
полей; сверить с настоящим выводом после входа в Docker.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import TYPE_CHECKING, Any, Protocol, cast

from pydantic import JsonValue

from sbx_studio.platform.processes import TIMEOUT_NORMAL_S, OutputCallback, ProcessResult
from sbx_studio.sbx.commands._results import ensure_ok
from sbx_studio.sbx.models import VolumeInfo
from sbx_studio.sbx.parsers import (
    SbxError,
    expect_sequence,
    get_bool,
    get_str,
    parse_json,
)

if TYPE_CHECKING:
    from sbx_studio.sbx.fixtures import RecordStore


def volume_ls_args(sandbox: str | None = None) -> list[str]:
    """Аргументы ``sbx volume ls --format json``; ``--sandbox`` ограничивает песочницей."""
    args = ["volume", "ls"]
    if sandbox:
        args += ["--sandbox", sandbox]
    args += ["--format", "json"]
    return args


def volume_rm_args(names: Sequence[str]) -> list[str]:
    """Аргументы удаления тома: ``--force`` всегда последним (без него — вопрос)."""
    return ["volume", "rm", *names, "--force"]


def _scalar(value: Any) -> int | float | str | None:
    """Число или строка поля ``size``/``mode``; прочие типы (включая bool) — ``None``."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int | float | str):
        return value
    return None


def parse_volumes(data: Any, *, raw: str = "") -> list[VolumeInfo]:
    """Разбор ответа ``volume ls --format json`` с безопасными значениями по умолчанию.

    Верхний уровень — массив; строка разбирается как JSON-документ. Неизвестные
    поля пропускаются. Настоящий формат не сверен (10.45), поэтому защита перед
    удалением отказывает открыто: отсутствующий или не булев ``in_use`` даёт
    ``True``; если не указано имя песочницы-владельца, том тоже считается
    используемым — иначе запись без владельца позволила бы удаление.
    """
    payload: Any = (
        parse_json(data, what="volume ls", raw=raw or data) if isinstance(data, str) else data
    )
    items = expect_sequence(payload, what="volume ls", raw=raw)
    result: list[VolumeInfo] = []
    for item in items:
        entry = item if isinstance(item, dict) else {}
        sandbox_name = get_str(entry, "sandbox_name")
        raw_in_use = entry.get("in_use")
        in_use = raw_in_use if isinstance(raw_in_use, bool) else True
        result.append(
            VolumeInfo(
                name=get_str(entry, "name"),
                sandbox_name=sandbox_name,
                path=get_str(entry, "path"),
                size=_scalar(entry.get("size")),
                mode=_scalar(entry.get("mode")),
                mounted=get_bool(entry, "mounted"),
                in_use=in_use or not sandbox_name,
            )
        )
    return result


# --- общий протокол и примеси ------------------------------------------------


class VolumesApi(Protocol):
    """Команды постоянных томов: их реализуют ``SbxClient`` и ``FakeSbx``."""

    def list_volumes(
        self, sandbox: str | None = None, *, on_output: OutputCallback | None = None
    ) -> list[VolumeInfo]: ...

    def remove_volumes(
        self, names: Sequence[str], *, on_output: OutputCallback | None = None
    ) -> None: ...


class VolumesCommands:
    """Примесь настоящего клиента: команды томов на ``_run`` хоста."""

    if TYPE_CHECKING:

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

    def list_volumes(
        self, sandbox: str | None = None, *, on_output: OutputCallback | None = None
    ) -> list[VolumeInfo]:
        payload = self._run_and_parse_json(
            volume_ls_args(sandbox), what="volume ls", on_output=on_output
        )
        return parse_volumes(payload, raw="")

    def remove_volumes(
        self, names: Sequence[str], *, on_output: OutputCallback | None = None
    ) -> None:
        args = volume_rm_args(names)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "remove volumes")


class VolumesFake:
    """Примесь подделки: список из записи, удаление в демо недоступно."""

    if TYPE_CHECKING:
        # Атрибуты хоста (FakeSbx): объявлены только для проверки типов.
        _records: RecordStore

        def _emulate_call(self, args: Sequence[str]) -> Any: ...

        def _stream(self, record: Any, on_output: OutputCallback | None) -> None: ...

        def _from_record(self, record: Any, *, what: str) -> Any: ...

    def list_volumes(
        self, sandbox: str | None = None, *, on_output: OutputCallback | None = None
    ) -> list[VolumeInfo]:
        args = volume_ls_args(sandbox)
        use_filter = False
        if sandbox is not None and self._records.find(args) is None:
            # Запись снята без --sandbox: команда вернула бы отфильтрованный список.
            args = volume_ls_args(None)
            use_filter = True
        record = self._emulate_call(args)
        self._stream(record, on_output)
        items = parse_volumes(self._from_record(record, what="volume ls"))
        if use_filter and sandbox is not None:
            return [item for item in items if item.sandbox_name == sandbox]
        return items

    def remove_volumes(
        self, names: Sequence[str], *, on_output: OutputCallback | None = None
    ) -> None:
        del on_output
        args = volume_rm_args(names)
        raise SbxError(
            "sbx.demo_no_record",
            {"args": cast(JsonValue, list(args))},
            f"fake sbx: removing volumes is unavailable in demo: {args}",
        )


__all__ = [
    "VolumesApi",
    "VolumesCommands",
    "VolumesFake",
    "parse_volumes",
    "volume_ls_args",
    "volume_rm_args",
]
