"""Собственный сборщик buildx приложения (TD-14, 10.5.2).

Сборщик на драйвере ``docker-container`` с именем ``sbx-studio``; имя передаётся
в окружение процессов ``sbx`` переменной ``BUILDX_BUILDER``. Текущий сборщик
пользователя и настройки Docker Desktop не меняются.
"""

from __future__ import annotations

import contextlib
import json
import logging
import re
import threading
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any, cast

from sbx_studio.platform.processes import (
    TIMEOUT_NORMAL_S,
    OutputCallback,
    ProcessResult,
    ProcessRunner,
)
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized, Params

logger = logging.getLogger("sbx_studio.builder")

#: Имя собственного сборщика приложения.
BUILDER_NAME = "sbx-studio"
#: Драйвер сборщика: у драйвера ``docker`` нет OCI-экспортёра.
BUILDER_DRIVER = "docker-container"
#: Первая загрузка образа BuildKit (~250 МБ) может идти долго.
BOOTSTRAP_TIMEOUT_S = 15 * 60.0
#: Сборка OCI-layout образа кита v3 через Buildx может идти долго (CH-25).
KIT_BUILD_TIMEOUT_S = 60 * 60.0
#: Как часто поток-наблюдатель проверяет отмену сборки кита.
BUILD_CANCEL_POLL_S = 0.2
#: Фрагмент вывода в параметрах ошибки — не длиннее этого числа символов.
MAX_OUTPUT_FRAGMENT = 200

_DRIVER_RE = re.compile(r"^\s*Driver:\s*(.+?)\s*$", re.MULTILINE)
_STATUS_RE = re.compile(r"^\s*Status:\s*(\S+)\s*$", re.MULTILINE)
_ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
_PERSONAL_PATH_RE = re.compile(
    r"\b[a-z]:[\\/](?:Users|Documents and Settings)[\\/][^\s\"']+|/(?:home|Users)/[^\s\"']+",
    re.IGNORECASE,
)


class BuilderState(CamelModel):
    """Состояние собственного сборщика; поля — контракт со слайсом диагностики."""

    name: str
    exists: bool
    running: bool
    driver: str | None = None
    error: Localized | None = None


def parse_builder_inspect(text: str) -> tuple[str | None, bool]:
    """Разбирает вывод ``docker buildx inspect``: драйвер и признак ``running``."""
    clean = _ANSI_RE.sub("", text)
    driver_match = _DRIVER_RE.search(clean)
    driver = driver_match.group(1) if driver_match else None
    statuses = [match.group(1).lower() for match in _STATUS_RE.finditer(clean)]
    running = any(status == "running" for status in statuses)
    return driver, running


def _succeeded(result: ProcessResult) -> bool:
    return result.exit_code == 0 and not result.cancelled and not result.timed_out


def _combined(result: ProcessResult) -> str:
    return f"{result.stdout}\n{result.stderr}"


def _is_daemon_unreachable(text: str) -> bool:
    lower = text.lower()
    markers = (
        "error during connect",
        "dockerdesktoplinuxengine",
        "cannot connect to the docker daemon",
        "failed to connect to the docker api",
        "is the docker daemon running",
        "docker daemon is not running",
        "open //./pipe/docker_engine",
        "connection refused",
        "cannot load builder",
    )
    return any(marker in lower for marker in markers)


def _is_missing_builder(text: str) -> bool:
    lower = text.lower()
    markers = (
        "no builder",
        "builder not found",
        "no such builder",
        "unknown builder",
    )
    return any(marker in lower for marker in markers)


def _is_history_not_found(text: str) -> bool:
    lower = text.lower()
    return "not found" in lower or "no such" in lower


def _classify_failure(result: ProcessResult) -> str:
    """Причина сбоя по коду выхода и тексту вывода (для параметра ``reason``)."""
    lower = _combined(result).lower()
    if "error during connect" in lower or "dockerdesktoplinuxengine" in lower:
        return "docker_desktop_channel"
    if result.exit_code == 125:
        return "hypervisor_or_registry"
    if result.exit_code == 502 or "502 bad gateway" in lower:
        return "network_or_proxy"
    if any(
        token in lower
        for token in ("proxyconnect", "connection refused", "i/o timeout", "no such host")
    ):
        return "network_or_proxy"
    if any(token in lower for token in ("hypervisor", "virtualization", "platform support")):
        return "hypervisor_or_registry"
    return "unknown"


class BuilderManager:
    """Сборщик buildx приложения: статус, создание, bootstrap, удаление."""

    def __init__(
        self,
        executable: str | Sequence[str] = "docker",
        name: str = BUILDER_NAME,
        runner: ProcessRunner | None = None,
    ) -> None:
        self._executable = [executable] if isinstance(executable, str) else list(executable)
        self._name = name
        self._runner = runner if runner is not None else ProcessRunner()

    def builder_env(self) -> dict[str, str]:
        """Окружение для процессов ``sbx``: выбор собственного сборщика (TD-14)."""
        return {"BUILDX_BUILDER": self._name}

    def builder_status(self) -> BuilderState:
        """Только чтение: ``docker buildx inspect <name>`` без ``--bootstrap``."""
        try:
            result = self._runner.run(
                [*self._executable, "buildx", "inspect", self._name],
                timeout=TIMEOUT_NORMAL_S,
            )
        except OSError as error:
            logger.warning("docker buildx inspect failed to start: %s", type(error).__name__)
            return self._unavailable("builder.docker_missing", {"reason": type(error).__name__})
        return self._state_from_inspect(result)

    def ensure(self, *, on_output: OutputCallback | None = None) -> BuilderState:
        """Создаёт сборщик при отсутствии и поднимает его до ``running`` (идемпотентно)."""
        status = self.builder_status()
        if status.error is not None:
            return status
        if status.exists and status.running:
            return status

        exists = status.exists
        driver = status.driver
        if not exists:
            try:
                create_result = self._runner.run(
                    [
                        *self._executable,
                        "buildx",
                        "create",
                        "--name",
                        self._name,
                        "--driver",
                        BUILDER_DRIVER,
                    ],
                    timeout=TIMEOUT_NORMAL_S,
                    on_output=on_output,
                )
            except OSError as error:
                logger.warning("docker buildx create failed to start: %s", type(error).__name__)
                return self._unavailable("builder.docker_missing", {"reason": type(error).__name__})
            if not _succeeded(create_result):
                logger.warning(
                    "docker buildx create failed: exit=%s timedOut=%s",
                    create_result.exit_code,
                    create_result.timed_out,
                )
                return BuilderState(
                    name=self._name,
                    exists=False,
                    running=False,
                    driver=None,
                    error=self._failure("builder.create_failed", create_result),
                )
            exists = True
            driver = BUILDER_DRIVER

        try:
            bootstrap_result = self._runner.run(
                [*self._executable, "buildx", "inspect", self._name, "--bootstrap"],
                timeout=BOOTSTRAP_TIMEOUT_S,
                on_output=on_output,
            )
        except OSError as error:
            logger.warning(
                "docker buildx inspect --bootstrap failed to start: %s",
                type(error).__name__,
            )
            return BuilderState(
                name=self._name,
                exists=exists,
                running=False,
                driver=driver,
                error=Localized(
                    code="builder.docker_missing",
                    params={"reason": type(error).__name__},
                ),
            )
        parsed_driver, running = parse_builder_inspect(_combined(bootstrap_result))
        if not _succeeded(bootstrap_result):
            logger.warning(
                "docker buildx inspect --bootstrap failed: exit=%s timedOut=%s",
                bootstrap_result.exit_code,
                bootstrap_result.timed_out,
            )
            return BuilderState(
                name=self._name,
                exists=exists,
                running=False,
                driver=parsed_driver or driver,
                error=self._failure("builder.bootstrap_failed", bootstrap_result),
            )
        if not running:
            params: Params = {"exitCode": bootstrap_result.exit_code, "reason": "not_running"}
            fragment = self._fragment(bootstrap_result)
            if fragment:
                params["output"] = fragment
            return BuilderState(
                name=self._name,
                exists=True,
                running=False,
                driver=parsed_driver or driver,
                error=Localized(code="builder.bootstrap_failed", params=params),
            )
        return BuilderState(
            name=self._name,
            exists=True,
            running=True,
            driver=parsed_driver or driver,
            error=None,
        )

    def build_kit_oci(
        self,
        kit_dir: Path,
        tag: str,
        dest: Path,
        *,
        on_output: OutputCallback | None = None,
        timeout: float | None = KIT_BUILD_TIMEOUT_S,
        is_cancelled: Callable[[], bool] | None = None,
    ) -> Path:
        """Собирает каталог кита v3 в OCI-layout тар через собственный сборщик (CH-25).

        Команда: ``docker buildx build --builder <имя> <kit_dir> -f kit.yaml -t <tag>
        --output type=oci,dest=<dest>``. Перед сборкой сборщик поднимается через
        ``ensure``; ``is_cancelled`` завершает дерево процесса сборки. Успех — код 0
        и непустой файл ``dest``; при ошибке, таймауте или отмене файл вывода
        удаляется. Ошибки — кодами ``builder.*`` без локальных путей и секретов.
        """
        state = self.ensure(on_output=on_output)
        if state.error is not None or not state.running:
            code = state.error.code if state.error is not None else "builder.bootstrap_failed"
            params: Params = (
                dict(state.error.params)
                if state.error is not None
                else {"exitCode": None, "reason": "not_running"}
            )
            logger.warning("builder %s is not running for kit build", state.name)
            raise CodeError(
                ErrorBody(
                    code=code,
                    params=params,
                    technical=f"builder {state.name} is not running",
                )
            )
        if is_cancelled is not None and is_cancelled():
            raise _build_cancelled()
        try:
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.unlink(missing_ok=True)
        except OSError as error:
            logger.warning("kit OCI output path is not prepared: %s", type(error).__name__)
            raise CodeError(
                ErrorBody(
                    code="builder.build_failed",
                    params={"exitCode": None, "reason": "output"},
                    technical=f"cannot prepare kit OCI output: {type(error).__name__}",
                )
            ) from None

        argv = [
            *self._executable,
            "buildx",
            "build",
            "--builder",
            self._name,
            str(kit_dir),
            "-f",
            "kit.yaml",
            "-t",
            tag,
            "--output",
            f"type=oci,dest={dest}",
        ]
        succeeded = False
        try:
            try:
                handle = self._runner.start(argv, timeout=timeout, on_output=on_output)
            except OSError as error:
                logger.warning("docker buildx build failed to start: %s", type(error).__name__)
                raise CodeError(
                    ErrorBody(
                        code="builder.docker_missing",
                        params={"reason": type(error).__name__},
                        technical=f"docker buildx build failed to start: {type(error).__name__}",
                    )
                ) from None
            stop = threading.Event()
            watcher: threading.Thread | None = None
            if is_cancelled is not None:

                def watch() -> None:
                    while True:
                        if is_cancelled():
                            handle.cancel()
                            return
                        if stop.wait(BUILD_CANCEL_POLL_S):
                            return

                watcher = threading.Thread(target=watch, daemon=True)
                watcher.start()
            try:
                result = handle.wait()
            finally:
                stop.set()
                if watcher is not None:
                    watcher.join(timeout=1.0)
            if not _succeeded(result):
                raise self._build_error(result)
            try:
                size = dest.stat().st_size if dest.is_file() else 0
            except OSError:
                size = 0
            if size <= 0:
                params = {"exitCode": result.exit_code, "reason": "missing_output"}
                fragment = self._fragment(result)
                if fragment:
                    params["output"] = fragment
                logger.warning("docker buildx build produced no kit OCI output")
                raise CodeError(
                    ErrorBody(
                        code="builder.build_failed",
                        params=params,
                        technical="docker buildx build produced no kit OCI output",
                    )
                )
            succeeded = True
            return dest
        finally:
            if not succeeded:
                with contextlib.suppress(OSError):
                    dest.unlink(missing_ok=True)

    def remove(self) -> None:
        """Удаляет сборщик; отсутствие сборщика ошибкой не считается."""
        try:
            result = self._runner.run(
                [*self._executable, "buildx", "rm", self._name],
                timeout=TIMEOUT_NORMAL_S,
            )
        except OSError as error:
            logger.warning("docker buildx rm failed to start: %s", type(error).__name__)
            raise CodeError(
                ErrorBody(
                    code="builder.docker_missing",
                    params={"reason": type(error).__name__},
                    technical=f"docker buildx rm failed to start: {type(error).__name__}",
                )
            ) from None
        if _succeeded(result) or _is_missing_builder(_combined(result)):
            return
        if result.timed_out or _is_daemon_unreachable(_combined(result)):
            code = "builder.daemon_unreachable"
        else:
            code = "builder.remove_failed"
        params: Params = {"exitCode": result.exit_code}
        if result.timed_out:
            params["reason"] = "timeout"
        elif result.cancelled:
            params["reason"] = "cancelled"
        else:
            params["reason"] = _classify_failure(result)
        fragment = self._fragment(result)
        if fragment:
            params["output"] = fragment
        logger.warning("docker buildx rm failed: exit=%s", result.exit_code)
        raise CodeError(
            ErrorBody(
                code=code,
                params=params,
                technical=f"docker buildx rm failed: exit={result.exit_code}",
            )
        )

    # --- история сборок (T-3.5.4, FR-IMG-18) --------------------------------

    def history_ls(self) -> list[dict[str, Any]]:
        """Список записей сборщика: по JSON-объекту в каждой строке вывода."""
        result = self._history_run("ls", "--format", "json")
        entries: list[dict[str, Any]] = []
        for line in result.stdout.splitlines():
            text = line.strip()
            if not text:
                continue
            try:
                item = json.loads(text)
            except ValueError as error:
                raise CodeError(
                    ErrorBody(
                        code="builder.inspect_failed",
                        params={"reason": "parse"},
                        technical=f"docker buildx history ls: malformed JSON line: {error}",
                    )
                ) from error
            if not isinstance(item, dict):
                raise CodeError(
                    ErrorBody(
                        code="builder.inspect_failed",
                        params={"reason": "parse"},
                        technical="docker buildx history ls: JSON line is not an object",
                    )
                )
            entries.append(cast(dict[str, Any], item))
        return entries

    def history_inspect(self, ref: str) -> dict[str, Any]:
        """Подробная запись сборщика по ссылке `ref`."""
        result = self._history_run("inspect", "--format", "json", ref)
        try:
            payload = json.loads(result.stdout)
        except ValueError as error:
            raise CodeError(
                ErrorBody(
                    code="builder.inspect_failed",
                    params={"reason": "parse"},
                    technical=f"docker buildx history inspect: malformed JSON: {error}",
                )
            ) from error
        if not isinstance(payload, dict):
            raise CodeError(
                ErrorBody(
                    code="builder.inspect_failed",
                    params={"reason": "parse"},
                    technical="docker buildx history inspect: JSON is not an object",
                )
            )
        return cast(dict[str, Any], payload)

    def history_logs(self, ref: str) -> str:
        """Журнал записи: Docker печатает его в stderr — объединяем оба потока."""
        result = self._history_run("logs", ref)
        return "\n".join(part for part in (result.stdout, result.stderr) if part)

    def history_trace(self, ref: str) -> str:
        """Трассировка OpenTelemetry записи в JSON."""
        result = self._history_run("trace", ref)
        return result.stdout

    def history_export(self, ref: str, output: Path) -> None:
        """Экспорт записи в файл `output`."""
        self._history_run("export", "-o", str(output), ref)

    def history_rm(self, ref: str) -> None:
        """Удаление записи; несуществующая даёт причину `not_found` в ошибке."""
        self._history_run("rm", ref)

    def _history_run(self, command: str, *args: str) -> ProcessResult:
        argv = [*self._executable, "buildx", "history", command, "--builder", self._name, *args]
        try:
            result = self._runner.run(argv, timeout=TIMEOUT_NORMAL_S)
        except OSError as error:
            logger.warning(
                "docker buildx history %s failed to start: %s",
                command,
                type(error).__name__,
            )
            raise CodeError(
                ErrorBody(
                    code="builder.docker_missing",
                    params={"reason": type(error).__name__},
                    technical=(
                        f"docker buildx history {command} failed to start: {type(error).__name__}"
                    ),
                )
            ) from None
        if _succeeded(result):
            return result
        text = _combined(result)
        if result.timed_out or _is_daemon_unreachable(text):
            params: Params = {"reason": "timeout"} if result.timed_out else {}
            logger.warning("docker buildx history %s failed: builder is unavailable", command)
            raise CodeError(
                ErrorBody(
                    code="builder.daemon_unreachable",
                    params=params,
                    technical=f"docker buildx history {command} failed: builder is unavailable",
                )
            )
        params = {"exitCode": result.exit_code}
        if _is_history_not_found(text):
            params["reason"] = "not_found"
        logger.warning("docker buildx history %s failed: exit=%s", command, result.exit_code)
        raise CodeError(
            ErrorBody(
                code="builder.inspect_failed",
                params=params,
                technical=f"docker buildx history {command} failed: exit={result.exit_code}",
            )
        )

    # --- разбор и ошибки ---------------------------------------------------

    def _unavailable(self, code: str, params: Params | None = None) -> BuilderState:
        return BuilderState(
            name=self._name,
            exists=False,
            running=False,
            driver=None,
            error=Localized(code=code, params=params or {}),
        )

    def _state_from_inspect(self, result: ProcessResult) -> BuilderState:
        if result.timed_out or result.cancelled or result.exit_code is None:
            return self._unavailable("builder.daemon_unreachable")
        if result.exit_code == 0:
            driver, running = parse_builder_inspect(_combined(result))
            return BuilderState(
                name=self._name,
                exists=True,
                running=running,
                driver=driver,
                error=None,
            )
        text = _combined(result)
        if _is_daemon_unreachable(text):
            return self._unavailable("builder.daemon_unreachable")
        if _is_missing_builder(text):
            return BuilderState(
                name=self._name,
                exists=False,
                running=False,
                driver=None,
                error=None,
            )
        logger.warning("docker buildx inspect failed unexpectedly: exit=%s", result.exit_code)
        return self._unavailable("builder.inspect_failed", {"exitCode": result.exit_code})

    def _build_error(self, result: ProcessResult) -> CodeError:
        """Ошибка сборки кита: таймаут/отмена — build_failed, канал — daemon_unreachable."""
        text = _combined(result)
        params: Params = {"exitCode": result.exit_code}
        if result.timed_out:
            code = "builder.build_failed"
            params["reason"] = "timeout"
        elif result.cancelled:
            code = "builder.build_failed"
            params["reason"] = "cancelled"
        elif _is_daemon_unreachable(text):
            code = "builder.daemon_unreachable"
        else:
            code = "builder.build_failed"
            params["reason"] = _classify_failure(result)
        fragment = self._fragment(result)
        if fragment:
            params["output"] = fragment
        logger.warning(
            "docker buildx build failed: exit=%s timedOut=%s cancelled=%s",
            result.exit_code,
            result.timed_out,
            result.cancelled,
        )
        return CodeError(
            ErrorBody(
                code=code,
                params=params,
                technical=f"docker buildx build failed: exit={result.exit_code}",
            )
        )

    def _failure(self, code: str, result: ProcessResult) -> Localized:
        params: Params = {"exitCode": result.exit_code}
        if result.timed_out:
            reason = "timeout"
        elif result.cancelled:
            reason = "cancelled"
        else:
            reason = _classify_failure(result)
        params["reason"] = reason
        fragment = self._fragment(result)
        if fragment:
            params["output"] = fragment
        return Localized(code=code, params=params)

    def _fragment(self, result: ProcessResult) -> str:
        pieces = [piece.strip() for piece in (result.stderr, result.stdout) if piece.strip()]
        if not pieces:
            return ""
        text = self._runner.hide_text(" ".join(piece for piece in pieces))
        text = _PERSONAL_PATH_RE.sub("<path>", text)
        text = " ".join(text.split())
        if len(text) > MAX_OUTPUT_FRAGMENT:
            text = "…" + text[-(MAX_OUTPUT_FRAGMENT - 1) :]
        return text


def _build_cancelled() -> CodeError:
    return CodeError(
        ErrorBody(
            code="builder.build_failed",
            params={"exitCode": None, "reason": "cancelled"},
            technical="docker buildx build is cancelled before start",
        )
    )


__all__ = [
    "BOOTSTRAP_TIMEOUT_S",
    "BUILDER_DRIVER",
    "BUILDER_NAME",
    "BUILD_CANCEL_POLL_S",
    "KIT_BUILD_TIMEOUT_S",
    "MAX_OUTPUT_FRAGMENT",
    "BuilderManager",
    "BuilderState",
    "parse_builder_inspect",
]
