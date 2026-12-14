"""Пусковая команда браузерного режима: открыть интерфейс, при нужде запустив ядро.

Разделы 10.3.4 и 4.3 (браузерный режим); требования FR-APP-04, NFR-PKG-02.
Публичные функции:

- :func:`open_or_start` — открыть адрес интерфейса в браузере: подключиться
  к работающему экземпляру (новый билет через пропуск запуска) или запустить
  ядро отсоединённым процессом и дождаться строки готовности;
- :func:`status` — состояние экземпляра (запущено или остановлено, порт,
  версия, демо);
- :func:`stop` — запросить остановку через ``POST /api/v1/system/exit`` и
  подождать до 5 секунд.

Печать в стандартный поток здесь запрещена (правило T20): функции
возвращают результаты данных, текст для пользователя собирает ``cli.py``.
HTTP — только через ``urllib.request`` с пустым словарём прокси, чтобы не
зависеть от настроек прокси окружения; все таймауты ограничены.
"""

from __future__ import annotations

import contextlib
import json
import logging
import os
import secrets
import subprocess
import sys
import time
import urllib.error
import urllib.request
import webbrowser
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import psutil  # type: ignore[import-untyped]

from sbx_studio.store.settings import SettingsStore

_logger = logging.getLogger(__name__)

HOST_LOOPBACK = "127.0.0.1"
TICKET_TIMEOUT_SEC = 5.0
RESPOND_TIMEOUT_SEC = 2.0
STOP_TIMEOUT_SEC = 5.0
READY_TIMEOUT_SEC = 15.0
READY_POLL_INTERVAL_SEC = 0.1
READY_LOG_TAIL_BYTES = 64 * 1024
# Опрос "процесс отвечает" при ожидании остановки.
STOP_POLL_INTERVAL_SEC = 0.1


class LauncherError(RuntimeError):
    """Не удалось запустить ядро или получить билет."""


@dataclass(frozen=True)
class InstanceInfo:
    """Содержимое ``run/instance.json`` (контракт ядра, 10.3.2)."""

    pid: int
    port: int
    started_at: str
    version: str


@dataclass(frozen=True)
class LaunchResult:
    """Результат :func:`open_or_start`: адрес открыт, экземпляр — новый или прежний."""

    url: str
    #: True — ядро запущено этим вызовом, False — подключились к работающему.
    started: bool
    port: int
    pid: int | None
    demo: bool


@dataclass(frozen=True)
class StatusResult:
    """Результат :func:`status`: состояние экземпляра для печати."""

    running: bool
    pid: int | None
    port: int | None
    version: str | None
    demo: bool


@dataclass(frozen=True)
class StopResult:
    """Результат :func:`stop`: был ли экземпляр и чем закончилась остановка."""

    running_before: bool
    exit_requested: bool
    #: True — процесс завершился (сам, после запроса выхода).
    stopped: bool


def default_data_dir() -> Path:
    """Каталог данных приложения: ``%LOCALAPPDATA%\\sbx-studio`` (5.1)."""
    if sys.platform == "win32":
        base = os.environ.get("LOCALAPPDATA")
        if not base:
            raise LauncherError("LOCALAPPDATA is not set")
        return Path(base) / "sbx-studio"
    # Другие платформы на этапе 1 не поддерживаются, но тестам нужен путь.
    return Path.home() / ".local" / "share" / "sbx-studio"


def _http(
    url: str,
    *,
    method: str = "GET",
    data: bytes | None = None,
    headers: dict[str, str] | None = None,
    timeout: float,
) -> tuple[int, bytes]:
    """Один запрос без системного прокси; возвращает (код, тело)."""
    request = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=timeout) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()


def read_instance(data_dir: Path) -> InstanceInfo | None:
    """Читает ``run/instance.json``; отсутствующий или испорченный файл — None."""
    path = data_dir / "run" / "instance.json"
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(payload, dict):
        return None
    pid = payload.get("pid")
    port = payload.get("port")
    if not isinstance(pid, int) or not isinstance(port, int):
        return None
    version = payload.get("version")
    started_at = payload.get("startedAt")
    return InstanceInfo(
        pid=pid,
        port=port,
        started_at=started_at if isinstance(started_at, str) else "",
        version=version if isinstance(version, str) else "",
    )


def is_process_alive(pid: int) -> bool:
    """Жив ли процесс (psutil; чужие идентификаторы дают False)."""
    try:
        process = psutil.Process(pid)
    except psutil.NoSuchProcess:
        return False
    running: bool = bool(process.is_running())
    return running


def is_port_responding(port: int, host: str = HOST_LOOPBACK) -> bool:
    """Отвечает ли HTTP на петлевом интерфейсе: любой ответ — да."""
    try:
        _http(f"http://{host}:{port}/", timeout=RESPOND_TIMEOUT_SEC)
    except (urllib.error.URLError, OSError):
        return False
    return True


def _read_bootstrap(data_dir: Path) -> str | None:
    """Пропуск запуска из ``run/bootstrap.token`` (браузерный режим, 10.3.3)."""
    try:
        token = (data_dir / "run" / "bootstrap.token").read_text(encoding="utf-8").strip()
    except OSError:
        return None
    return token or None


def request_ticket(port: int, bootstrap: str, host: str = HOST_LOOPBACK) -> str:
    """Получает одноразовый билет: ``POST /api/v1/auth/tickets`` с пропуском."""
    status, body = _http(
        f"http://{host}:{port}/api/v1/auth/tickets",
        method="POST",
        data=b"{}",
        headers={"Content-Type": "application/json", "X-Sbx-Studio-Bootstrap": bootstrap},
        timeout=TICKET_TIMEOUT_SEC,
    )
    if status != 200:
        raise LauncherError(f"ticket request failed: status {status}")
    try:
        ticket = json.loads(body)["ticket"]
    except (ValueError, KeyError) as error:
        raise LauncherError("ticket response malformed") from error
    if not isinstance(ticket, str) or not ticket:
        raise LauncherError("ticket response malformed")
    return ticket


def request_exit(port: int, bootstrap: str, host: str = HOST_LOOPBACK) -> bool:
    """Просит ядро остановиться: ``POST /api/v1/system/exit`` с пропуском."""
    try:
        status, _ = _http(
            f"http://{host}:{port}/api/v1/system/exit",
            method="POST",
            data=b"{}",
            headers={"Content-Type": "application/json", "X-Sbx-Studio-Bootstrap": bootstrap},
            timeout=TICKET_TIMEOUT_SEC,
        )
    except (urllib.error.URLError, OSError):
        return False
    return status == 202


def _parse_ready_line(line: str) -> dict[str, object] | None:
    """Строка готовности: JSON с ``event`` == ``ready``."""
    text = line.strip()
    if not text.startswith("{"):
        return None
    try:
        payload = json.loads(text)
    except ValueError:
        return None
    if isinstance(payload, dict) and payload.get("event") == "ready":
        return payload
    return None


def _read_ready_from_log(log_path: Path) -> tuple[int, dict[str, object]] | None:
    """Ищет последнюю строку готовности в журнале дочернего процесса."""
    try:
        tail = log_path.read_bytes()[-READY_LOG_TAIL_BYTES:]
    except OSError:
        return None
    for line in tail.decode("utf-8", errors="replace").splitlines():
        payload = _parse_ready_line(line)
        if payload is not None:
            port = payload.get("port")
            if isinstance(port, int):
                return port, payload
    return None


def _default_core_command() -> list[str]:
    """Команда запуска ядра: интерпретатор текущего окружения и cli."""
    return [sys.executable, "-m", "sbx_studio.cli"]


def _spawn_core_detached(
    command: list[str],
    data_dir: Path,
    bootstrap: str,
    host: str,
    port: int,
    demo: bool,
) -> tuple[subprocess.Popen[bytes], Path]:
    """Запускает ядро отсоединённым процессом; вывод — в ``run/core.log``."""
    run_dir = data_dir / "run"
    run_dir.mkdir(parents=True, exist_ok=True)
    log_path = run_dir / "core.log"
    args = [
        *command,
        "serve",
        "--host",
        host,
        "--port",
        str(port),
        f"--data-dir={data_dir}",
    ]
    if demo:
        args.append("--demo")
    # Отсоединённый процесс: переживает пусковую команду; на Windows — без
    # консольного окна (10.3.4).
    creationflags = 0
    if sys.platform == "win32":
        creationflags = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
    log_stream = log_path.open("ab")
    try:
        process = subprocess.Popen(
            args,
            stdin=subprocess.DEVNULL,
            stdout=log_stream,
            stderr=log_stream,
            env={**os.environ, "SBX_STUDIO_BOOTSTRAP": bootstrap},
            creationflags=creationflags,
            start_new_session=sys.platform != "win32",
            close_fds=True,
        )
    finally:
        log_stream.close()
    return process, log_path


def _wait_for_ready(
    process: subprocess.Popen[bytes], log_path: Path, timeout: float
) -> dict[str, object]:
    """Дожидается строки готовности в журнале; падение процесса — ошибка."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        found = _read_ready_from_log(log_path)
        if found is not None:
            return found[1]
        if process.poll() is not None:
            tail = ""
            with contextlib.suppress(OSError):
                tail = log_path.read_text(encoding="utf-8", errors="replace")[-2000:]
            raise LauncherError(f"core exited with code {process.returncode}; log tail:\n{tail}")
        time.sleep(READY_POLL_INTERVAL_SEC)
    raise LauncherError(f"core did not report ready within {timeout:.0f}s")


def open_or_start(
    *,
    host: str = HOST_LOOPBACK,
    port: int = 0,
    data_dir: Path | None = None,
    demo: bool = False,
    opener: Callable[[str], object] = webbrowser.open,
    core_command: list[str] | None = None,
    ready_timeout_s: float = READY_TIMEOUT_SEC,
) -> LaunchResult:
    """Открывает интерфейс в браузере: подключается к работающему ядру или запускает его.

    Повторный вызов подключается к существующему экземпляру и не создаёт
    второй сервер (FR-APP-04).
    """
    resolved_dir = data_dir if data_dir is not None else default_data_dir()
    instance = read_instance(resolved_dir)
    instance_serving = (
        instance is not None
        and is_process_alive(instance.pid)
        and is_port_responding(instance.port, host)
    )
    if instance is not None and instance_serving:
        bootstrap = _read_bootstrap(resolved_dir)
        if bootstrap is None:
            raise LauncherError("running instance found, but bootstrap token is missing")
        ticket = request_ticket(instance.port, bootstrap, host)
        url = f"http://{host}:{instance.port}/#t={ticket}"
        opener(url)
        return LaunchResult(
            url=url,
            started=False,
            port=instance.port,
            pid=instance.pid,
            demo=demo_flag(resolved_dir),
        )

    bootstrap = secrets.token_urlsafe(32)
    # Пропуск запуска браузерного режима живёт в файле рядом с экземпляром.
    run_dir = resolved_dir / "run"
    run_dir.mkdir(parents=True, exist_ok=True)
    (run_dir / "bootstrap.token").write_text(bootstrap + "\n", encoding="utf-8")

    process, log_path = _spawn_core_detached(
        core_command if core_command is not None else _default_core_command(),
        resolved_dir,
        bootstrap,
        host,
        port,
        demo,
    )
    ready = _wait_for_ready(process, log_path, ready_timeout_s)
    ready_port = ready.get("port")
    ready_ticket = ready.get("ticket")
    if not isinstance(ready_port, int) or not isinstance(ready_ticket, str) or not ready_ticket:
        raise LauncherError("ready line malformed")
    # Идентификатор процесса берём из строки готовности: у запускающей
    # команды (трамплин venv) может быть свой, не совпадающий с ядром.
    ready_pid = ready.get("pid")
    url = f"http://{host}:{ready_port}/#t={ready_ticket}"
    opener(url)
    return LaunchResult(
        url=url,
        started=True,
        port=ready_port,
        pid=ready_pid if isinstance(ready_pid, int) else process.pid,
        demo=bool(ready.get("demo", demo)),
    )


def demo_flag(data_dir: Path) -> bool:
    """Флаг демо-режима из ``settings.json``; файла нет — False."""
    settings = SettingsStore(data_dir / "settings.json").data
    return settings.demo


def status(*, data_dir: Path | None = None, host: str = HOST_LOOPBACK) -> StatusResult:
    """Состояние экземпляра: запущено или остановлено, порт, версия, демо."""
    resolved_dir = data_dir if data_dir is not None else default_data_dir()
    instance = read_instance(resolved_dir)
    running = (
        instance is not None
        and is_process_alive(instance.pid)
        and is_port_responding(instance.port, host)
    )
    if instance is None or not running:
        return StatusResult(
            running=False, pid=None, port=None, version=None, demo=demo_flag(resolved_dir)
        )
    return StatusResult(
        running=True,
        pid=instance.pid,
        port=instance.port,
        version=instance.version,
        demo=demo_flag(resolved_dir),
    )


def stop(
    *,
    data_dir: Path | None = None,
    host: str = HOST_LOOPBACK,
    stop_timeout_s: float = STOP_TIMEOUT_SEC,
) -> StopResult:
    """Останавливает ядро: запрос выхода и ожидание до 5 секунд (10.3.4)."""
    resolved_dir = data_dir if data_dir is not None else default_data_dir()
    instance = read_instance(resolved_dir)
    if instance is None or not is_process_alive(instance.pid):
        return StopResult(running_before=False, exit_requested=False, stopped=False)

    bootstrap = _read_bootstrap(resolved_dir)
    if bootstrap is not None and is_port_responding(instance.port, host):
        exit_requested = request_exit(instance.port, bootstrap, host)
    else:
        # Процесс жив, но порт молчит или пропуска нет: пометим "запрос не ушёл".
        exit_requested = False

    deadline = time.monotonic() + stop_timeout_s
    while time.monotonic() < deadline:
        if not is_process_alive(instance.pid):
            return StopResult(running_before=True, exit_requested=exit_requested, stopped=True)
        time.sleep(STOP_POLL_INTERVAL_SEC)
    return StopResult(running_before=True, exit_requested=exit_requested, stopped=False)
