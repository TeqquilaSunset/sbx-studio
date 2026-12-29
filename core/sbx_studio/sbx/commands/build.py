"""Команды конвейера сборки: ``create``, ``exec``, ``stop``, ``rm``, ``template save/load``.

Примесь настоящего клиента (``BuildCommands``) работает через ``_run`` и
``_runner`` хоста (``SbxClient``), примесь подделки (``BuildFake``) имитирует
долгую сборку, строки проверок и шаблон (демо-режим, тесты). Модели и разбор —
здесь же (общие ``models.py`` и ``parsers.py`` не расширяются).

Сборка кита и сохранение шаблона — длительные команды (``TIMEOUT_LONG_S``, 15 минут):
дескриптор сборки кладётся в ``_active`` хоста, цикл ожидания проверяет событие
``cancel`` и завершает только своё дерево процессов. Сценарий проверок подаётся
на стандартный ввод команды ``exec … bash -s``; строки ``check-result`` разбираются
терпимо.
"""

from __future__ import annotations

import logging
import re
import threading
import time
from typing import TYPE_CHECKING, Literal, Protocol, cast

from pydantic import JsonValue

from sbx_studio.platform.processes import (
    TIMEOUT_LONG_S,
    TIMEOUT_NORMAL_S,
    OutputCallback,
    current_scope,
)
from sbx_studio.sbx.commands._results import command_params, ensure_ok
from sbx_studio.sbx.models import TemplateImage, TolerantModel
from sbx_studio.sbx.parsers import (
    SbxError,
    combine_fragments,
    raw_fragment,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Sequence

    from sbx_studio.platform.processes import (
        CommandScope,
        OutputStream,
        ProcessHandle,
        ProcessResult,
        ProcessRunner,
    )
    from sbx_studio.sbx.fixtures import RecordStore

_logger = logging.getLogger(__name__)

#: Такт проверки события отмены у долгой сборки.
BUILD_POLL_SEC = 0.2
#: Порог простоя сборки: дольше этого без вывода — предупреждение в журнал операции.
#: Сборка не снимается: легитимный шаг RUN без вывода может идти долго.
BUILD_IDLE_WARN_S = 120.0
#: Таймаут сценария проверок (одна команда в сборочной песочнице).
CHECKS_TIMEOUT_S = 600.0
#: Таймаут создания чистой песочницы из шаблона: холодное создание может занять минуты.
CREATE_TIMEOUT_S = 600.0
#: Политика ``--pull`` при создании песочницы из шаблона (``sbx create --pull``).
TemplatePullPolicy = Literal["always", "missing", "never"]

#: Сколько длится имитация сборки в демо-режиме.
DEMO_BUILD_SEC = 6.0
#: Такт имитации сборки.
DEMO_BUILD_TICK_SEC = 0.2
#: Печатается «готово» столько секунд до конца имитации.
DEMO_READY_BEFORE_SEC = 2.0
#: Пауза между строками проверок в демо-режиме.
DEMO_CHECKS_PAUSE_SEC = 0.15

_KIT_TAG_RE = re.compile(r"sbx-kit-src:(kit-[0-9a-f]+)")
_SAVED_TEMPLATE_RE = re.compile(r"Saved template\s+(\S+)")

# Одиннадцать строк вывода сценария проверок демо-образа.
_DEMO_CHECK_LINES: tuple[str, ...] = (
    "check-result opencode-version pass opencode v2.5.1",
    "check-result dotnet-version pass 10.0.405",
    "check-result python-version pass Python 3.12.16",
    "check-result node-version pass v26.15.0",
    "check-result cert.corp-ca pass parseable",
    "check-result group.github skip no probe",
    "check-result group.npm skip no probe",
    "check-result group.nuget pass probe ok",
    "check-result group.opencode pass probe ok",
    "check-result group.pypi skip no probe",
    "check-result network.default-deny pass blocked",
)

_DEMO_KIT_TAG = "kit-demo0000demo"


# --- сборка аргументов (общая для клиента и подделки) -----------------------


def build_kit_args(sandbox: str, kit_dir: str) -> list[str]:
    """Сборка кита в сборочной песочнице: ``sbx create --name <имя> <каталог>``."""
    return ["create", "--name", sandbox, kit_dir]


def run_checks_args(sandbox: str) -> list[str]:
    """Запуск сценария проверок через stdin: ``env -u BASH_ENV bash -s``."""
    return ["exec", sandbox, "--", "env", "-u", "BASH_ENV", "bash", "-s"]


def stop_sandbox_args(name: str) -> list[str]:
    return ["stop", name]


def remove_sandbox_args(name: str) -> list[str]:
    return ["rm", name, "--force"]


def template_save_args(sandbox: str, tag: str, output: str | None = None) -> list[str]:
    args = ["template", "save", sandbox, tag]
    if output is not None:
        args += ["--output", output]
    return args


def template_load_args(tar: str) -> list[str]:
    return ["template", "load", tar]


def create_from_template_args(
    sandbox: str, reference: str, *, template_pull: TemplatePullPolicy = "never"
) -> list[str]:
    """Чистая песочница из шаблона: ``create --name … --template … --pull <политика> shell``.

    По умолчанию ``--pull never``: локальный шаблон уже в хранилище ``sbx``;
    для ссылки на реестр вызывающий передаёт ``always`` (T-3.1.9).
    """
    return ["create", "--name", sandbox, "--template", reference, "--pull", template_pull, "shell"]


def template_remove_args(reference: str) -> list[str]:
    return ["template", "rm", "--force", reference]


# --- модели и разбор --------------------------------------------------------


class CheckResult(TolerantModel):
    """Строка ``check-result <id> <pass|fail|skip> <detail>`` сценария проверок."""

    id: str = ""
    status: str = ""
    detail: str = ""


class BuildOutcome(TolerantModel):
    """Итог сборки кита: тег служебного образа ``sbx-kit-src:kit-<hex>``."""

    kit_tag: str | None = None


def parse_check_results(text: str) -> list[CheckResult]:
    """Разбирает строки ``check-result``; прочие строки игнорируются.

    Без детали (третья часть отсутствует) подробность — пустая строка.
    """
    results: list[CheckResult] = []
    for raw in text.splitlines():
        line = raw.strip()
        if not line.startswith("check-result "):
            continue
        parts = line.split(maxsplit=3)
        results.append(
            CheckResult(
                id=parts[1] if len(parts) > 1 else "",
                status=parts[2] if len(parts) > 2 else "",
                detail=parts[3] if len(parts) > 3 else "",
            )
        )
    return results


def kit_tag_from_output(text: str) -> str | None:
    """Первое упоминание ``sbx-kit-src:kit-<hex>`` в выводе сборки."""
    match = _KIT_TAG_RE.search(text)
    return match.group(1) if match is not None else None


def template_reference_from_output(text: str) -> str | None:
    """Ссылка ``docker.io/library/<имя>:<тег>`` из строки ``Saved template …``."""
    match = _SAVED_TEMPLATE_RE.search(text)
    return match.group(1) if match is not None else None


# --- общий протокол и примеси ------------------------------------------------


class BuildApi(Protocol):
    """Команды конвейера сборки: их реализуют ``SbxClient`` и ``FakeSbx``."""

    def build_kit(
        self,
        sandbox: str,
        kit_dir: str,
        *,
        env_extra: dict[str, str] | None = None,
        on_output: OutputCallback | None = None,
        cancel: threading.Event | None = None,
    ) -> BuildOutcome: ...

    def run_checks(
        self,
        sandbox: str,
        script: str,
        *,
        on_output: OutputCallback | None = None,
    ) -> list[CheckResult]: ...

    def stop_sandbox(self, name: str, *, on_output: OutputCallback | None = None) -> None: ...

    def remove_sandbox(self, name: str, *, on_output: OutputCallback | None = None) -> None: ...

    def template_save(
        self,
        sandbox: str,
        tag: str,
        *,
        output: str | None = None,
        on_output: OutputCallback | None = None,
    ) -> str: ...

    def template_load(self, tar: str, *, on_output: OutputCallback | None = None) -> None: ...

    def list_all_templates(self, *, on_output: OutputCallback | None = None) -> list[TemplateImage]:
        """Все шаблоны, включая служебные образы сборщика (поиск тега кита)."""
        ...

    def create_from_template(
        self,
        sandbox: str,
        reference: str,
        *,
        template_pull: TemplatePullPolicy = "never",
        env_extra: dict[str, str] | None = None,
        on_output: OutputCallback | None = None,
    ) -> None: ...

    def template_remove(
        self, reference: str, *, on_output: OutputCallback | None = None
    ) -> None: ...


class BuildCommands:
    """Примесь настоящего клиента: команды сборки на ``_run``/``_runner`` хоста."""

    if TYPE_CHECKING:
        # Атрибуты хоста (SbxClient): объявлены только для проверки типов.
        _executable: Sequence[str]

        _env_extra: dict[str, str] | None

        _active: dict[ProcessHandle, CommandScope | None]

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

    def build_kit(
        self,
        sandbox: str,
        kit_dir: str,
        *,
        env_extra: dict[str, str] | None = None,
        on_output: OutputCallback | None = None,
        cancel: threading.Event | None = None,
    ) -> BuildOutcome:
        """Сборка кита: поток вывода, отмена через ``cancel``, итог — тег кита.

        Процесс запускается напрямую через бегунок хоста — нужен дескриптор,
        чтобы завершить только своё дерево процессов. Длительная команда идёт
        без таймаута; ``BUILDX_BUILDER`` из ``env_extra`` дополняет окружение хоста.
        Если вывода нет дольше ``BUILD_IDLE_WARN_S``, в журнал операции уходит
        предупреждение (и повторяется каждые ``BUILD_IDLE_WARN_S``) — сборка
        продолжается, отмена по-прежнему работает.
        """
        args = build_kit_args(sandbox, kit_dir)
        merged_env = {**(self._env_extra or {}), **(env_extra or {})}
        watch_lock = threading.Lock()
        started_at = time.monotonic()
        last_output = started_at
        last_warning = started_at

        def watch_output(stream: OutputStream, line: str) -> None:
            nonlocal last_output
            with watch_lock:
                last_output = time.monotonic()
            if on_output is not None:
                on_output(stream, line)

        def warn_if_idle() -> None:
            nonlocal last_warning
            now = time.monotonic()
            with watch_lock:
                idle = now - last_output
                since_warning = now - last_warning
            if idle < BUILD_IDLE_WARN_S or since_warning < BUILD_IDLE_WARN_S:
                return
            last_warning = now
            text = f"no build output for {int(idle)} s"
            _logger.warning("build kit: %s", text)
            if on_output is not None:
                on_output("stderr", text)

        try:
            handle = self._runner.start(
                [*self._executable, *args],
                timeout=None,
                env_extra=merged_env,
                on_output=watch_output,
            )
        except OSError as exc:
            raise SbxError(
                "sbx.start_failed",
                command_params(args, None) | {"reason": type(exc).__name__},
                f"build kit failed to start: {exc}",
            ) from exc
        with self._active_lock:
            self._active[handle] = current_scope()
        try:
            while True:
                if cancel is not None and cancel.is_set():
                    handle.cancel()
                try:
                    result = handle.wait(timeout=BUILD_POLL_SEC)
                except TimeoutError:
                    warn_if_idle()
                    continue
                break
        finally:
            with self._active_lock:
                self._active.pop(handle, None)
        if result.cancelled:
            raise SbxError(
                "sbx.cancelled",
                {"args": list(args)},
                "build kit: command was cancelled",
                raw=raw_fragment(combine_fragments(result.stderr, result.stdout)),
            )
        if result.exit_code != 0:
            raise SbxError(
                "sbx.command_failed",
                command_params(args, result.exit_code),
                f"build kit: sbx exited with code {result.exit_code}",
                raw=raw_fragment(combine_fragments(result.stderr, result.stdout)),
                exit_code=result.exit_code,
            )
        text = _output_text(result)
        return BuildOutcome(kit_tag=kit_tag_from_output(text))

    def run_checks(
        self,
        sandbox: str,
        script: str,
        *,
        on_output: OutputCallback | None = None,
    ) -> list[CheckResult]:
        """Сценарий проверок через stdin; строки ``check-result`` — результат."""
        args = run_checks_args(sandbox)
        result = self._run(
            args,
            stdin=script.encode("utf-8"),
            timeout=CHECKS_TIMEOUT_S,
            on_output=on_output,
        )
        ensure_ok(result, args, "run checks")
        return parse_check_results(_output_text(result))

    def stop_sandbox(self, name: str, *, on_output: OutputCallback | None = None) -> None:
        args = stop_sandbox_args(name)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "stop sandbox")

    def remove_sandbox(self, name: str, *, on_output: OutputCallback | None = None) -> None:
        args = remove_sandbox_args(name)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "remove sandbox")

    def template_save(
        self,
        sandbox: str,
        tag: str,
        *,
        output: str | None = None,
        on_output: OutputCallback | None = None,
    ) -> str:
        """Сохраняет шаблон; возвращает ссылку из строки ``Saved template …``."""
        args = template_save_args(sandbox, tag, output)
        result = self._run(args, timeout=TIMEOUT_LONG_S, on_output=on_output)
        ensure_ok(
            result,
            args,
            "template save",
            timeout_seconds=TIMEOUT_LONG_S,
            timeout_hints=["build.template_save_timeout"],
        )
        reference = template_reference_from_output(result.stdout)
        if reference is None:
            raise SbxError(
                "sbx.parse_failed",
                {
                    "what": "template save",
                    "expected": "Saved template <reference>",
                    "got": "no Saved template line",
                },
                "template save: output has no Saved template line",
                raw=raw_fragment(combine_fragments(result.stderr, result.stdout)),
            )
        return reference

    def template_load(self, tar: str, *, on_output: OutputCallback | None = None) -> None:
        args = template_load_args(tar)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "template load")

    def create_from_template(
        self,
        sandbox: str,
        reference: str,
        *,
        template_pull: TemplatePullPolicy = "never",
        env_extra: dict[str, str] | None = None,
        on_output: OutputCallback | None = None,
    ) -> None:
        """Создаёт чистую песочницу из шаблона с заданной политикой ``--pull``."""
        args = create_from_template_args(sandbox, reference, template_pull=template_pull)
        merged_env = {**(self._env_extra or {}), **(env_extra or {})}
        try:
            handle = self._runner.start(
                [*self._executable, *args],
                timeout=CREATE_TIMEOUT_S,
                env_extra=merged_env,
                on_output=on_output,
            )
        except OSError as exc:
            raise SbxError(
                "sbx.start_failed",
                command_params(args, None) | {"reason": type(exc).__name__},
                f"create from template failed to start: {exc}",
            ) from exc
        with self._active_lock:
            self._active[handle] = current_scope()
        try:
            result = handle.wait()
        finally:
            with self._active_lock:
                self._active.pop(handle, None)
        ensure_ok(result, args, "create from template")

    def template_remove(self, reference: str, *, on_output: OutputCallback | None = None) -> None:
        args = template_remove_args(reference)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "template remove")


class BuildFake:
    """Примесь подделки: имитация сборки, проверок и шаблона (демо-режим, тесты)."""

    if TYPE_CHECKING:
        # Атрибуты хоста (FakeSbx): объявлены только для проверки типов.
        _sleep: Callable[[float], None]

        _records: RecordStore

        def list_templates(
            self, *, on_output: OutputCallback | None = None
        ) -> list[TemplateImage]: ...

    def _pause(self, seconds: float) -> None:
        self._sleep(seconds)

    def build_kit(
        self,
        sandbox: str,
        kit_dir: str,
        *,
        env_extra: dict[str, str] | None = None,
        on_output: OutputCallback | None = None,
        cancel: threading.Event | None = None,
    ) -> BuildOutcome:
        del env_extra
        args = build_kit_args(sandbox, kit_dir)

        def emit(line: str) -> None:
            if on_output is not None:
                on_output("stdout", line)

        emit("KITS building…")
        elapsed = 0.0
        ready_emitted = False
        while elapsed < DEMO_BUILD_SEC:
            if cancel is not None and cancel.is_set():
                raise SbxError(
                    "sbx.cancelled",
                    {"args": list(args)},
                    "fake sbx: build cancelled",
                )
            self._pause(DEMO_BUILD_TICK_SEC)
            elapsed = round(elapsed + DEMO_BUILD_TICK_SEC, 6)
            if not ready_emitted and elapsed >= DEMO_BUILD_SEC - DEMO_READY_BEFORE_SEC:
                emit("✓ assembled kit image ready (cached)")
                ready_emitted = True
        if cancel is not None and cancel.is_set():
            raise SbxError(
                "sbx.cancelled",
                {"args": list(args)},
                "fake sbx: build cancelled",
            )
        emit(f"Created sandbox {sandbox}")
        return BuildOutcome(kit_tag=_DEMO_KIT_TAG)

    def run_checks(
        self,
        sandbox: str,
        script: str,
        *,
        on_output: OutputCallback | None = None,
    ) -> list[CheckResult]:
        del sandbox, script
        for line in _DEMO_CHECK_LINES:
            if on_output is not None:
                on_output("stdout", line)
            self._pause(DEMO_CHECKS_PAUSE_SEC)
        return parse_check_results("\n".join(_DEMO_CHECK_LINES))

    def stop_sandbox(self, name: str, *, on_output: OutputCallback | None = None) -> None:
        del name, on_output

    def remove_sandbox(self, name: str, *, on_output: OutputCallback | None = None) -> None:
        del name, on_output

    def template_save(
        self,
        sandbox: str,
        tag: str,
        *,
        output: str | None = None,
        on_output: OutputCallback | None = None,
    ) -> str:
        del sandbox, output, on_output
        return f"docker.io/library/{tag}"

    def template_load(self, tar: str, *, on_output: OutputCallback | None = None) -> None:
        del tar, on_output

    def list_all_templates(self, *, on_output: OutputCallback | None = None) -> list[TemplateImage]:
        """Подделка не фильтрует служебные образы: полный список совпадает с обычным."""
        return self.list_templates(on_output=on_output)

    def _demo_no_change(self, args: list[str], what: str) -> SbxError:
        return SbxError(
            "sbx.demo_no_record",
            {"args": cast(JsonValue, list(args))},
            f"fake sbx: {what} is unavailable in demo: {list(args)}",
        )

    def create_from_template(
        self,
        sandbox: str,
        reference: str,
        *,
        template_pull: TemplatePullPolicy = "never",
        env_extra: dict[str, str] | None = None,
        on_output: OutputCallback | None = None,
    ) -> None:
        del env_extra, on_output
        raise self._demo_no_change(
            create_from_template_args(sandbox, reference, template_pull=template_pull),
            "creating sandbox from template",
        )

    def template_remove(self, reference: str, *, on_output: OutputCallback | None = None) -> None:
        del on_output
        raise self._demo_no_change(template_remove_args(reference), "removing template")


def _output_text(result: ProcessResult) -> str:
    """Объединённый вывод команды: stdout и stderr, без обрезки."""
    return "\n".join(part for part in (result.stdout, result.stderr) if part)


__all__ = [
    "BUILD_IDLE_WARN_S",
    "BUILD_POLL_SEC",
    "CHECKS_TIMEOUT_S",
    "CREATE_TIMEOUT_S",
    "DEMO_BUILD_SEC",
    "BuildApi",
    "BuildCommands",
    "BuildFake",
    "BuildOutcome",
    "CheckResult",
    "TemplatePullPolicy",
    "build_kit_args",
    "create_from_template_args",
    "kit_tag_from_output",
    "parse_check_results",
    "remove_sandbox_args",
    "run_checks_args",
    "stop_sandbox_args",
    "template_load_args",
    "template_reference_from_output",
    "template_remove_args",
    "template_save_args",
]
