"""Записанные ответы CLI из fixtures/sbx (10.5.5): формат — fixtures/sbx/README.md.

Записи — контракт адаптера: на них строится разбор, поддельный sbx и демо-режим.
Имена полей записи менять нельзя.
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from sbx_studio.sbx.parsers import SbxError


@dataclass(frozen=True)
class SbxRecord:
    """Одна запись ответа CLI: аргументы, код выхода, длительность, выводы."""

    args: tuple[str, ...]
    exit_code: int | None
    duration_ms: int
    stdout: str
    stderr: str
    version: str
    recorded_at: str
    source: Path

    def output_text(self) -> str:
        """Вывод целиком, как его видит разбирающий код (stdout + stderr)."""
        return "\n".join(part for part in (self.stdout, self.stderr) if part)


def load_record(path: Path) -> SbxRecord:
    """Читает одну запись; неверное поле читается как отсутствующее."""
    try:
        document: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise SbxError(
            "sbx.parse_failed",
            {"what": "record", "file": path.name, "reason": str(exc)},
            f"record {path.name} is not valid JSON: {exc}",
        ) from exc

    args = document.get("args")
    if not isinstance(args, list) or not all(isinstance(item, str) for item in args):
        raise SbxError(
            "sbx.parse_failed",
            {"what": "record", "file": path.name},
            f"record {path.name} has no args list",
        )
    exit_code = document.get("exitCode")
    if exit_code is not None and not isinstance(exit_code, int):
        exit_code = None
    duration_ms = document.get("durationMs")
    stdout_value = document.get("stdout")
    stderr_value = document.get("stderr")
    version_value = document.get("version")
    recorded_value = document.get("recordedAt")
    return SbxRecord(
        args=tuple(args),
        exit_code=exit_code if isinstance(exit_code, int) else None,
        duration_ms=duration_ms if isinstance(duration_ms, int) else 0,
        stdout=stdout_value if isinstance(stdout_value, str) else "",
        stderr=stderr_value if isinstance(stderr_value, str) else "",
        version=version_value if isinstance(version_value, str) else "",
        recorded_at=recorded_value if isinstance(recorded_value, str) else "",
        source=path,
    )


class RecordStore:
    """Каталог записей с быстрым поиском по аргументам и вариантам исхода.

    Вариант исхода — файл с суффиксом ``--<вариант>`` (например ``ls--exit125.json``):
    выбирается методом ``find`` с указанием варианта.
    """

    def __init__(self, directory: Path) -> None:
        self._directory = directory
        self._by_args: dict[tuple[str, ...], SbxRecord] = {}
        self._variants: dict[tuple[str, ...], dict[str, SbxRecord]] = {}
        if directory.is_dir():
            for path in sorted(directory.glob("*.json")):
                record = load_record(path)
                variant = _variant_of(path.name)
                if variant is None:
                    existing = self._by_args.get(record.args)
                    # При двух базовых записях с одними аргументами (например
                    # ``skills-ls.json`` и ``skills-ls-empty.json``) берётся
                    # запись с более коротким именем — основная, без суффикса.
                    if existing is None or len(path.name) < len(existing.source.name):
                        self._by_args[record.args] = record
                else:
                    self._variants.setdefault(record.args, {})[variant] = record

    def find(self, args: Sequence[str], *, variant: str | None = None) -> SbxRecord | None:
        key = tuple(args)
        if variant is not None:
            return self._variants.get(key, {}).get(variant)
        return self._by_args.get(key)

    def find_prefix(self, prefix: Sequence[str]) -> SbxRecord | None:
        """Первая запись, чьи аргументы начинаются с префикса.

        Для команд с числовым аргументом (``daemon logs -n N``): хвост записан
        для одного N, а потребители просят разные пределы — запись та же.
        """
        key = tuple(prefix)
        for args, record in sorted(self._by_args.items()):
            if args[: len(key)] == key:
                return record
        return None

    def count(self) -> int:
        return len(self._by_args) + sum(len(v) for v in self._variants.values())


def _variant_of(file_name: str) -> str | None:
    """Имя вида ``ls--exit125.json`` даёт вариант ``exit125``; суффикс — после первого ``--``."""
    stem = Path(file_name).stem
    if "--" not in stem:
        return None
    return stem.split("--", 1)[1]
