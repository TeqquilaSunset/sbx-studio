# -*- coding: utf-8 -*-
"""Минимальное ядро для проверки CH-01: заморозка PyInstaller (10.3.1, 10.13).

Содержит всё, что должно выжить при заморозке настоящего ядра:

- FastAPI и uvicorn, самоуправляемый цикл событий (Proactor на Windows);
- веб-сокеты (маршрут ``/api/v1/events`` — эхо);
- один подпроцесс через ``asyncio.create_subprocess_exec``;
- pywinpty: спавн ``cmd /c ver`` через PtyProcess;
- keyring и truststore: загрузка бэкендов и создание контекста TLS;
- контракт запуска: аргументы ``serve``, строка готовности, слежка за
  родителем, маршруты билетов и выхода, файлы ``run/``.

Запускается так же, как запускает его оболочка:

    sbx-studio-core.exe serve --host 127.0.0.1 --port 0 \
        [--data-dir ПУТЬ] [--demo] [--parent-pid N]

Пропуск запуска читается из ``SBX_STUDIO_BOOTSTRAP``. «Падение» по
переменной ``SBX_CORE_CRASH``: ``before-ready`` (код 1 до готовности) или
``after-ready`` (код 70 сразу после готовности).
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import secrets
import socket
import ssl
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import keyring
import truststore
import uvicorn
from fastapi import FastAPI, Request, WebSocket
from fastapi.responses import JSONResponse

from sbx_studio import __version__

TICKET_TTL_SEC = 60
PARENT_POLL_SEC = 2.0
EXIT_GRACE_SEC = 5.0

# Сводка проверок окружения — печатается в стандартный вывод ошибок, чтобы
# гонщик CH-01 убедился, что заморозка не потеряла возможности ядра.
CHECKS: list[str] = []


def write_run_files(data_dir: Path, port: int, bootstrap: str) -> None:
    """Пишет run/instance.json и run/bootstrap.token, как в контракте ядра."""
    run_dir = data_dir / "run"
    run_dir.mkdir(parents=True, exist_ok=True)
    instance = {
        "pid": os.getpid(),
        "port": port,
        "startedAt": datetime.now(timezone.utc).isoformat(),
        "version": __version__,
    }
    (run_dir / "instance.json").write_text(
        json.dumps(instance, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    (run_dir / "bootstrap.token").write_text(bootstrap + "\n", encoding="utf-8")


def print_ready(port: int, ticket: str, demo: bool) -> None:
    """Единственная строка готовности в стандартный вывод (10.3.2)."""
    line = json.dumps(
        {
            "event": "ready",
            "version": __version__,
            "pid": os.getpid(),
            "port": port,
            "ticket": ticket,
            "ticketTtlSec": TICKET_TTL_SEC,
            "demo": demo,
        },
        separators=(",", ":"),
    )
    sys.stdout.write(line + "\n")
    sys.stdout.flush()


async def check_asyncio_subprocess() -> None:
    """Запускает один подпроцесс на Proactor-цикле и печатает его вывод."""
    proc = await asyncio.create_subprocess_exec(
        "cmd", "/c", "ver", stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
    )
    out, err = await asyncio.wait_for(proc.communicate(), timeout=10)
    CHECKS.append(f"asyncio-subprocess rc={proc.returncode} out={out.decode(errors='replace').strip()!r}")
    if err:
        CHECKS.append(f"asyncio-subprocess stderr={err.decode(errors='replace').strip()!r}")


async def check_winpty() -> None:
    """Проверяет pywinpty в замороженном приложении: спавн и чтение (WinPTY, как в ядре)."""
    import winpty
    from winpty import PtyProcess

    # Именно WinPTY: боевой PtySession использует этот backend (10.5.5), и без
    # winpty-agent.exe в сборке проверка прежнего вида проходила на ConPTY впустую.
    proc = PtyProcess.spawn("cmd /c ver", backend=winpty.Backend.WinPTY)
    # Читаем с ограничением по времени, чтобы не зависнуть: winpty блокирует.
    out = await asyncio.wait_for(asyncio.to_thread(proc.read, 4096), timeout=10)
    alive = proc.isalive()
    proc.terminate()
    CHECKS.append(f"winpty alive={alive} out={out.strip()!r}")


async def run_background_checks() -> None:
    """Фоновые проверки: подпроцессы, keyring, truststore. Ошибки не роняют ядро."""
    try:
        await check_asyncio_subprocess()
    except Exception as error:  # noqa: BLE001 - сводка проверки, не ядро
        CHECKS.append(f"asyncio-subprocess FAILED: {error!r}")
    try:
        await check_winpty()
    except Exception as error:  # noqa: BLE001
        CHECKS.append(f"winpty FAILED: {error!r}")
    try:
        backend = keyring.get_keyring()
        CHECKS.append(f"keyring backend={type(backend).__module__}.{type(backend).__name__}")
    except Exception as error:  # noqa: BLE001
        CHECKS.append(f"keyring FAILED: {error!r}")
    try:
        context = truststore.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        CHECKS.append(f"truststore context={type(context).__module__}.{type(context).__name__}")
    except Exception as error:  # noqa: BLE001
        CHECKS.append(f"truststore FAILED: {error!r}")
    for line in CHECKS:
        print(f"[ch01] {line}", file=sys.stderr, flush=True)


def watch_parent(parent_pid: int) -> None:
    """Завершает ядро вместе с родителем (10.3.4), опрос каждые 2 секунды."""
    import psutil

    async def loop() -> None:
        while True:
            await asyncio.sleep(PARENT_POLL_SEC)
            if not psutil.pid_exists(parent_pid):
                os._exit(0)

    asyncio.get_running_loop().create_task(loop())


def create_app(bootstrap: str, holder: dict[str, uvicorn.Server]) -> FastAPI:
    """Маршруты контракта: билеты и выход; веб-сокет — эхо."""
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    def bootstrap_ok(request: Request) -> bool:
        return request.headers.get("X-Sbx-Studio-Bootstrap") == bootstrap

    @app.post("/api/v1/auth/tickets")
    def post_tickets(request: Request) -> JSONResponse:
        if not bootstrap_ok(request):
            return JSONResponse(status_code=401, content={"error": {"code": "bootstrap-missing"}})
        expires = datetime.now(timezone.utc) + timedelta(seconds=TICKET_TTL_SEC)
        return JSONResponse(
            content={"ticket": secrets.token_urlsafe(32), "expiresAt": expires.isoformat()}
        )

    @app.post("/api/v1/system/exit")
    def post_exit(request: Request) -> JSONResponse:
        if not bootstrap_ok(request):
            return JSONResponse(status_code=401, content={"error": {"code": "bootstrap-missing"}})
        # 202 и мягкая остановка: uvicorn дожидается ответа и закрывает сокет.
        server = holder.get("server")
        if server is not None:
            server.should_exit = True
        return JSONResponse(status_code=202, content={"status": "exiting"})

    @app.get("/")
    def get_index() -> JSONResponse:
        return JSONResponse(content={"status": "ok", "version": __version__})

    @app.websocket("/api/v1/events")
    async def events(websocket: WebSocket) -> None:
        await websocket.accept()
        try:
            while True:
                message = await websocket.receive_text()
                await websocket.send_text(message)
        except Exception:  # noqa: BLE001 - клиент отключился
            pass

    return app


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    """Разбор аргументов, повторяющий контракт команды serve."""
    parser = argparse.ArgumentParser(prog="sbx-studio-core")
    sub = parser.add_subparsers(dest="command", required=True)
    serve = sub.add_parser("serve")
    serve.add_argument("--host", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=0)
    serve.add_argument("--data-dir")
    serve.add_argument("--demo", action="store_true")
    serve.add_argument("--parent-pid", type=int, default=None)
    return parser.parse_args(argv)


async def serve(args: argparse.Namespace) -> int:
    """Поднимает сокет, сервер и печатает готовность, когда порт принял адрес."""
    crash = os.environ.get("SBX_CORE_CRASH")
    if crash == "before-ready":
        return 1

    bootstrap = os.environ.get("SBX_STUDIO_BOOTSTRAP") or secrets.token_urlsafe(32)
    ticket = secrets.token_urlsafe(32)

    # Сокет создаём сами: порт 0 означает свободный, фактический — в ready-строке.
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind((args.host, args.port))
    sock.listen(128)
    port = int(sock.getsockname()[1])

    if args.data_dir:
        write_run_files(Path(args.data_dir), port, bootstrap)

    holder: dict[str, uvicorn.Server] = {}
    app = create_app(bootstrap, holder)
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning", access_log=False))
    holder["server"] = server

    if args.parent_pid:
        watch_parent(args.parent_pid)

    server_task = asyncio.get_running_loop().create_task(server.serve(sockets=[sock]))
    while not server.started:
        await asyncio.sleep(0.01)

    print_ready(port, ticket, args.demo)
    if crash == "after-ready":
        os._exit(70)

    # Проверки возможностей — после строки готовности, в фоне.
    checks_task = asyncio.get_running_loop().create_task(run_background_checks())
    try:
        await server_task
    finally:
        checks_task.cancel()
    return 0


def main(argv: list[str] | None = None) -> int:
    """Точка входа замороженного минимального ядра: свой цикл событий (10.3.1)."""
    args = parse_args(argv)
    # Proactor на Windows — единственный цикл с дочерними процессами; на других
    # системах — обычный цикл.
    if sys.platform == "win32":
        loop = asyncio.ProactorEventLoop()
        asyncio.set_event_loop(loop)
    return asyncio.run(serve(args))


if __name__ == "__main__":
    raise SystemExit(main())
