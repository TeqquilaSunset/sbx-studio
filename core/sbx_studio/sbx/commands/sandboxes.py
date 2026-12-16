"""Команды песочниц: ``create``, ``run --detach``, ``port publish/unpublish``.

Примесь настоящего клиента (``SandboxesCommands``) работает через ``_run`` и
``_runner`` хоста (``SbxClient``), примесь подделки (``SandboxesFake``) честно
отвечает ``sbx.demo_no_record``: записей для этих команд нет. Модели и разбор
берутся из общих ``models.py`` и ``parsers.py``.

Проверка имени повторяет правила CLI (FR-SBX-02): 2-63 символа, ASCII-буквы,
цифры, дефисы и точки; каждая часть между точками начинается и кончается
буквой или цифрой; ``default`` и имена устройств Windows зарезервированы.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING, Any, Protocol, cast

from pydantic import JsonValue

from sbx_studio.platform.processes import TIMEOUT_FAST_S, TIMEOUT_NORMAL_S, OutputCallback
from sbx_studio.sbx.commands._results import ensure_ok
from sbx_studio.sbx.commands.build import CREATE_TIMEOUT_S
from sbx_studio.sbx.models import PortMapping, SandboxInfo
from sbx_studio.sbx.parsers import SbxError, parse_ports

if TYPE_CHECKING:
    import threading

    from sbx_studio.platform.processes import ProcessHandle, ProcessResult, ProcessRunner

#: Минимально и максимально допустимая длина имени песочницы.
SANDBOX_NAME_MIN = 2
SANDBOX_NAME_MAX = 63

_ASCII_NAME_RE = re.compile(r"^[A-Za-z0-9.-]+$")
_ASCII_ALNUM = frozenset("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")

#: Имена устройств Windows, зарезервированные CLI (и с суффиксом после точки).
_WINDOWS_DEVICE_NAMES = frozenset(
    {"con", "prn", "aux", "nul"}
    | {f"com{index}" for index in range(1, 10)}
    | {f"lpt{index}" for index in range(1, 10)}
)


def sandbox_name_problem(name: str) -> str | None:
    """Проверка имени песочницы по правилам ``sbx``; ``None`` — имя допустимо.

    Коды причины: ``length`` (длина вне 2-63), ``characters`` (запрещённые
    символы), ``part`` (часть между точками начинается или кончается не буквой
    и не цифрой), ``reserved`` (``default`` или имя устройства Windows).
    """
    if not SANDBOX_NAME_MIN <= len(name) <= SANDBOX_NAME_MAX:
        return "length"
    if _ASCII_NAME_RE.fullmatch(name) is None:
        return "characters"
    parts = name.split(".")
    for part in parts:
        if not part or part[0] not in _ASCII_ALNUM or part[-1] not in _ASCII_ALNUM:
            return "part"
    lowered = name.lower()
    if lowered == "default":
        return "reserved"
    # Имя устройства Windows зарезервировано и с расширением после точки.
    if parts[0].lower() in _WINDOWS_DEVICE_NAMES:
        return "reserved"
    return None


# --- сборка аргументов (общая для клиента и подделки) -----------------------


def create_sandbox_args(
    name: str,
    *,
    template: str | None = None,
    agent: str = "shell",
    workspaces: Sequence[str] = (),
    env: Mapping[str, str] | None = None,
    cpus: int | None = None,
    memory: str | None = None,
    publish: Sequence[str] = (),
) -> list[str]:
    """Аргументы ``sbx create``: флаги в фиксированном порядке, затем агент и папки."""
    args = ["create", "--name", name]
    if template is not None:
        args += ["--template", template, "--pull", "never"]
    if env:
        for key in sorted(env):
            args += ["-e", f"{key}={env[key]}"]
    if cpus is not None:
        args += ["--cpus", str(cpus)]
    if memory is not None:
        args += ["-m", memory]
    for spec in publish:
        args += ["-p", spec]
    args.append(agent)
    args.extend(workspaces)
    return args


def start_sandbox_args(name: str) -> list[str]:
    """Запуск остановленной песочницы без интерактивного сеанса."""
    return ["run", "--name", name, "--detach"]


def sandbox_env_args(name: str) -> list[str]:
    """Фактические переменные песочницы: ``sbx exec ИМЯ -- printenv``."""
    return ["exec", name, "--", "printenv"]


def parse_env_lines(text: str) -> list[tuple[str, str]]:
    """Разбор вывода ``printenv``: строки NAME=VALUE, значение может содержать ``=``."""
    entries: list[tuple[str, str]] = []
    for raw in text.splitlines():
        line = raw.rstrip("\r")
        if not line:
            continue
        name, separator, value = line.partition("=")
        if not separator or not name:
            continue
        entries.append((name, value))
    return entries


def publish_port_args(name: str, spec: str) -> list[str]:
    return ["port", "publish", name, spec, "--json"]


def unpublish_port_args(name: str, spec: str) -> list[str]:
    return ["port", "unpublish", name, spec, "--json"]


def parse_port_mappings(payload: Any, *, raw: str = "") -> list[PortMapping]:
    """Разбор ответа ``port publish/unpublish`` — та же форма, что у ``port ls``."""
    return parse_ports(payload, raw=raw)


# --- общий протокол и примеси ------------------------------------------------


class SandboxesApi(Protocol):
    """Команды песочниц: их реализуют ``SbxClient`` и ``FakeSbx``."""

    def create_sandbox(
        self,
        name: str,
        *,
        template: str | None,
        agent: str = "shell",
        workspaces: Sequence[str] = (),
        env: Mapping[str, str] | None = None,
        cpus: int | None = None,
        memory: str | None = None,
        publish: Sequence[str] = (),
        on_output: OutputCallback | None = None,
    ) -> SandboxInfo: ...

    def start_sandbox(self, name: str, *, on_output: OutputCallback | None = None) -> None: ...

    def publish_port(
        self, name: str, spec: str, *, on_output: OutputCallback | None = None
    ) -> list[PortMapping]: ...

    def unpublish_port(
        self, name: str, spec: str, *, on_output: OutputCallback | None = None
    ) -> list[PortMapping]: ...

    def sandbox_env(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> list[tuple[str, str]]: ...


class SandboxesCommands:
    """Примесь настоящего клиента: команды песочниц на ``_run``/``_runner`` хоста."""

    if TYPE_CHECKING:
        # Атрибуты хоста (SbxClient): объявлены только для проверки типов.
        _executable: Sequence[str]

        _env_extra: dict[str, str] | None

        _active: set[ProcessHandle]

        _runner: ProcessRunner

        _active_lock: threading.Lock

        def _run(
            self,
            args: Sequence[str],
            *,
            stdin: bytes | None = None,
            timeout: float | None = TIMEOUT_NORMAL_S,
            on_output: OutputCallback | None = None,
        ) -> ProcessResult: ...

        def inspect(self, name: str, *, on_output: OutputCallback | None = None) -> SandboxInfo: ...

        def _run_and_parse_json(
            self,
            args: Sequence[str],
            *,
            what: str,
            stdin: bytes | None = None,
            timeout: float | None = TIMEOUT_NORMAL_S,
            on_output: OutputCallback | None = None,
        ) -> Any: ...

    def create_sandbox(
        self,
        name: str,
        *,
        template: str | None,
        agent: str = "shell",
        workspaces: Sequence[str] = (),
        env: Mapping[str, str] | None = None,
        cpus: int | None = None,
        memory: str | None = None,
        publish: Sequence[str] = (),
        on_output: OutputCallback | None = None,
    ) -> SandboxInfo:
        """Создаёт песочницу (таймаут ``CREATE_TIMEOUT_S``) и возвращает ``inspect``."""
        args = create_sandbox_args(
            name,
            template=template,
            agent=agent,
            workspaces=workspaces,
            env=env,
            cpus=cpus,
            memory=memory,
            publish=publish,
        )
        result = self._run(args, timeout=CREATE_TIMEOUT_S, on_output=on_output)
        ensure_ok(result, args, "create sandbox")
        return self.inspect(name)

    def start_sandbox(self, name: str, *, on_output: OutputCallback | None = None) -> None:
        args = start_sandbox_args(name)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "start sandbox")

    def publish_port(
        self, name: str, spec: str, *, on_output: OutputCallback | None = None
    ) -> list[PortMapping]:
        args = publish_port_args(name, spec)
        payload = self._run_and_parse_json(args, what="port publish", on_output=on_output)
        return parse_port_mappings(payload, raw="")

    def unpublish_port(
        self, name: str, spec: str, *, on_output: OutputCallback | None = None
    ) -> list[PortMapping]:
        args = unpublish_port_args(name, spec)
        payload = self._run_and_parse_json(args, what="port unpublish", on_output=on_output)
        return parse_port_mappings(payload, raw="")

    def sandbox_env(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> list[tuple[str, str]]:
        """Читает фактические переменные песочницы; вывод в ошибку не попадает."""
        args = sandbox_env_args(sandbox)
        result = self._run(args, timeout=TIMEOUT_FAST_S, on_output=on_output)
        try:
            ensure_ok(result, args, "read sandbox environment")
        except SbxError as error:
            # Вывод printenv может содержать значения переменных: в тело ошибки
            # (параметры и карточку) его не переносим (NFR-SEC-07); причина и
            # действие из справочника остаются.
            sanitized = SbxError(
                error.body.code,
                dict(error.body.params),
                error.body.technical,
                exit_code=error.exit_code,
            )
            sanitized.body = error.body.model_copy(update={"output": ""})
            raise sanitized from error
        return parse_env_lines(result.stdout)


class SandboxesFake:
    """Примесь подделки: записей для меняющих команд песочниц нет."""

    def create_sandbox(
        self,
        name: str,
        *,
        template: str | None,
        agent: str = "shell",
        workspaces: Sequence[str] = (),
        env: Mapping[str, str] | None = None,
        cpus: int | None = None,
        memory: str | None = None,
        publish: Sequence[str] = (),
        on_output: OutputCallback | None = None,
    ) -> SandboxInfo:
        del on_output
        raise self._sandbox_no_record(
            create_sandbox_args(
                name,
                template=template,
                agent=agent,
                workspaces=workspaces,
                env=env,
                cpus=cpus,
                memory=memory,
                publish=publish,
            ),
            "creating sandbox",
        )

    def start_sandbox(self, name: str, *, on_output: OutputCallback | None = None) -> None:
        del on_output
        raise self._sandbox_no_record(start_sandbox_args(name), "starting sandbox")

    def publish_port(
        self, name: str, spec: str, *, on_output: OutputCallback | None = None
    ) -> list[PortMapping]:
        del on_output
        raise self._sandbox_no_record(publish_port_args(name, spec), "publishing port")

    def unpublish_port(
        self, name: str, spec: str, *, on_output: OutputCallback | None = None
    ) -> list[PortMapping]:
        del on_output
        raise self._sandbox_no_record(unpublish_port_args(name, spec), "unpublishing port")

    def sandbox_env(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> list[tuple[str, str]]:
        del on_output
        raise self._sandbox_no_record(sandbox_env_args(sandbox), "reading sandbox environment")

    def _sandbox_no_record(self, args: list[str], what: str) -> SbxError:
        return SbxError(
            "sbx.demo_no_record",
            {"args": cast(JsonValue, list(args))},
            f"fake sbx: {what} is unavailable in demo: {list(args)}",
        )


__all__ = [
    "CREATE_TIMEOUT_S",
    "SANDBOX_NAME_MAX",
    "SANDBOX_NAME_MIN",
    "SandboxesApi",
    "SandboxesCommands",
    "SandboxesFake",
    "create_sandbox_args",
    "parse_env_lines",
    "parse_port_mappings",
    "publish_port_args",
    "sandbox_env_args",
    "sandbox_name_problem",
    "start_sandbox_args",
    "unpublish_port_args",
]
