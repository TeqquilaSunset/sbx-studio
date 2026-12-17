"""Служба ядра: цикл событий, сокет на `127.0.0.1`, одиночный экземпляр, остановка.

Раздел 10.3: ядро само создаёт цикл событий (на Windows — Proactor, на фабрику
циклов uvicorn не опирается) и запускает `uvicorn.Server.serve()`. Остановка — по
`POST /api/v1/system/exit`, по сигналам завершения и по исчезновению родителя.
"""

from __future__ import annotations

import asyncio
import inspect
import logging
import os
import socket
import sys
import threading
from collections.abc import Callable
from typing import Any

import psutil  # type: ignore[import-untyped]  # заглушек типов нет в зависимостях
import uvicorn

from sbx_studio import __version__
from sbx_studio.api.app import create_app
from sbx_studio.api.security import SecurityPolicy
from sbx_studio.app.auth import TICKET_TTL_SEC, AuthService, new_token
from sbx_studio.app.composition import Composition
from sbx_studio.app.config import BOOTSTRAP_ENV, LOOPBACK_HOST, AppConfig
from sbx_studio.app.logging_setup import setup_app_logging
from sbx_studio.app.paths import AppPaths
from sbx_studio.app.state import AppState
from sbx_studio.platform.instance import InstanceLock
from sbx_studio.shared.models import CamelModel, UtcDateTime, utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.atomic import atomic_write_bytes, to_json_bytes
from sbx_studio.store.settings import SettingsStore

_logger = logging.getLogger(__name__)

# Код выхода «уже запущено» (10.3.2); непригодные аргументы — EXIT_USAGE=2 в config.py.
EXIT_ALREADY_RUNNING = 3
EXIT_FAILED = 1
# Предел мягкой остановки uvicorn: уложиться в 5 секунд (NFR-REL-07, 10.3.4).
EXIT_GRACE_SEC = 2
# Предел остановки служб композиции: вместе с грациозным остановом — меньше 5 с.
EXIT_SHUTDOWN_SEC = 2.5
PARENT_POLL_SEC = 2.0

_LOG_LEVELS = {"debug": 10, "info": 20, "warning": 30, "error": 40}


class InstanceInfo(CamelModel):
    """Содержимое `run/instance.json` (10.3.2); секреты сюда не попадают."""

    pid: int
    port: int
    started_at: UtcDateTime
    version: str


def serve(
    config: AppConfig,
    *,
    emit_ready: Callable[[dict[str, Any]], None],
    compose: Callable[[AppState], Composition] | None = None,
    engine: Any | None = None,
    bus: Any | None = None,
    library_service: Any | None = None,
    sbx_provider: Any | None = None,
    parent_poll_sec: float = PARENT_POLL_SEC,
) -> int:
    """Запускает ядро и блокируется до остановки; возвращает код выхода.

    Службы ядра приходят одним из двух способов: `compose` — корень композиции,
    который строит их вокруг состояния и даёт маршруты `/api/v1` и точки
    жизненного цикла; либо готовые объекты других пакетов (`engine`, `bus`,
    `library_service`, `sbx_provider`) — так служба проверяется в тестах.
    `emit_ready` выводит строку готовности; печать в стандартный поток — только в cli.
    """
    lock = InstanceLock(config.data_dir)
    if not lock.acquire():
        _logger.warning("another core instance is running for this data dir")
        return EXIT_ALREADY_RUNNING
    try:
        return _run(
            config,
            emit_ready,
            compose=compose,
            engine=engine,
            bus=bus,
            library_service=library_service,
            sbx_provider=sbx_provider,
            parent_poll_sec=parent_poll_sec,
        )
    except Exception:
        _logger.exception("core failed to start")
        return EXIT_FAILED
    finally:
        lock.release()


def _run(
    config: AppConfig,
    emit_ready: Callable[[dict[str, Any]], None],
    *,
    compose: Callable[[AppState], Composition] | None,
    engine: Any | None,
    bus: Any | None,
    library_service: Any | None,
    sbx_provider: Any | None,
    parent_poll_sec: float,
) -> int:
    paths = AppPaths.for_data_dir(config.data_dir)
    paths.ensure()
    scrubber = SecretScrubber()
    bootstrap = _resolve_bootstrap(paths)
    auth = AuthService(bootstrap, scrubber=scrubber)
    settings = SettingsStore(paths.settings_file)
    setup_app_logging(paths.app_log_file, scrubber, level=_log_level(settings))

    # Порт: аргумент запуска, иначе настройка, иначе свободный (10.3.2).
    sock = _bind_loopback(config.port or settings.data.server_port or 0)
    state: AppState | None = None
    stop_watcher = threading.Event()
    try:
        actual_port = int(sock.getsockname()[1])
        state = AppState(
            version=__version__,
            config=config,
            settings=settings,
            auth=auth,
            scrubber=scrubber,
            policy=SecurityPolicy(port=actual_port, dev_origin=config.dev_origin),
            port=actual_port,
            started_at=utcnow(),
        )
        state.pid = os.getpid()
        composed: Composition | None = None
        if compose is not None:
            composed = compose(state)
            state.engine = composed.engine
            state.bus = composed.bus
            state.library_service = composed.library_service
            state.sbx_provider = composed.sbx_provider
        else:
            # Явные точки подключения других пакетов (проверки службы запуска).
            state.engine = engine
            state.bus = bus
            state.library_service = library_service
            state.sbx_provider = sbx_provider

        extra_routers = composed.routers if composed is not None else ()
        app = create_app(state, extra_routers=extra_routers)
        server = _make_server(app, config, actual_port)
        state.attach_exit_hook(_stop_hook(server))
        if config.parent_pid is not None:
            threading.Thread(
                target=_watch_parent,
                args=(config.parent_pid, parent_poll_sec, server, stop_watcher),
                name="sbx-parent-watch",
                daemon=True,
            ).start()
        return _serve_loop(server, sock, state, paths, emit_ready, composed)
    finally:
        stop_watcher.set()
        sock.close()
        if state is not None:
            _logger.info("core stopped, port %d", state.port)
        paths.instance_file.unlink(missing_ok=True)


def _make_server(app: Any, config: AppConfig, port: int) -> uvicorn.Server:
    uvi_config = uvicorn.Config(
        app,
        host=config.host,
        port=port,
        # Журнал ядра идёт в файл (setup_app_logging); стандартный вывод — только готовность.
        log_config=None,
        access_log=False,
        timeout_graceful_shutdown=EXIT_GRACE_SEC,
    )
    return uvicorn.Server(uvi_config)


def _stop_hook(server: uvicorn.Server) -> Callable[[], None]:
    def request_stop() -> None:
        # Вызывается из фоновой задачи после ответа /system/exit; булево поле безопасно
        # менять и из другого потока (наблюдатель родителя делает то же самое).
        server.should_exit = True

    return request_stop


def _serve_loop(
    server: uvicorn.Server,
    sock: socket.socket,
    state: AppState,
    paths: AppPaths,
    emit_ready: Callable[[dict[str, Any]], None],
    composed: Composition | None,
) -> int:
    loop = asyncio.ProactorEventLoop() if sys.platform == "win32" else asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    try:
        exit_code = loop.run_until_complete(
            _serve_and_report(server, sock, state, paths, emit_ready, composed)
        )
        _shutdown(loop, state, composed)
        return exit_code
    finally:
        loop.close()
        asyncio.set_event_loop(None)


async def _serve_and_report(
    server: uvicorn.Server,
    sock: socket.socket,
    state: AppState,
    paths: AppPaths,
    emit_ready: Callable[[dict[str, Any]], None],
    composed: Composition | None,
) -> int:
    serve_task = asyncio.ensure_future(server.serve(sockets=[sock]))
    # Ждём готовности сокета, чтобы печатать строку готовности после начала приёма.
    while not server.started and not serve_task.done():
        await asyncio.sleep(0.02)
    if not server.started:
        await serve_task
        return EXIT_FAILED
    # Службы композиции — до строки готовности: восстановление операций, история,
    # слежение библиотеки, выявление sbx (10.3.2, 10.6.6).
    if composed is not None:
        try:
            await composed.startup()
        except Exception:
            _logger.exception("composition startup failed")
            # Службы не поднялись — сокет больше не принимает соединения. Без
            # этого ожидание serveTask не завершится и ядро останется сиротом,
            # держа блокировку каталога и порт (10.3.2, NFR-REL-07).
            server.should_exit = True
            await serve_task
            return EXIT_FAILED
    ticket = state.auth.issue_ticket()
    # Ровно одна строка JSON в стандартный вывод (10.3.2); печатает cli через emit_ready.
    emit_ready(
        {
            "event": "ready",
            "version": state.version,
            "pid": state.pid,
            "port": state.port,
            "ticket": ticket,
            "ticketTtlSec": TICKET_TTL_SEC,
            "demo": state.demo,
        }
    )
    atomic_write_bytes(
        paths.instance_file,
        to_json_bytes(
            InstanceInfo(
                pid=state.pid,
                port=state.port,
                started_at=state.started_at,
                version=state.version,
            )
        ),
    )
    await serve_task
    return 0


def _shutdown(
    loop: asyncio.AbstractEventLoop, state: AppState, composed: Composition | None
) -> None:
    """Остановка при выходе (10.3.4): операции, службы композиции; суммарно быстро.

    Ядро закрывается не дольше 5 секунд (NFR-REL-07): грациозный останов uvicorn
    занимает до `EXIT_GRACE_SEC`, на службы композиции отведено `EXIT_SHUTDOWN_SEC`.
    """
    if state.engine is not None:
        try:
            result = state.engine.cancel_all()
            if inspect.isawaitable(result):
                loop.run_until_complete(result)
        except Exception:
            _logger.exception("cancelling operations on exit failed")
    if composed is None:
        return
    try:
        loop.run_until_complete(asyncio.wait_for(composed.shutdown(), timeout=EXIT_SHUTDOWN_SEC))
    except TimeoutError:
        _logger.warning("composition shutdown exceeded %.1f s", EXIT_SHUTDOWN_SEC)
    except Exception:
        _logger.exception("composition shutdown failed")


def _watch_parent(pid: int, poll_sec: float, server: uvicorn.Server, stop: threading.Event) -> None:
    """Слежение за родителем каждые 2 секунды; исчез — останавливаемся (10.3.4).

    Вместе с идентификатором запоминается время создания процесса: идентификатор
    может быть занят другим процессом, и по одному его существованию ядро
    не остановилось бы никогда.
    """
    try:
        created_at = psutil.Process(pid).create_time()
    except psutil.Error:
        _logger.info("parent process %d is gone, stopping", pid)
        server.should_exit = True
        return
    while not stop.wait(poll_sec):
        try:
            alive = psutil.Process(pid).create_time() == created_at
        except psutil.Error:
            alive = False
        if not alive:
            _logger.info("parent process %d is gone, stopping", pid)
            server.should_exit = True
            return


def _bind_loopback(port: int) -> socket.socket:
    """Сокет только на `127.0.0.1`; порт 0 — свободный (NFR-SEC-01).

    На POSIX перед привязкой ставится `SO_REUSEADDR`: без него ядро, запущенное
    на только что освобождённом фиксированном порту, падает с EADDRINUSE, пока
    соединения предыдущего запуска не вышли из TIME_WAIT (до двух минут). На
    Windows опция позволяет перехватить порт у работающего слушателя — её не ставим.
    """
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        if sys.platform != "win32":
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((LOOPBACK_HOST, port))
        sock.listen(128)
        sock.setblocking(False)
    except BaseException:
        sock.close()
        raise
    return sock


def _resolve_bootstrap(paths: AppPaths) -> str:
    """Пропуск запуска: переменная окружения или файл `run/bootstrap.token` (10.3.3).

    Пропуск из переменной окружения записывается в файл атомарно: файл и
    переменная обязаны совпадать во всех режимах запуска — `sbx-studio stop`
    и повторное подключение читают только файл (10.3.3-10.3.4). Перезапись
    тем же значением (оболочка пишет файл перед запуском ядра) безвредна.
    Без переменной используется существующий файл, иначе создаётся новый.
    """
    env_token = os.environ.get(BOOTSTRAP_ENV)
    if env_token:
        atomic_write_bytes(paths.bootstrap_file, env_token.encode("utf-8"))
        return env_token
    token_file = paths.bootstrap_file
    if token_file.exists():
        token = token_file.read_text(encoding="ascii").strip()
        if token:
            return token
    token = new_token()
    atomic_write_bytes(token_file, token.encode("ascii"))
    return token


def _log_level(settings: SettingsStore) -> int:
    return _LOG_LEVELS.get(settings.data.logging.level, logging.INFO)
