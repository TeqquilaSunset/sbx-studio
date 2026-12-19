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
живёт до установки события ``cancel`` и завершает только своё дерево процессов;
её дескриптор не регистрируется в ``_active`` хоста, поэтому ``cancel_active``
клиента (отмена чужой операции) подписку не задевает. Потребитель держит
вызов в потоке-исполнителе.

Команды управления демоном (T-3.6.1): ``daemon restart`` и ``daemon stop``
идут как обычные текстовые команды через ``_run``. ``daemon start`` — особый
случай: только с ``--detach`` и через ``run_detached`` хоста, чтобы поднятый
демон пережил отмену операции и остановку ядра (без объекта задания и без
``_active``). Записей этих команд в демо-наборе нет — подделка отвечает
``sbx.demo_no_record`` (операции демона в демо-режиме CLI не вызывают).
"""

from __future__ import annotations

import threading
from typing import TYPE_CHECKING, Any, Protocol

from sbx_studio.platform.processes import (
    TIMEOUT_FAST_S,
    TIMEOUT_NORMAL_S,
    OutputCallback,
    ProcessResult,
    ProcessRunner,
)
from sbx_studio.sbx.commands._results import command_params, ensure_ok
from sbx_studio.sbx.fixtures import RecordStore, SbxRecord
from sbx_studio.sbx.models import TolerantModel
from sbx_studio.sbx.parsers import (
    SbxError,
    combine_fragments,
    expect_sequence,
    get_bool,
    get_str,
    raw_fragment,
)

if TYPE_CHECKING:
    from collections.abc import Sequence

#: Такт проверки события отмены у живого потока ``--follow``.
FOLLOW_POLL_SEC = 0.2


# --- сборка аргументов (общая для клиента и подделки) -----------------------


def settings_list_args() -> list[str]:
    return ["settings", "ls", "--json"]


def daemon_status_args() -> list[str]:
    return ["daemon", "status"]


def daemon_start_args(*, detach: bool = True) -> list[str]:
    """Аргументы запуска демона; приложение поднимает его только с ``--detach``."""
    args = ["daemon", "start"]
    if detach:
        args.append("--detach")
    return args


def daemon_restart_args() -> list[str]:
    return ["daemon", "restart"]


def daemon_stop_args() -> list[str]:
    return ["daemon", "stop"]


def daemon_logs_args(limit: int) -> list[str]:
    return ["daemon", "logs", "-n", str(limit)]


def daemon_logs_follow_args() -> list[str]:
    return ["daemon", "logs", "--follow"]


# --- модели и разбор --------------------------------------------------------


class SettingEntry(TolerantModel):
    """Строка ``sbx settings ls --json``; значение и умолчание — произвольный JSON.

    С 0.57.0 приходят ``type``, ``description``, ``requires_restart`` и
    ``env_var``; запись 0.56.0 без них разбирается с умолчаниями (пакет 3.6,
    FR-SET-01): тип — ``unknown``, описание пусто, перезапуск не требуется,
    переменной окружения нет.
    """

    key: str = ""
    value: Any = None
    source: str = ""
    default: Any = None
    type: str = "unknown"
    description: str = ""
    requires_restart: bool = False
    env_var: str | None = None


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


def _setting_entry(data: dict[str, Any]) -> SettingEntry:
    """Строка таблицы настроек из ответа CLI; необязательные поля — с умолчаниями."""
    return SettingEntry(
        key=get_str(data, "key"),
        value=data.get("value"),
        source=get_str(data, "source"),
        default=data.get("default"),
        type=get_str(data, "type") or "unknown",
        description=get_str(data, "description"),
        requires_restart=get_bool(data, "requires_restart"),
        env_var=get_str(data, "env_var") or None,
    )


def parse_settings_list(payload: Any, *, raw: str = "") -> list[SettingEntry]:
    """Разбирает список настроек; строка без ключа читается как пустая запись."""
    items = expect_sequence(payload, what="settings ls", raw=raw)
    entries: list[SettingEntry] = []
    for item in items:
        data = item if isinstance(item, dict) else {}
        entries.append(_setting_entry(data))
    return entries


def parse_settings_get(payload: Any, *, raw: str = "") -> SettingEntry:
    """Разбирает полную запись одной настройки (``sbx settings get KEY --format json``)."""
    data = payload if isinstance(payload, dict) else {}
    return _setting_entry(data)


def split_log_lines(text: str) -> list[str]:
    """Строки хвоста журнала; концы строк нормализованы самой записью ответа."""
    return text.splitlines()


# --- общий протокол и примеси ------------------------------------------------


class DiagnosticsApi(Protocol):
    """Команды диагностики: их реализуют ``SbxClient`` и ``FakeSbx``."""

    def settings_list(self, *, on_output: OutputCallback | None = None) -> list[SettingEntry]: ...

    def daemon_status(self, *, on_output: OutputCallback | None = None) -> DaemonStatus: ...

    def daemon_start(self, *, detach: bool = True, on_output: OutputCallback | None = None) -> str:
        """Запуск демона; без ``--detach`` команда остаётся на переднем плане."""

    def daemon_restart(self, *, on_output: OutputCallback | None = None) -> str: ...

    def daemon_stop(self, *, on_output: OutputCallback | None = None) -> str: ...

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

        def _run(
            self,
            args: Sequence[str],
            *,
            stdin: bytes | None = None,
            timeout: float | None = TIMEOUT_NORMAL_S,
            on_output: OutputCallback | None = None,
        ) -> ProcessResult: ...

        _runner: ProcessRunner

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
        ensure_ok(result, args, "daemon status")
        return parse_daemon_status(result.stdout)

    def daemon_start(self, *, detach: bool = True, on_output: OutputCallback | None = None) -> str:
        """Запуск демона: мимо ``_run`` — без объекта задания и без ``_active``.

        Команда идёт через ``run_detached`` хоста: поднятый демон переживает
        отмену операции и остановку ядра, ``cancel_active`` клиента её не
        задевает. ``--detach`` обязателен: без него команда остаётся на
        переднем плане. Вывод короткий, в журнал идёт после завершения команды.
        """
        args = daemon_start_args(detach=detach)
        try:
            result = self._runner.run_detached(
                [*self._executable, *args], env_extra=self._env_extra
            )
        except OSError as exc:
            raise SbxError(
                "sbx.start_failed",
                {"args": list(args), "reason": type(exc).__name__},
                f"daemon start: sbx failed to start: {exc}",
            ) from exc
        ensure_ok(result, args, "daemon start")
        if on_output is not None:
            for line in result.stdout.splitlines():
                on_output("stdout", line)
            for line in result.stderr.splitlines():
                on_output("stderr", line)
        return combine_fragments(result.stdout, result.stderr)

    def daemon_restart(self, *, on_output: OutputCallback | None = None) -> str:
        """Перезапуск демона: обычная текстовая команда (останавливает песочницы)."""
        args = daemon_restart_args()
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "daemon restart")
        return combine_fragments(result.stdout, result.stderr)

    def daemon_stop(self, *, on_output: OutputCallback | None = None) -> str:
        """Остановка демона: обычная текстовая команда (останавливает песочницы)."""
        args = daemon_stop_args()
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "daemon stop")
        return combine_fragments(result.stdout, result.stderr)

    def daemon_logs(
        self, limit: int = 100, *, on_output: OutputCallback | None = None
    ) -> list[str]:
        """Одноразовый хвост журнала демона: последние ``limit`` строк."""
        args = daemon_logs_args(limit)
        result = self._run(args, timeout=TIMEOUT_FAST_S, on_output=on_output)
        ensure_ok(result, args, "daemon logs")
        return split_log_lines(result.stdout)

    def daemon_logs_follow(
        self,
        *,
        on_output: OutputCallback | None = None,
        cancel: threading.Event | None = None,
    ) -> None:
        """Поток новых строк журнала: без таймаута, до установки ``cancel`` (10.5.3).

        Процесс запускается напрямую через бегунок хоста — нужен дескриптор,
        чтобы завершить только своё дерево. Дескриптор не попадает в ``_active``
        хоста: ``cancel_active`` отменяет все идущие команды клиента и задел бы
        подписку на журнал, когда отменяется чужая операция (например, правило
        сети). Подписка завершается только своим событием. Итог вызова не
        проверяется: команда завершается отменой, и её исход — всегда
        «отменено». Ненулевой код без отмены — сбой самого CLI, ошибка поднимается.
        """
        args = daemon_logs_follow_args()
        handle = self._runner.start(
            [*self._executable, *args],
            timeout=None,
            env_extra=self._env_extra,
            on_output=on_output,
        )
        while True:
            if cancel is not None and cancel.is_set():
                handle.cancel()
            try:
                result = handle.wait(timeout=FOLLOW_POLL_SEC)
            except TimeoutError:
                continue
            break
        if not result.cancelled and result.exit_code not in (0, None):
            raise SbxError(
                "sbx.command_failed",
                command_params(args, result.exit_code),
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

    def daemon_start(self, *, detach: bool = True, on_output: OutputCallback | None = None) -> str:
        return self._daemon_text(daemon_start_args(detach=detach), on_output)

    def daemon_restart(self, *, on_output: OutputCallback | None = None) -> str:
        return self._daemon_text(daemon_restart_args(), on_output)

    def daemon_stop(self, *, on_output: OutputCallback | None = None) -> str:
        return self._daemon_text(daemon_stop_args(), on_output)

    def _daemon_text(self, args: list[str], on_output: OutputCallback | None) -> str:
        """Команды управления демоном: записей нет — честный ``sbx.demo_no_record``.

        Операции демона в демо-режиме CLI не вызывают (T-3.6.1), поэтому подделка
        отвечает так же, как примеси настройки окружения.
        """
        record = self._emulate_call(args)
        self._stream(record, on_output)
        return record.output_text()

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
