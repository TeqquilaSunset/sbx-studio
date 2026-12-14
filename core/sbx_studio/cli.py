"""Точка входа sbx-studio: разбор аргументов и вывод в стандартный поток.

Другой логики здесь нет: запуск ядра — в `app/lifecycle.py`, подключение к
работающему ядру и команды браузерной оболочки — в `app/launcher.py`.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

from sbx_studio import __version__
from sbx_studio.app.config import EXIT_USAGE, AppConfig, ConfigError


def build_parser() -> argparse.ArgumentParser:
    """Собирает разборщик аргументов консольной команды."""
    parser = argparse.ArgumentParser(prog="sbx-studio")
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    sub = parser.add_subparsers(dest="command")
    serve = sub.add_parser("serve", help="запустить ядро и напечатать строку готовности")
    serve.add_argument("--host", default="127.0.0.1", help="только 127.0.0.1 (NFR-SEC-01)")
    serve.add_argument("--port", type=int, default=0, help="0 — свободный порт")
    serve.add_argument("--data-dir", default=None, help="каталог данных приложения")
    serve.add_argument("--demo", action="store_true", help="демо-режим без настоящего sbx")
    serve.add_argument("--dev-origin", default=None, help="источник разработки для Vite")
    serve.add_argument("--parent-pid", type=int, default=None, help="процесс-родитель для слежения")
    for name, help_text in (("status", "состояние работающего ядра"), ("stop", "остановить ядро")):
        sub_command = sub.add_parser(name, help=help_text)
        sub_command.add_argument("--data-dir", default=None)
    return parser


def main(argv: list[str] | None = None) -> int:
    """Точка входа команд sbx-studio и sbx-studio-core."""
    args = build_parser().parse_args(argv)
    if args.command == "serve":
        return _serve(args)
    # status, stop и запуск без аргументов — тонкие обёртки над launcher (10.3.4);
    # импорт ленивый: модуль launcher делает другой исполнитель, поэтому mypy его
    # ещё не видит и вызовы приводятся к коду выхода явно.
    try:
        from sbx_studio.app import launcher  # type: ignore[attr-defined]
    except ImportError:
        print(
            "sbx-studio: browser shell (launcher) is not part of this build yet, "
            "use 'serve' to run the core",
            file=sys.stderr,
        )
        return EXIT_USAGE
    if args.command == "status":
        code, report = launcher.status(args)
        print(report, flush=True)
        return int(code)
    if args.command == "stop":
        return int(launcher.stop(args))
    return int(launcher.launch(args))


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
    from sbx_studio.app.lifecycle import serve as serve_core

    return serve_core(config, emit_ready=_emit_ready)


def _emit_ready(payload: dict[str, Any]) -> None:
    """Единственная печать в стандартный поток: строка готовности (10.3.2)."""
    print(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), flush=True)


if __name__ == "__main__":
    raise SystemExit(main())
