# -*- coding: utf-8 -*-
"""Подделка ядра sbx-studio для проверок оболочки и пусковой команды.

Только стандартная библиотека: слушает петлевой интерфейс, печатает одну
строку готовности в стандартный вывод, отдаёт маршруты контракта (билеты,
выход) и умеет «падать» по переменной окружения.

Запуск (те же аргументы, что у контракта ядра, раздел 10.3):

    python tools/checks/fake_core.py serve --host 127.0.0.1 --port 0 \
        [--data-dir ПУТЬ] [--demo] [--parent-pid N]

Переменные окружения:

- ``SBX_STUDIO_BOOTSTRAP`` — пропуск запуска; если не задан, генерируется
  (подделка можно запустить и руками, без оболочки);
- ``SBX_FAKE_CORE_CRASH`` — «падение»: ``before-ready`` (выход с кодом 1 до
  строки готовности) или ``after-ready`` (выход с кодом 70 сразу после
  строки готовности);
- ``SBX_FAKE_CORE_IGNORE_EXIT`` — если задана, маршрут выхода отвечает
  202, но ядро не останавливается (проверка принудительного завершения
  дерева процессов в оболочке).

Побочные маршруты для проверок: ``GET /`` отдаёт страницу без инлайн-скриптов
(чтобы окно Electron показывало содержимое на снимке), прочее — 404.
"""

from __future__ import annotations

import argparse
import ctypes
import json
import os
import secrets
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

VERSION = "0.1.0.dev0"
TICKET_TTL_SEC = 60
PAGE = (
    "<!DOCTYPE html><html lang='en'><head><meta charset='utf-8'>"
    "<meta http-equiv='Content-Security-Policy' content=\"default-src 'self'\">"
    "<title>fake core</title></head>"
    "<body><p id='core'>fake core ready</p></body></html>"
)


def write_run_files(data_dir: Path, pid: int, port: int, bootstrap: str) -> None:
    """Пишет run/instance.json и run/bootstrap.token, как в контракте ядра."""
    run_dir = data_dir / "run"
    run_dir.mkdir(parents=True, exist_ok=True)
    instance = {
        "pid": pid,
        "port": port,
        "startedAt": datetime.now(timezone.utc).isoformat(),
        "version": VERSION,
    }
    (run_dir / "instance.json").write_text(
        json.dumps(instance, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    (run_dir / "bootstrap.token").write_text(bootstrap + "\n", encoding="utf-8")


def _pid_alive(pid: int) -> bool:
    """Жив ли процесс: без сторонних зависимостей (ctypes на Windows, os.kill на других)."""
    if sys.platform == "win32":
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        STILL_ACTIVE = 259
        kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if not handle:
            return False
        code = ctypes.c_ulong()
        ok = kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
        kernel32.CloseHandle(handle)
        return bool(ok) and code.value == STILL_ACTIVE
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def watch_parent(parent_pid: int, interval: float = 2.0) -> None:
    """Завершает подделку, когда родитель умер (контракт 10.3.4)."""

    def loop() -> None:
        while _pid_alive(parent_pid):
            time.sleep(interval)
        os._exit(0)

    threading.Thread(target=loop, daemon=True).start()


def print_ready(port: int, ticket: str, demo: bool) -> None:
    """Печатает единственную строку готовности и сбрасывает буфер."""
    line = json.dumps(
        {
            "event": "ready",
            "version": VERSION,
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


class CoreHandler(BaseHTTPRequestHandler):
    """Обработчик двух маршрутов контракта и страницы для проверок."""

    server: "FakeCoreServer"

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002 - сигнатура базового класса
        # Журнал запросов подавляется: стандартный вывод должен содержать
        # только строку готовности.
        return

    def _send_json(self, status: int, payload: dict[str, object]) -> None:
        body = (json.dumps(payload) + "\n").encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _bootstrap_ok(self) -> bool:
        return self.headers.get("X-Sbx-Studio-Bootstrap") == self.server.bootstrap

    def do_GET(self) -> None:
        if self.path == "/":
            body = PAGE.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        else:
            self._send_json(404, {"error": {"code": "not-found"}})

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length") or 0)
        if length:
            self.rfile.read(length)
        if self.path == "/api/v1/auth/tickets":
            if not self._bootstrap_ok():
                self._send_json(401, {"error": {"code": "bootstrap-missing"}})
                return
            expires = datetime.now(timezone.utc) + timedelta(seconds=TICKET_TTL_SEC)
            self._send_json(
                200, {"ticket": secrets.token_urlsafe(32), "expiresAt": expires.isoformat()}
            )
        elif self.path == "/api/v1/system/exit":
            if not self._bootstrap_ok():
                self._send_json(401, {"error": {"code": "bootstrap-missing"}})
                return
            self._send_json(202, {"status": "exiting"})
            if os.environ.get("SBX_FAKE_CORE_IGNORE_EXIT"):
                return
            # Остановка в отдельном потоке: ответ должен успеть уйти клиенту.
            threading.Timer(0.1, self.server.request_exit).start()
        else:
            self._send_json(404, {"error": {"code": "not-found"}})


class FakeCoreServer(ThreadingHTTPServer):
    """Сервер с пропуском запуска и способом остановки без исключений."""

    daemon_threads = True
    bootstrap: str

    def __init__(self, address: tuple[str, int], bootstrap: str) -> None:
        super().__init__(address, CoreHandler)
        self.bootstrap = bootstrap

    def request_exit(self) -> None:
        # shutdown() из отдельного потока; serve_forever() завершается.
        threading.Thread(target=self.shutdown, daemon=True).start()


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    """Разбор аргументов, повторяющий контракт команды serve."""
    parser = argparse.ArgumentParser(prog="fake-core")
    sub = parser.add_subparsers(dest="command", required=True)
    serve = sub.add_parser("serve")
    serve.add_argument("--host", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=0)
    serve.add_argument("--data-dir")
    serve.add_argument("--demo", action="store_true")
    serve.add_argument("--parent-pid", type=int, default=None)
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    """Точка входа подделки: строка готовности, затем обслуживание запросов."""
    args = parse_args(argv)
    crash = os.environ.get("SBX_FAKE_CORE_CRASH")
    if crash == "before-ready":
        return 1

    bootstrap = os.environ.get("SBX_STUDIO_BOOTSTRAP") or secrets.token_urlsafe(32)
    ticket = secrets.token_urlsafe(32)
    server = FakeCoreServer((args.host, args.port), bootstrap)
    port = server.server_address[1]

    if args.data_dir:
        write_run_files(Path(args.data_dir), os.getpid(), port, bootstrap)
    if args.parent_pid:
        watch_parent(args.parent_pid)

    print_ready(port, ticket, args.demo)
    if crash == "after-ready":
        return 70

    try:
        server.serve_forever(poll_interval=0.2)
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
