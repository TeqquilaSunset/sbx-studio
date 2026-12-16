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

Защита от чужих процессов: перед отправкой пропуска запуска убеждаемся, что
порт из ``run/instance.json`` слушает именно процесс из записи
(:func:`find_listener_pid` через ``psutil.net_connections``) и что ответ
похож на ядро (:func:`looks_like_core`). Строка готовности читается из
``run/core.log`` только после запуска (по смещению файла) и принимается,
если порт строки слушает процесс из дерева запущенного ребёнка: pid из
строки сверять нельзя — под ``uv`` pid ``Popen`` («трамплин») не совпадает
с интерпретатором. Параллельные запуски serialized блокировкой
``run/launch.lock``; после строки готовности ждём появления
``run/instance.json`` этого порта (ядро печатает готовность раньше записи).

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
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import psutil  # type: ignore[import-untyped]

from sbx_studio.app import paths
from sbx_studio.platform.opener import open_url
from sbx_studio.store.atomic import atomic_write_bytes
from sbx_studio.store.settings import SettingsStore

_logger = logging.getLogger(__name__)

HOST_LOOPBACK = "127.0.0.1"
TICKET_TIMEOUT_SEC = 5.0
RESPOND_TIMEOUT_SEC = 2.0
STOP_TIMEOUT_SEC = 5.0
READY_TIMEOUT_SEC = 15.0
READY_POLL_INTERVAL_SEC = 0.1
READY_LOG_TAIL_BYTES = 64 * 1024
# Строка готовности найдена, но порт слушает не дерево ребёнка.
READY_MISMATCH_TIMEOUT_SEC = 5.0
# Строка готовности печатается раньше run/instance.json — ждём файл.
INSTANCE_FILE_TIMEOUT_SEC = 10.0
INSTANCE_POLL_INTERVAL_SEC = 0.1
# Опрос "процесс отвечает" при ожидании остановки.
STOP_POLL_INTERVAL_SEC = 0.1
# Ожидание смерти дерева неудавшегося запуска после kill.
KILL_TIMEOUT_SEC = 5.0
# Блокировка параллельных запусков: считаем устаревшей по pid или возрасту.
LAUNCH_LOCK_STALE_SEC = 60.0
WILDCARD_ADDRESSES = ("0.0.0.0", "::")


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
    """Каталог данных приложения — тот же, что у ядра (`app.paths`, 5.1)."""
    return paths.default_data_dir()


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


def find_listener_pid(port: int, host: str = HOST_LOOPBACK) -> int | None:
    """PID процесса, слушающего host:port; нет доступа или слушателя — None.

    Точный адрес (``127.0.0.1``) имеет приоритет над «дикими»
    (``0.0.0.0``/``::``): на машине может быть несколько слушателей.
    """
    try:
        connections = psutil.net_connections(kind="tcp")
    except psutil.Error:
        _logger.warning("psutil.net_connections is not available")
        return None
    exact_pid: int | None = None
    wildcard_pid: int | None = None
    for connection in connections:
        if connection.status != psutil.CONN_LISTEN:
            continue
        laddr = connection.laddr
        if laddr is None or laddr.port != port:
            continue
        pid = connection.pid
        if pid is None:
            continue
        if laddr.ip == host or laddr.ip == "::1":
            exact_pid = pid
        elif laddr.ip in WILDCARD_ADDRESSES:
            wildcard_pid = pid
    return exact_pid if exact_pid is not None else wildcard_pid


def _pid_in_tree(pid: int, ancestor_pid: int) -> bool:
    """pid совпадает с ancestor_pid или находится среди его родителей."""
    if pid == ancestor_pid:
        return True
    try:
        parents = psutil.Process(pid).parents()
    except psutil.Error:
        return False
    if parents is None:
        return False
    return any(parent.pid == ancestor_pid for parent in parents)


def is_port_responding(port: int, host: str = HOST_LOOPBACK) -> bool:
    """Отвечает ли HTTP на петлевом интерфейсе: любой ответ — да."""
    try:
        _http(f"http://{host}:{port}/", timeout=RESPOND_TIMEOUT_SEC)
    except (urllib.error.URLError, OSError):
        return False
    return True


def looks_like_core(port: int, host: str = HOST_LOOPBACK) -> bool:
    """Ответ похож на ядро: ``GET /api/v1/system/status`` отдаёт JSON.

    Ядро без cookie отвечает конвертом ошибки с ``error.code``; маршрут
    статуса — телом состояния. Чужой сервер с HTML или без JSON — не ядро.
    """
    try:
        status, body = _http(
            f"http://{host}:{port}/api/v1/system/status", timeout=RESPOND_TIMEOUT_SEC
        )
    except (urllib.error.URLError, OSError):
        return False
    if status == 0:
        return False
    try:
        payload = json.loads(body)
    except ValueError:
        return False
    # Ядро отвечает JSON-объектом: конверт ошибки с error.code (без cookie)
    # либо тело состояния маршрута. HTML и не-JSON — чужой сервер.
    return isinstance(payload, dict)


def _serving_is_ours(instance: InstanceInfo, host: str) -> bool:
    """Порт из записи слушает именно процесс из ``run/instance.json``."""
    return find_listener_pid(instance.port, host) == instance.pid


def _instance_is_ours(instance: InstanceInfo, host: str) -> bool:
    """Экземпляр — наше живое ядро: pid жив, порт его, ответ похож на ядро."""
    return (
        is_process_alive(instance.pid)
        and is_port_responding(instance.port, host)
        and _serving_is_ours(instance, host)
        and looks_like_core(instance.port, host)
    )


def _read_bootstrap(data_dir: Path) -> str | None:
    """Пропуск запуска из ``run/bootstrap.token`` (браузерный режим, 10.3.3)."""
    try:
        token = (data_dir / "run" / "bootstrap.token").read_text(encoding="utf-8").strip()
    except OSError:
        return None
    return token or None


def request_ticket(port: int, bootstrap: str, host: str = HOST_LOOPBACK) -> str:
    """Получает одноразовый билет: ``POST /api/v1/auth/tickets`` с пропуском."""
    try:
        status, body = _http(
            f"http://{host}:{port}/api/v1/auth/tickets",
            method="POST",
            data=b"{}",
            headers={"Content-Type": "application/json", "X-Sbx-Studio-Bootstrap": bootstrap},
            timeout=TICKET_TIMEOUT_SEC,
        )
    except (urllib.error.URLError, OSError) as error:
        raise LauncherError(f"core is not reachable: {error}") from error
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


def _read_ready_from_log(log_path: Path, offset: int) -> tuple[int, dict[str, object]] | None:
    """Последняя строка готовности, записанная в журнал после смещения запуска.

    Чтение от смещения защищает от строк прошлого экземпляра: журнал пишется
    в дополнение (``ab``), и при запуске на том же каталоге данных в хвосте
    остаётся готовность с чужим портом.
    """
    try:
        with log_path.open("rb") as stream:
            stream.seek(offset)
            fresh = stream.read(READY_LOG_TAIL_BYTES)
    except OSError:
        return None
    for line in fresh.decode("utf-8", errors="replace").splitlines():
        payload = _parse_ready_line(line)
        if payload is not None:
            port = payload.get("port")
            if isinstance(port, int):
                return port, payload
    return None


def _log_tail_from(log_path: Path, offset: int, limit: int = 2000) -> str:
    """Хвост журнала текущего запуска — для сообщения об ошибке."""
    try:
        with log_path.open("rb") as stream:
            stream.seek(offset)
            data = stream.read()
    except OSError:
        return ""
    return data.decode("utf-8", errors="replace")[-limit:]


def _default_core_command() -> list[str]:
    """Команда запуска ядра: интерпретатор текущего окружения и cli.

    В замороженной сборке `sys.executable` — сам `sbx-studio-core.exe`;
    `-m sbx_studio.cli` туда не подходит (аргументы парсит точка входа),
    а `serve` дописывает `_spawn_core_detached`.
    """
    if getattr(sys, "frozen", False):
        return [sys.executable]
    return [sys.executable, "-m", "sbx_studio.cli"]


def _spawn_core_detached(
    command: list[str],
    data_dir: Path,
    bootstrap: str,
    host: str,
    port: int,
    demo: bool,
) -> tuple[subprocess.Popen[bytes], Path, int]:
    """Запускает ядро отсоединённым процессом; вывод — в ``run/core.log`` (дополнение).

    Возвращает процесс, путь журнала и смещение файла на момент запуска:
    готовность ищется только после него.
    """
    run_dir = data_dir / "run"
    run_dir.mkdir(parents=True, exist_ok=True)
    log_path = run_dir / "core.log"
    offset = log_path.stat().st_size if log_path.exists() else 0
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
    # Журнал содержит билеты и stderr ядра — режим 0600, а не 0644 по умолчанию
    # (10.3.3); на Windows файл наследует защищённый DACL каталога run/.
    # Файловый объект с позицией в конце: ребёнок пишет в текущую позицию
    # дескриптора (на Windows O_APPEND у унаследованного fd не действует).
    log_stream = os.fdopen(
        os.open(log_path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, paths.RUN_FILE_MODE),
        "ab",
    )
    try:
        log_stream.seek(0, os.SEEK_END)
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
    return process, log_path, offset


def _kill_spawned(process: subprocess.Popen[bytes]) -> None:
    """Завершает дерево порождённого ядра: запуск не удался — сирот не оставляем."""
    with contextlib.suppress(psutil.Error, OSError):
        root = psutil.Process(process.pid)
        for child in root.children(recursive=True):
            child.kill()
        root.kill()
    with contextlib.suppress(OSError, subprocess.TimeoutExpired):
        process.wait(timeout=KILL_TIMEOUT_SEC)


def _wait_for_ready(
    process: subprocess.Popen[bytes],
    log_path: Path,
    offset: int,
    host: str,
    timeout: float,
) -> dict[str, object]:
    """Дожидается строки готовности текущего запуска и проверяет её принадлежность.

    Строка принимается, если порт из неё слушает процесс из дерева ребёнка:
    под ``uv`` pid ``Popen`` — «трамплин», поэтому сверка по pid из строки
    невозможна.
    """
    deadline = time.monotonic() + timeout
    ready_seen_at: float | None = None
    mismatch_port: int | None = None
    while time.monotonic() < deadline:
        found = _read_ready_from_log(log_path, offset)
        if found is not None:
            port, payload = found
            listener = find_listener_pid(port, host)
            if listener is not None and _pid_in_tree(listener, process.pid):
                return payload
            if ready_seen_at is None:
                ready_seen_at = time.monotonic()
                mismatch_port = port
            elif time.monotonic() - ready_seen_at > READY_MISMATCH_TIMEOUT_SEC:
                raise LauncherError(
                    f"ready line port {mismatch_port} is not served by the spawned process tree"
                )
        if process.poll() is not None:
            tail = _log_tail_from(log_path, offset)
            raise LauncherError(f"core exited with code {process.returncode}; log tail:\n{tail}")
        time.sleep(READY_POLL_INTERVAL_SEC)
    raise LauncherError(f"core did not report ready within {timeout:.0f}s")


def _wait_for_instance_file(
    data_dir: Path, port: int, process: subprocess.Popen[bytes], timeout: float
) -> InstanceInfo:
    """Дожидается ``run/instance.json`` с портом этого запуска.

    Ядро печатает строку готовности раньше записи файла: без ожидания
    мгновенный повторный вызов не увидел бы файл и запустил второе ядро.
    """
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        instance = read_instance(data_dir)
        if instance is not None and instance.port == port:
            return instance
        if process.poll() is not None:
            raise LauncherError(
                f"core exited with code {process.returncode} before writing instance file"
            )
        time.sleep(INSTANCE_POLL_INTERVAL_SEC)
    raise LauncherError(f"run/instance.json did not appear within {timeout:.0f}s")


def _lock_is_stale(path: Path) -> bool:
    """Блокировка устарела: владелец мёртв, запись старше лимита или испорчена."""
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        payload = {}
    if not isinstance(payload, dict):
        return True
    pid = payload.get("pid")
    created_at = payload.get("createdAt")
    if isinstance(pid, int) and not is_process_alive(pid):
        return True
    if isinstance(created_at, (int, float)) and time.time() - created_at > LAUNCH_LOCK_STALE_SEC:
        return True
    if not isinstance(pid, int):
        # Испорченная запись — считаем по возрасту файла.
        try:
            return time.time() - path.stat().st_mtime > LAUNCH_LOCK_STALE_SEC
        except OSError:
            return True
    return False


def _acquire_launch_lock(data_dir: Path) -> bool:
    """Занимает ``run/launch.lock`` (исключающее создание); False — занято."""
    run_dir = data_dir / "run"
    run_dir.mkdir(parents=True, exist_ok=True)
    path = run_dir / "launch.lock"
    for _ in range(2):
        try:
            handle = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            if not _lock_is_stale(path):
                return False
            _logger.warning("removing stale launch lock: %s", path)
            with contextlib.suppress(OSError):
                path.unlink()
            continue
        with os.fdopen(handle, "wb") as stream:
            stream.write(json.dumps({"pid": os.getpid(), "createdAt": time.time()}).encode())
        return True
    return False


def _release_launch_lock(data_dir: Path) -> None:
    """Снимает блокировку, если она ещё наша (чужую свежую не трогаем)."""
    path = data_dir / "run" / "launch.lock"
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return
    if isinstance(payload, dict) and payload.get("pid") == os.getpid():
        with contextlib.suppress(OSError):
            path.unlink()


def _connect(
    data_dir: Path, instance: InstanceInfo, host: str, opener: Callable[[str], object]
) -> LaunchResult:
    """Получает билет у работающего ядра и открывает адрес в браузере."""
    bootstrap = _read_bootstrap(data_dir)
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
        demo=demo_flag(data_dir),
    )


def _wait_for_ours(data_dir: Path, host: str, timeout: float) -> InstanceInfo | None:
    """Дожидается появления нашего экземпляра (для ожидания параллельного запуска)."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        instance = read_instance(data_dir)
        if instance is not None and _instance_is_ours(instance, host):
            return instance
        time.sleep(READY_POLL_INTERVAL_SEC)
    return None


def open_or_start(
    *,
    host: str = HOST_LOOPBACK,
    port: int = 0,
    data_dir: Path | None = None,
    demo: bool = False,
    opener: Callable[[str], object] = open_url,
    core_command: list[str] | None = None,
    ready_timeout_s: float = READY_TIMEOUT_SEC,
) -> LaunchResult:
    """Открывает интерфейс в браузере: подключается к работающему ядру или запускает его.

    Повторный вызов подключается к существующему экземпляру и не создаёт
    второй сервер (FR-APP-04). Параллельные вызовы serialized блокировкой
    ``run/launch.lock``.
    """
    resolved_dir = data_dir if data_dir is not None else default_data_dir()
    instance = read_instance(resolved_dir)
    if instance is not None and _instance_is_ours(instance, host):
        return _connect(resolved_dir, instance, host, opener)

    if not _acquire_launch_lock(resolved_dir):
        # Параллельный запуск: дождёмся чужого ядра и подключимся к нему.
        instance = _wait_for_ours(resolved_dir, host, ready_timeout_s)
        if instance is None:
            raise LauncherError("another launch is in progress")
        return _connect(resolved_dir, instance, host, opener)

    try:
        bootstrap = secrets.token_urlsafe(32)
        # Пропуск запуска браузерного режима живёт в файле рядом с экземпляром;
        # запись атомарная, как у ядра (NFR-REL-02).
        atomic_write_bytes(
            resolved_dir / "run" / "bootstrap.token", (bootstrap + "\n").encode("ascii")
        )

        process, log_path, offset = _spawn_core_detached(
            core_command if core_command is not None else _default_core_command(),
            resolved_dir,
            bootstrap,
            host,
            port,
            demo,
        )
        try:
            ready = _wait_for_ready(process, log_path, offset, host, ready_timeout_s)
            ready_port = ready.get("port")
            ready_ticket = ready.get("ticket")
            if (
                not isinstance(ready_port, int)
                or not isinstance(ready_ticket, str)
                or not ready_ticket
            ):
                raise LauncherError("ready line malformed")
            instance = _wait_for_instance_file(
                resolved_dir, ready_port, process, INSTANCE_FILE_TIMEOUT_SEC
            )
        except BaseException:
            # Запуск не удался (нет готовности, чужой порт, нет instance.json) —
            # порождённое ядро не остаётся сиротом (NFR-REL-07).
            _kill_spawned(process)
            raise
    finally:
        _release_launch_lock(resolved_dir)

    # Идентификатор процесса берём из run/instance.json: у запускающей
    # команды (трамплин venv) pid Popen не совпадает с интерпретатором.
    url = f"http://{host}:{ready_port}/#t={ready_ticket}"
    opener(url)
    return LaunchResult(
        url=url,
        started=True,
        port=ready_port,
        pid=instance.pid,
        demo=bool(ready.get("demo", demo)),
    )


def demo_flag(data_dir: Path) -> bool:
    """Флаг демо-режима из ``settings.json``; файла нет — False."""
    settings = SettingsStore(data_dir / "settings.json").data
    return settings.demo


def status(*, data_dir: Path | None = None, host: str = HOST_LOOPBACK) -> StatusResult:
    """Состояние экземпляра: запущено или остановлено, порт, версия, демо.

    Экземпляр считается запущенным, только если запись ``run/instance.json``
    указывает на живой процесс, который сам слушает порт записи и отвечает
    как ядро: чужой сервер на том же порте ядром не считается.
    """
    resolved_dir = data_dir if data_dir is not None else default_data_dir()
    instance = read_instance(resolved_dir)
    if instance is None or not _instance_is_ours(instance, host):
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
    """Останавливает ядро: запрос выхода и ожидание до 5 секунд (10.3.4).

    Пропуск запуска отправляется только нашему ядру: чужому серверу на
    порте из записи заголовок не уходит.
    """
    resolved_dir = data_dir if data_dir is not None else default_data_dir()
    instance = read_instance(resolved_dir)
    if instance is None or not _instance_is_ours(instance, host):
        return StopResult(running_before=False, exit_requested=False, stopped=False)

    bootstrap = _read_bootstrap(resolved_dir)
    exit_requested = False
    if bootstrap is not None:
        exit_requested = request_exit(instance.port, bootstrap, host)

    deadline = time.monotonic() + stop_timeout_s
    while time.monotonic() < deadline:
        if not is_process_alive(instance.pid):
            return StopResult(running_before=True, exit_requested=exit_requested, stopped=True)
        time.sleep(STOP_POLL_INTERVAL_SEC)
    return StopResult(running_before=True, exit_requested=exit_requested, stopped=False)
