"""Точка входа sbx-studio: разбор аргументов, другой логики нет."""

from __future__ import annotations

import argparse

from sbx_studio import __version__


def build_parser() -> argparse.ArgumentParser:
    """Собирает разборщик аргументов консольной команды."""
    parser = argparse.ArgumentParser(prog="sbx-studio")
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    return parser


def main(argv: list[str] | None = None) -> int:
    """Точка входа команд sbx-studio и sbx-studio-core."""
    build_parser().parse_args(argv)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
