"""Точка входа sbx-studio: разбор аргументов и вывод в стандартный поток.

Другой логики здесь нет: запуск ядра — в `app/lifecycle.py`, подключение к
работающему ядру и команды браузерной оболочки — в `app/launcher.py`.

Команды (NFR-PKG-02):

- `sbx-studio` — открыть интерфейс в браузере: подключиться к работающему ядру
  или запустить его; повторный вызов не создаёт второй сервер;
- `sbx-studio serve …` — запустить ядро и напечатать строку готовности;
- `sbx-studio status` — состояние ядра (код 3 — не запущено);
- `sbx-studio stop` — остановить ядро.
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import sys
from pathlib import Path
from typing import Any

from sbx_studio import __version__
from sbx_studio.app import launcher
from sbx_studio.app.config import EXIT_USAGE, AppConfig, ConfigError
from sbx_studio.platform.opener import open_url

EXIT_FAILED = 1
# Как в LSB для «не запущено»; совпадает с кодом «уже запущено» у serve (10.3.2).
EXIT_NOT_RUNNING = 3


def build_parser() -> argparse.ArgumentParser:
    """Собирает разборщик аргументов консольной команды."""
    parser = argparse.ArgumentParser(prog="sbx-studio")
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    # Запуск без подкоманды — открыть интерфейс в браузере.
    parser.add_argument("--data-dir", default=None, help="каталог данных приложения")
    parser.add_argument("--demo", action="store_true", help="демо-режим без настоящего sbx")
    parser.add_argument(
        "--no-browser", action="store_true", help="не открывать браузер, напечатать адрес"
    )
    sub = parser.add_subparsers(dest="command")
    serve = sub.add_parser("serve", help="запустить ядро и напечатать строку готовности")
    serve.add_argument("--host", default="127.0.0.1", help="только 127.0.0.1 (NFR-SEC-01)")
    serve.add_argument("--port", type=int, default=0, help="0 — свободный порт")
    # Один источник истины для --data-dir и --demo: у подпарсера default=SUPPRESS,
    # чтобы он не затирал значение родительского парсера — подпарсер разбирает
    # аргументы в своё пространство имён и переносит все свои значения в общее.
    # Так было с --data-dir (дефект из ревью: serve молча уходил в каталог по
    # умолчанию) и с --demo (17.12.2026: `--demo serve` запускал настоящий режим).
    # Работают обе позиции каждого аргумента.
    serve.add_argument("--data-dir", default=argparse.SUPPRESS, help="каталог данных приложения")
    serve.add_argument(
        "--demo",
        action="store_true",
        default=argparse.SUPPRESS,
        help="демо-режим без настоящего sbx",
    )
    serve.add_argument("--dev-origin", default=None, help="источник разработки для Vite")
    serve.add_argument("--parent-pid", type=int, default=None, help="процесс-родитель для слежения")
    for name, help_text in (("status", "состояние работающего ядра"), ("stop", "остановить ядро")):
        sub_command = sub.add_parser(name, help=help_text)
        sub_command.add_argument("--data-dir", default=argparse.SUPPRESS)
    return parser


def main(argv: list[str] | None = None) -> int:
    """Точка входа команд sbx-studio и sbx-studio-core."""
    args = build_parser().parse_args(argv)
    if args.command == "serve":
        return _serve(args)
    if args.command == "status":
        return _status(args)
    if args.command == "stop":
        return _stop(args)
    return _open(args)


def _data_dir(args: argparse.Namespace) -> Path | None:
    return Path(args.data_dir) if args.data_dir else None


def _fail(error: Exception) -> int:
    print(f"sbx-studio: {error}", file=sys.stderr)
    return EXIT_FAILED


def _open(args: argparse.Namespace) -> int:
    """Открыть интерфейс: работающее ядро или новый запуск (10.3.4, FR-APP-04)."""
    shown: list[str] = []
    try:
        result = launcher.open_or_start(
            data_dir=_data_dir(args),
            demo=args.demo,
            # Без браузера адрес с билетом возвращается вызывающему, а не открывается.
            opener=shown.append if args.no_browser else open_url,
        )
    except launcher.LauncherError as error:
        return _fail(error)
    # Адрес с билетом печатается, только когда браузер не открывался: билет одноразовый.
    address = shown[0] if args.no_browser and shown else f"http://127.0.0.1:{result.port}/"
    print(_json({"url": address, "started": result.started, "port": result.port}), flush=True)
    return 0


def _status(args: argparse.Namespace) -> int:
    try:
        state = launcher.status(data_dir=_data_dir(args))
    except launcher.LauncherError as error:
        return _fail(error)
    print(_json(dataclasses.asdict(state)), flush=True)
    return 0 if state.running else EXIT_NOT_RUNNING


def _stop(args: argparse.Namespace) -> int:
    try:
        result = launcher.stop(data_dir=_data_dir(args))
    except launcher.LauncherError as error:
        return _fail(error)
    print(_json(dataclasses.asdict(result)), flush=True)
    return 0 if result.stopped or not result.running_before else EXIT_FAILED


def _json(payload: dict[str, Any]) -> str:
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":"))


def _serve(args: argparse.Namespace) -> int:
    try:
        config = AppConfig.create(
            host=args.host,
            port=args.port,
            data_dir=Path(args.data_dir) if args.data_dir else None,
            demo=args.demo,
            dev_origin=args.dev_origin,
            parent_pid=args.parent_pid,
        )
    except ConfigError as error:
        print(f"sbx-studio: {error}", file=sys.stderr)
        return EXIT_USAGE
    from sbx_studio.app.composition import compose as compose_state
    from sbx_studio.app.lifecycle import EXIT_ALREADY_RUNNING, EXIT_FAILED
    from sbx_studio.app.lifecycle import serve as serve_core

    code = serve_core(config, emit_ready=_emit_ready, compose=compose_state)
    # Причина падения — только в logs/app.log; без этого сообщения стандартные
    # потоки остаются пустыми (NFR-REL-03).
    if code == EXIT_ALREADY_RUNNING:
        message = "another core instance is already running for this data dir"
    elif code == EXIT_FAILED:
        tail = _app_log_tail(config.data_dir)
        message = (
            f"core failed to start; logs/app.log tail:\n{tail}"
            if tail
            else "core failed to start; see logs/app.log in the data dir"
        )
    else:
        return code
    print(f"sbx-studio: {message}", file=sys.stderr)
    return code


def _app_log_tail(data_dir: Path, limit: int = 2000) -> str:
    """Хвост журнала ядра — для сообщения об ошибке запуска."""
    log_file = data_dir / "logs" / "app.log"
    try:
        return log_file.read_text(encoding="utf-8", errors="replace")[-limit:]
    except OSError:
        return ""


def _emit_ready(payload: dict[str, Any]) -> None:
    """Единственная печать строки готовности — здесь (10.3.2)."""
    print(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), flush=True)


if __name__ == "__main__":
    raise SystemExit(main())
