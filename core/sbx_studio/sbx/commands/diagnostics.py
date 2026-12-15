"""Команды диагностики адаптера (T-2.1.10): ``settings ls``, ``daemon status``, ``daemon logs``.

Примесь настоящего клиента (``DiagnosticsCommands``) запускает процессы через
``_run`` хоста (``SbxClient``), примесь подделки (``DiagnosticsFake``) отвечает
из записей через хост-методы ``FakeSbx``. Недостающие у примесей атрибуты
хостов объявлены под ``TYPE_CHECKING`` — их даёт класс-владелец; модели и
разбор — здесь же (общие ``models.py`` и ``parsers.py`` не расширяются).

``daemon status`` машинного флага не имеет — разбор текста, как у ``kit
builder status``; при неузнаваемом выводе модель несёт сырой текст и пометку
``parsed=False``. ``daemon logs -n N`` — одноразовый хвост строк;
``daemon logs --follow`` — поток строк в ``on_output`` без таймаута: команда
живёт до установки события ``cancel`` и завершает только своё дерево процессов
(не ``cancel_active`` хоста: вокруг того же клиента идут чтения «Доктора» и
операции), поэтому потребитель держит вызов в потоке-исполнителе.
"""

from __future__ import annotations

import threading
from typing import TYPE_CHECKING, Any, Protocol, cast

from pydantic import JsonValue

from sbx_studio.platform.processes import (
    TIMEOUT_FAST_S,
    TIMEOUT_NORMAL_S,
    OutputCallback,
    ProcessHandle,
    ProcessResult,
    ProcessRunner,
)
from sbx_studio.sbx.fixtures import RecordStore, SbxRecord
from sbx_studio.sbx.models import TolerantModel
from sbx_studio.sbx.parsers import (
    SbxError,
    combine_fragments,
    expect_sequence,
    get_str,
    raw_fragment,
)
from sbx_studio.shared.text import Params

if TYPE_CHECKING:
    from collections.abc import Sequence

#: Такт проверки события отмены у живого потока ``--follow``.
FOLLOW_POLL_SEC = 0.2


# --- сборка аргументов (общая для клиента и подделки) -----------------------


def settings_list_args() -> list[str]:
    return ["settings", "ls", "--json"]


def daemon_status_args() -> list[str]:
    return ["daemon", "status"]


def daemon_logs_args(limit: int) -> list[str]:
    return ["daemon", "logs", "-n", str(limit)]


def daemon_logs_follow_args() -> list[str]:
    return ["daemon", "logs", "--follow"]


# --- модели и разбор --------------------------------------------------------


class SettingEntry(TolerantModel):
    """Строка ``sbx settings ls --json``; значение и умолчание — произвольный JSON."""

    key: str = ""
    value: Any = None
    source: str = ""
    default: Any = None


class DaemonStatus(TolerantModel):
    """Разобранный текст ``sbx daemon status`` (машинного флага нет).

    ``raw`` — исходный текст: при сбое разбора показывается он; ``parsed``
    отличает узнаваемый вывод (есть строка ``Status:``) от всего прочего.
    """

    raw: str = ""
    state: str = "unknown"
    socket: str | None = None
    logs_path: str | None = None
    uptime: str | None = None
    parsed: bool = False


def parse_daemon_status(text: str) -> DaemonStatus:
    """Разбирает строки ``Status:``/``Socket:``/``Logs:``; неузнанное остаётся сырым текстом."""
    status = DaemonStatus(raw=text)
    known = False
    for line in text.splitlines():
        label, separator, value = line.strip().partition(":")
        if not separator:
            continue
        # Маркер состояния («● running») — разделитель и точка убираются.
        value = value.strip().lstrip("●○*•").strip()
        if label == "Status":
            known = True
            status.state = value or "unknown"
        elif label == "Socket":
            status.socket = value or None
        elif label == "Logs":
            status.logs_path = value or None
        elif label == "Uptime":
            status.uptime = value or None
    status.parsed = known
    return status


def parse_settings_list(payload: Any, *, raw: str = "") -> list[SettingEntry]:
    """Разбирает список настроек; строка без ключа читается как пустая запись."""
    items = expect_sequence(payload, what="settings ls", raw=raw)
    entries: list[SettingEntry] = []
    for item in items:
        data = item if isinstance(item, dict) else {}
        entries.append(
            SettingEntry(
                key=get_str(data, "key"),
                value=data.get("value"),
                source=get_str(data, "source"),
                default=data.get("default"),
            )
        )
    return entries


def split_log_lines(text: str) -> list[str]:
    """Строки хвоста журнала; концы строк нормализованы самой записью ответа."""
    return text.splitlines()


# --- общий протокол и примеси ------------------------------------------------


class DiagnosticsApi(Protocol):
    """Команды диагностики: их реализуют ``SbxClient`` и ``FakeSbx``."""

    def settings_list(self, *, on_output: OutputCallback | None = None) -> list[SettingEntry]: ...

    def daemon_status(self, *, on_output: OutputCallback | None = None) -> DaemonStatus: ...

    def daemon_logs(
        self, limit: int = 100, *, on_output: OutputCallback | None = None
    ) -> list[str]: ...

    def daemon_logs_follow(
        self,
        *,
        on_output: OutputCallback | None = None,
        cancel: threading.Event | None = None,
    ) -> None:
        """Поток новых строк журнала; живёт до установки ``cancel``."""

    def cancel_active(self) -> int: ...


class DiagnosticsCommands:
    """Примесь настоящего клиента: команды диагностики на ``_run`` хоста."""

    if TYPE_CHECKING:
        # Атрибуты хоста (SbxClient): объявлены только для проверки типов.
        _executable: Sequence[str]

        _env_extra: dict[str, str] | None

        _active: set[ProcessHandle]

        def _run(
            self,
            args: Sequence[str],
            *,
            stdin: bytes | None = None,
            timeout: float | None = TIMEOUT_NORMAL_S,
            on_output: OutputCallback | None = None,
        ) -> ProcessResult: ...

        _runner: ProcessRunner

        _active_lock: threading.Lock

        def _run_and_parse_json(
            self,
            args: Sequence[str],
            *,
            what: str,
            stdin: bytes | None = None,
            timeout: float | None = TIMEOUT_NORMAL_S,
            on_output: OutputCallback | None = None,
        ) -> Any: ...

    def settings_list(self, *, on_output: OutputCallback | None = None) -> list[SettingEntry]:
        payload = self._run_and_parse_json(
            settings_list_args(), what="settings ls", timeout=TIMEOUT_FAST_S, on_output=on_output
        )
        return parse_settings_list(payload, raw="")

    def daemon_status(self, *, on_output: OutputCallback | None = None) -> DaemonStatus:
        """Статус демона: машинного флага нет — разбор текста (камень 13)."""
        args = daemon_status_args()
        result = self._run(args, timeout=TIMEOUT_FAST_S, on_output=on_output)
        _ensure_ok(result, args, "daemon status")
        return parse_daemon_status(result.stdout)

    def daemon_logs(
        self, limit: int = 100, *, on_output: OutputCallback | None = None
    ) -> list[str]:
        """Одноразовый хвост журнала демона: последние ``limit`` строк."""
        args = daemon_logs_args(limit)
        result = self._run(args, timeout=TIMEOUT_FAST_S, on_output=on_output)
        _ensure_ok(result, args, "daemon logs")
        return split_log_lines(result.stdout)

    def daemon_logs_follow(
        self,
        *,
        on_output: OutputCallback | None = None,
        cancel: threading.Event | None = None,
    ) -> None:
        """Поток новых строк журнала: без таймаута, до установки ``cancel`` (10.5.3).

        Процесс запускается напрямую через бегунок хоста — нужен дескриптор,
        чтобы завершить только своё дерево: ``cancel_active`` хоста задел бы
        чужие команды того же клиента. Итог вызова не проверяется: команда
        завершается отменой, и её исход — всегда «отменено». Ненулевой код без
        отмены — сбой самого CLI, ошибка поднимается.
        """
        args = daemon_logs_follow_args()
        handle = self._runner.start(
            [*self._executable, *args],
            timeout=None,
            env_extra=self._env_extra,
            on_output=on_output,
        )
        with self._active_lock:
            self._active.add(handle)
        try:
            while True:
                if cancel is not None and cancel.is_set():
                    handle.cancel()
                try:
                    result = handle.wait(timeout=FOLLOW_POLL_SEC)
                except TimeoutError:
                    continue
                break
        finally:
            with self._active_lock:
                self._active.discard(handle)
        if not result.cancelled and result.exit_code not in (0, None):
            raise SbxError(
                "sbx.command_failed",
                _params(args, result.exit_code),
                f"daemon logs --follow: sbx exited with code {result.exit_code}",
                raw=raw_fragment(combine_fragments(result.stderr, result.stdout)),
                exit_code=result.exit_code,
            )


class DiagnosticsFake:
    """Примесь подделки: те же команды из записей (демо-режим, тесты)."""

    if TYPE_CHECKING:
        # Атрибуты хоста (FakeSbx): объявлены только для проверки типов.
        _records: RecordStore

        def _emulate_call(
            self, args: Sequence[str], *, raise_on_error: bool = True
        ) -> SbxRecord: ...

        def _stream(self, record: SbxRecord, on_output: OutputCallback | None) -> None: ...

        def _from_record(self, record: SbxRecord, *, what: str) -> Any: ...

    def settings_list(self, *, on_output: OutputCallback | None = None) -> list[SettingEntry]:
        args = settings_list_args()
        record = self._emulate_call(args)
        self._stream(record, on_output)
        return parse_settings_list(self._from_record(record, what="settings ls"), raw="")

    def daemon_status(self, *, on_output: OutputCallback | None = None) -> DaemonStatus:
        args = daemon_status_args()
        record = self._emulate_call(args)
        self._stream(record, on_output)
        return parse_daemon_status(record.stdout)

    def daemon_logs(
        self, limit: int = 100, *, on_output: OutputCallback | None = None
    ) -> list[str]:
        args = daemon_logs_args(limit)
        record: SbxRecord | None
        try:
            record = self._emulate_call(args)
        except SbxError as error:
            if error.body.code != "sbx.demo_no_record":
                raise
            # Хвост записан для одного N (fixtures/sbx/README.md): другой
            # предел в демо-режиме читает ту же запись.
            record = self._records.find_prefix(("daemon", "logs", "-n"))
            if record is None:
                raise
        self._stream(record, on_output)
        return split_log_lines(record.stdout)

    def daemon_logs_follow(
        self,
        *,
        on_output: OutputCallback | None = None,
        cancel: threading.Event | None = None,
    ) -> None:
        # Записи для ``--follow`` нет: подделка не держит живой процесс.
        # Слежение за журналом в демо-режиме не запускается вовсе (10.12).
        del cancel
        args = daemon_logs_follow_args()
        record = self._emulate_call(args)
        self._stream(record, on_output)


# --- служебное ---------------------------------------------------------------


def _ensure_ok(result: ProcessResult, args: Sequence[str], what: str) -> None:
    """Проверяет исход текстовой команды: отменён, таймаут или ненулевой код."""
    if result.cancelled:
        raise SbxError(
            "sbx.cancelled",
            {"args": list(args)},
            f"{what}: command was cancelled",
            raw=raw_fragment(combine_fragments(result.stderr, result.stdout)),
        )
    if result.timed_out:
        raise SbxError("sbx.timeout", {"args": list(args)}, f"{what}: command timed out")
    if result.exit_code != 0:
        raise SbxError(
            "sbx.command_failed",
            _params(args, result.exit_code),
            f"{what}: sbx exited with code {result.exit_code}",
            raw=raw_fragment(combine_fragments(result.stderr, result.stdout)),
            exit_code=result.exit_code,
        )


def _params(args: Sequence[str], exit_code: int | None) -> Params:
    # Список строк валиден как JsonValue; cast повторяет стиль client.py.
    return {"args": cast(JsonValue, list(args)), "exitCode": exit_code}
