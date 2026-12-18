"""NFR-PRV-01: исходящие запросы только из разрешённых мест (T-2.8.10).

Статическая часть обходит исходники ядра и интерфейса и требует, чтобы каждое
открытие сети было либо в разрешённом модуле/функции реестра
`sxb_studio/platform/outbound_allowlist.json`, либо помечено маркером
`# outbound: <назначение>`. Динамическую часть держит autouse-фикстура
`_block_outbound_network` в `conftest.py`: соединения не с петлевым адресом
поднимают ошибку с адресом.
"""

from __future__ import annotations

import ast
import io
import json
import re
import socket
import tokenize
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
CORE_ROOT = REPO_ROOT / "core"
CORE_PACKAGE = CORE_ROOT / "sbx_studio"
REGISTRY_PATH = CORE_PACKAGE / "platform" / "outbound_allowlist.json"
WEB_SRC = REPO_ROOT / "web" / "src"
WEB_API_PREFIX = "web/src/shared/api/"
SKIPPED_DIRS = frozenset({".venv", "node_modules", "build", "dist", "__pycache__"})

PY_PATTERNS = (
    "httpx.AsyncClient(",
    "httpx.Client(",
    "httpx.get(",
    "httpx.post(",
    "httpx.put(",
    "httpx.patch(",
    "httpx.delete(",
    "httpx.head(",
    "httpx.options(",
    "httpx.request(",
    "httpx.stream(",
    "urllib.request.urlopen(",
    "urlopen(",
    "urllib.request.build_opener(",
    "build_opener(",
    "socket.create_connection(",
    "socket.socket(",
    "requests.",
    "aiohttp.",
    "http.get(",
    "http.post(",
    "http.put(",
    "http.patch(",
    "http.delete(",
    "http.head(",
    "http.options(",
    "http.request(",
    "http.stream(",
    "client.get(",
    "client.post(",
    "client.put(",
    "client.patch(",
    "client.delete(",
    "client.head(",
    "client.options(",
    "client.request(",
    "client.stream(",
    "opener.open(",
)
PY_NAMED_CALLS = ("create_client",)
WEB_REGEXES = (
    re.compile(r"\bnew\s+WebSocket\s*\("),
    re.compile(r"\bnew\s+EventSource\s*\("),
)
MARKER_RE = re.compile(r"(?:#|//)\s*outbound:\s*([A-Za-z0-9_.-]+)")


@dataclass(frozen=True)
class Occurrence:
    """Найденное в исходнике открытие сети."""

    path: str
    module: str
    callable: str
    line: int
    patterns: tuple[str, ...]
    text: str


def _load_registry() -> list[dict[str, Any]]:
    data = json.loads(REGISTRY_PATH.read_text(encoding="utf-8"))
    assert isinstance(data, list), "реестр должен быть списком записей"
    return [entry for entry in data if isinstance(entry, dict)]


def _iter_files(root: Path, suffixes: set[str]) -> list[Path]:
    files: list[Path] = []
    for path in sorted(root.rglob("*")):
        if not path.is_file() or path.suffix not in suffixes:
            continue
        parts = path.relative_to(root).parts[:-1]
        if any(part in SKIPPED_DIRS for part in parts):
            continue
        files.append(path)
    return files


def _blank_python_literals(source: str) -> str:
    """Заменяет комментарии и строки пробелами, сохраняя номера строк."""
    lines = source.splitlines(keepends=True)
    starts: list[int] = []
    offset = 0
    for line in lines:
        starts.append(offset)
        offset += len(line)
    chars = list(source)
    try:
        tokens = list(tokenize.generate_tokens(io.StringIO(source).readline))
    except tokenize.TokenError:
        return source
    for token in tokens:
        if token.type not in (tokenize.COMMENT, tokenize.STRING):
            continue
        (start_row, start_col), (end_row, end_col) = token.start, token.end
        for row in range(start_row, end_row + 1):
            if row - 1 >= len(lines):
                continue
            start = starts[row - 1] + (start_col if row == start_row else 0)
            end = starts[row - 1] + (end_col if row == end_row else len(lines[row - 1]))
            for index in range(start, min(end, len(chars))):
                if chars[index] not in "\r\n":
                    chars[index] = " "
    return "".join(chars)


def _python_callables(source: str) -> list[tuple[int, int, str]]:
    """Диапазоны функций и методов файла с квалифицированными именами."""
    tree = ast.parse(source)
    found: list[tuple[int, int, str]] = []

    def walk(node: ast.AST, prefix: str) -> None:
        for child in ast.iter_child_nodes(node):
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                name = f"{prefix}.{child.name}" if prefix else child.name
                end = child.end_lineno if child.end_lineno is not None else child.lineno
                found.append((child.lineno, end, name))
                walk(child, name)
            elif isinstance(child, ast.ClassDef):
                name = f"{prefix}.{child.name}" if prefix else child.name
                walk(child, name)
            else:
                walk(child, prefix)

    walk(tree, "")
    return found


def _enclosing_callable(ranges: list[tuple[int, int, str]], line: int) -> str:
    candidates = [item for item in ranges if item[0] <= line <= item[1]]
    if not candidates:
        return "<module>"
    _start, _end, name = min(candidates, key=lambda item: item[1] - item[0])
    return name


def _module_name(path: Path) -> str:
    relative = path.relative_to(CORE_ROOT).with_suffix("")
    parts = list(relative.parts)
    if parts and parts[-1] == "__init__":
        parts = parts[:-1]
    return ".".join(parts)


def _has_named_call(line: str, name: str) -> bool:
    pattern = re.compile(rf"(?<![\w.]){re.escape(name)}\s*\(")
    for match in pattern.finditer(line):
        prefix = line[: match.start()].rstrip()
        if not prefix.endswith("def"):
            return True
    return False


def _py_hits(clean_line: str) -> tuple[str, ...]:
    hits = [pattern for pattern in PY_PATTERNS if pattern in clean_line]
    for name in PY_NAMED_CALLS:
        if _has_named_call(clean_line, name):
            hits.append(f"{name}(")
    return tuple(dict.fromkeys(hits))


def _core_occurrences() -> list[Occurrence]:
    occurrences: list[Occurrence] = []
    for path in _iter_files(CORE_PACKAGE, {".py"}):
        source = path.read_text(encoding="utf-8")
        clean_lines = _blank_python_literals(source).splitlines()
        raw_lines = source.splitlines()
        ranges = _python_callables(source)
        module = _module_name(path)
        for index, clean_line in enumerate(clean_lines, start=1):
            hits = _py_hits(clean_line)
            if not hits:
                continue
            raw_line = raw_lines[index - 1] if index - 1 < len(raw_lines) else clean_line
            occurrences.append(
                Occurrence(
                    path=path.relative_to(REPO_ROOT).as_posix(),
                    module=module,
                    callable=_enclosing_callable(ranges, index),
                    line=index,
                    patterns=hits,
                    text=raw_line.strip(),
                )
            )
    return occurrences


def _fetch_call(line: str) -> bool:
    start = 0
    while True:
        index = line.find("fetch", start)
        if index < 0:
            return False
        before = line[index - 1] if index > 0 else ""
        after = line[index + len("fetch") :].lstrip()
        if (not before or not (before.isalnum() or before in "_$")) and after.startswith("("):
            return True
        start = index + len("fetch")


def _web_hits(line: str) -> tuple[str, ...]:
    hits: list[str] = []
    if _fetch_call(line):
        hits.append("fetch(")
    if "XMLHttpRequest" in line:
        hits.append("XMLHttpRequest")
    for pattern, label in zip(WEB_REGEXES, ("new WebSocket(", "new EventSource("), strict=True):
        if pattern.search(line):
            hits.append(label)
    return tuple(hits)


def _web_occurrences() -> list[Occurrence]:
    occurrences: list[Occurrence] = []
    for path in _iter_files(WEB_SRC, {".ts", ".tsx", ".js", ".jsx"}):
        relative = path.relative_to(REPO_ROOT).as_posix()
        for index, raw_line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
            stripped = raw_line.strip()
            if stripped.startswith(("//", "/*", "*")):
                continue
            hits = _web_hits(raw_line)
            if not hits:
                continue
            occurrences.append(
                Occurrence(
                    path=relative,
                    module=relative,
                    callable="",
                    line=index,
                    patterns=hits,
                    text=stripped,
                )
            )
    return occurrences


def _marker_purpose(raw_line: str) -> str | None:
    match = MARKER_RE.search(raw_line)
    return match.group(1) if match is not None else None


def _format_unexpected(items: list[Occurrence]) -> str:
    lines = [
        f"{item.path}:{item.line} {item.callable or item.module} "
        f"{', '.join(item.patterns)} :: {item.text}"
        for item in items
    ]
    return "\n".join(lines)


def test_python_patterns_cover_http_verbs_on_client_and_http() -> None:
    for name in ("client", "http"):
        for verb in (
            "get",
            "post",
            "put",
            "patch",
            "delete",
            "head",
            "options",
            "request",
            "stream",
        ):
            line = f"    await {name}.{verb}(url)"
            assert _py_hits(line), line
    # Декораторы роутеров не считаются исходящим запросом.
    assert _py_hits('    @router.post("/tars/publish")') == ()
    assert _py_hits('    @router.delete("/builds/{ref}")') == ()


def test_core_sources_have_no_unlisted_outbound_constructs() -> None:
    entries = _load_registry()
    allowed = {(str(entry["module"]), str(entry["callable"])) for entry in entries}
    purposes = {str(entry["purpose"]) for entry in entries} | {"local.loopback"}
    raw_lines: dict[str, list[str]] = {}
    unexpected: list[Occurrence] = []
    occurrences = _core_occurrences()
    assert occurrences, "статический обход ядра не нашёл ни одного места открытия сети"
    for item in occurrences:
        if (item.module, item.callable) in allowed:
            continue
        if item.path not in raw_lines:
            raw_lines[item.path] = (REPO_ROOT / item.path).read_text(encoding="utf-8").splitlines()
        marker = _marker_purpose(raw_lines[item.path][item.line - 1])
        if marker is not None and marker in purposes:
            continue
        unexpected.append(item)
    assert not unexpected, "неучтённое открытие сети в ядре:\n" + _format_unexpected(unexpected)


def test_registry_entries_point_to_real_callables() -> None:
    entries = _load_registry()
    assert entries, "реестр разрешённых мест пуст"
    for entry in entries:
        for field in ("module", "callable", "purpose"):
            assert isinstance(entry.get(field), str) and entry[field], (
                f"запись реестра без поля {field}: {entry}"
            )
        module = str(entry["module"])
        parts = module.split(".")
        assert parts[0] == "sbx_studio", module
        file_path = CORE_ROOT.joinpath(*parts).with_suffix(".py")
        if not file_path.is_file():
            file_path = CORE_ROOT.joinpath(*parts, "__init__.py")
        assert file_path.is_file(), f"модуль реестра не найден: {module}"
        names = {name for _start, _end, name in _python_callables(file_path.read_text("utf-8"))}
        assert entry["callable"] in names, (
            f"в модуле {module} нет функции {entry['callable']!r}: {sorted(names)}"
        )


def test_web_sources_have_no_unlisted_outbound_constructs() -> None:
    entries = _load_registry()
    purposes = {str(entry["purpose"]) for entry in entries} | {"local.loopback"}
    unexpected: list[Occurrence] = []
    occurrences = _web_occurrences()
    assert occurrences, "статический обход интерфейса не нашёл ни одного обращения к сети"
    for item in occurrences:
        if item.path.startswith(WEB_API_PREFIX):
            continue
        raw_line = (REPO_ROOT / item.path).read_text(encoding="utf-8").splitlines()[item.line - 1]
        marker = _marker_purpose(raw_line)
        if marker is not None and marker in purposes:
            continue
        unexpected.append(item)
    assert not unexpected, "неучтённое обращение к сети в интерфейсе:\n" + _format_unexpected(
        unexpected
    )


def test_outbound_fixture_blocks_non_loopback_connections() -> None:
    with pytest.raises(OSError) as error:
        socket.create_connection(("192.0.2.1", 80), timeout=0.1)
    assert "192.0.2.1" in str(error.value)
    assert getattr(error.value, "address", None) == ("192.0.2.1", 80)

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        with pytest.raises(OSError) as connect_error:
            probe.connect(("203.0.113.7", 443))
        assert "203.0.113.7" in str(connect_error.value)

        with pytest.raises(OSError) as connect_ex_error:
            probe.connect_ex(("198.51.100.9", 80))
        assert "198.51.100.9" in str(connect_ex_error.value)


def test_outbound_fixture_allows_loopback_connections() -> None:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        port = int(listener.getsockname()[1])
        with socket.create_connection(("127.0.0.1", port), timeout=2.0):
            pass
