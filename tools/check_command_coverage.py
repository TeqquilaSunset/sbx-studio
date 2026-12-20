"""Сверка покрытия команд sbx 0.1 и 0.2 маршрутами и операциями (FR-GEN-13, T-2.8.8; 8.7).

Читает таблицу раздела 7.2 `docs/07-sbx-cli-reference.md` и для каждой строки
версии 0.1 и 0.2 проверяет: колонка «Где в приложении» заполнена (не пуста
и не «—»), упомянутые пути объявлены в `web/src/app/router.tsx`, упомянутые
операции объявлены в `core/sbx_studio/ops/types.py`. Строки «потом» и «—»
не проверяются. Документацию утилита не меняет.

Запуск из корня репозитория:
    uv run --no-project --python 3.12 python tools/check_command_coverage.py
"""

from __future__ import annotations

import ast
import re
import sys
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
DOC_PATH = REPO_ROOT / "docs" / "07-sbx-cli-reference.md"
ROUTER_PATH = REPO_ROOT / "web" / "src" / "app" / "router.tsx"
OPS_TYPES_PATH = REPO_ROOT / "core" / "sbx_studio" / "ops" / "types.py"

DASH_VALUES = frozenset({"", "—", "–", "-"})

#: Версии приложения, чьи команды должны быть доступны в интерфейсе (8.7, п. 5).
CHECKED_VERSIONS = ("0.1", "0.2")
PATH_RE = re.compile(
    r"(?<![A-Za-z0-9_./-])/[A-Za-z][A-Za-z0-9_${}<>.:*-]*"
    r"(?:/[A-Za-z0-9_${}<>.:*~-]+)*"
)
OP_RE = re.compile(r"(?<![A-Za-z0-9_./-])[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+(?![A-Za-z0-9_./-])")
BACKTICK_RE = re.compile(r"`([^`\n]+)`")
IGNORED_OP_SUFFIXES = frozenset(
    {
        "yaml",
        "yml",
        "json",
        "md",
        "tar",
        "py",
        "ts",
        "tsx",
        "js",
        "jsx",
        "txt",
        "log",
        "toml",
        "lock",
        "com",
        "org",
        "net",
        "io",
        "ai",
        "dev",
        "local",
        "test",
    }
)


@dataclass(frozen=True)
class Row:
    command: str
    where: str
    version: str


def _section(text: str, marker: str = "## 7.2") -> str:
    start = text.find(marker)
    if start < 0:
        raise ValueError(f"section {marker!r} not found")
    rest = text[start + len(marker) :]
    next_heading = re.search(r"^## ", rest, flags=re.MULTILINE)
    return rest[: next_heading.start()] if next_heading is not None else rest


def parse_rows(text: str) -> list[Row]:
    rows: list[Row] = []
    for line in _section(text).splitlines():
        stripped = line.strip()
        if not stripped.startswith("|"):
            continue
        cells = [cell.strip() for cell in stripped.strip("|").split("|")]
        if len(cells) < 4:
            continue
        command = cells[0].strip().strip("`").strip()
        if not command.startswith("sbx "):
            continue
        rows.append(
            Row(
                command=command,
                where=cells[2],
                version=cells[3].strip("`").strip(),
            )
        )
    return rows


def _extract_paths(where: str) -> list[str]:
    found: list[str] = []
    for match in BACKTICK_RE.finditer(where):
        span = match.group(1).strip()
        if span == "/" and span not in found:
            found.append(span)
    for match in PATH_RE.finditer(where):
        value = match.group(0).rstrip(",;:")
        if value and value not in found:
            found.append(value)
    return found


def _extract_ops(where: str) -> list[str]:
    found: list[str] = []
    for match in OP_RE.finditer(where):
        token = match.group(0)
        suffix = token.rsplit(".", 1)[-1].lower()
        if suffix in IGNORED_OP_SUFFIXES:
            continue
        if token not in found:
            found.append(token)
    return found


def _normalize_path(path: str) -> str:
    value = path.split("?", 1)[0].split("#", 1)[0]
    value = value.rstrip(".").rstrip("/")
    return value or "/"


def _segments(path: str) -> list[str]:
    value = _normalize_path(path)
    if value == "/":
        return []
    return [part for part in value.split("/") if part]


def _is_dynamic(segment: str) -> bool:
    return (
        segment.startswith("$")
        or segment.startswith(":")
        or (segment.startswith("{") and segment.endswith("}"))
        or (segment.startswith("<") and segment.endswith(">"))
    )


def _load_routes(path: Path) -> list[list[str]]:
    text = path.read_text(encoding="utf-8")
    routes: list[list[str]] = []
    for match in re.finditer(r"['\"](/[^'\"\n]*)['\"]", text):
        route = match.group(0)[1:-1]
        if " " in route or route.startswith("//"):
            continue
        segments = _segments(route)
        if segments not in routes:
            routes.append(segments)
    return routes


def _load_ops(path: Path) -> set[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"))
    names: set[str] = set()
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        if not isinstance(node.func, ast.Name) or node.func.id != "add":
            continue
        if not node.args:
            continue
        first = node.args[0]
        if isinstance(first, ast.Constant) and isinstance(first.value, str):
            names.add(first.value)
    return names


def _matches(left: list[str], right: list[str]) -> bool:
    if len(left) != len(right):
        return False
    return all(
        _is_dynamic(a) or _is_dynamic(b) or a == b for a, b in zip(left, right)
    )


def _route_exists(raw_path: str, routes: list[list[str]]) -> bool:
    ellipsis = raw_path.rstrip().endswith(("...", "…"))
    path = raw_path.rstrip(".…")
    segments = _segments(path)
    if not segments:
        return [] in routes
    for route in routes:
        if ellipsis:
            if len(route) >= len(segments) and all(
                _is_dynamic(a) or _is_dynamic(b) or a == b
                for a, b in zip(segments, route)
            ):
                return True
        elif _matches(segments, route):
            return True
    return False


def _row_versions(version: str) -> set[str]:
    """Версии строки таблицы: колонка может перечислять их через «/» («0.1 / 0.2»)."""
    return {part.strip().strip("`").strip() for part in version.split("/")}


def check() -> int:
    try:
        rows = parse_rows(DOC_PATH.read_text(encoding="utf-8"))
        routes = _load_routes(ROUTER_PATH)
        operations = _load_ops(OPS_TYPES_PATH)
    except (OSError, ValueError, SyntaxError) as error:
        print(f"Сверка покрытия не выполнена: {error}", file=sys.stderr)
        return 1

    failed = False
    for version in CHECKED_VERSIONS:
        rows_of_version = [row for row in rows if version in _row_versions(row.version)]
        if not rows_of_version:
            print(f"В таблице 7.2 не найдено строк версии {version}", file=sys.stderr)
            return 1

        covered = 0
        uncovered: list[tuple[Row, list[str]]] = []
        for row in rows_of_version:
            where = row.where.strip().strip("`").strip()
            if where in DASH_VALUES:
                reason = (
                    "пустая колонка «Где в приложении»"
                    if not where
                    else "колонка «Где в приложении» — «—»"
                )
                uncovered.append((row, [reason]))
                continue
            problems: list[str] = []
            for raw_path in _extract_paths(row.where):
                if not _route_exists(raw_path, routes):
                    problems.append(
                        f"маршрут `{raw_path}` не объявлен в web/src/app/router.tsx"
                    )
            for operation in _extract_ops(row.where):
                if operation not in operations:
                    problems.append(
                        f"операция `{operation}` не объявлена в core/sbx_studio/ops/types.py"
                    )
            if problems:
                uncovered.append((row, problems))
            else:
                covered += 1

        print(f"Покрытие команд sbx {version} (docs/07-sbx-cli-reference.md, раздел 7.2)")
        print(f"Команд {version}: {len(rows_of_version)}")
        print(f"Покрыто: {covered}")
        print(f"Непокрыто: {len(uncovered)}")
        if uncovered:
            failed = True
            print(f"\nНепокрытые команды {version}:")
            for row, problems in uncovered:
                print(f"- `{row.command}`: {'; '.join(problems)}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(check())
