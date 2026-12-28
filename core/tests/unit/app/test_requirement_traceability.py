"""Трассируемость требований версий 0.1 и 0.2 до кода и тестов (T-3.13.119).

Тест читает таблицы `docs/02-functional-spec.md` и
`docs/03-nonfunctional-requirements.md`, отбирает требования с версией 0.1 или
0.2 (строки «потом» и «—» обязательства не создают) и проверяет, что
идентификатор каждого требования встречается в коде или тестах пакетов
`core`, `web`, `desktop`. Требования, проверяемые только вне автотестов,
перечислены в `EXCEPTIONS` с причиной.
"""

from __future__ import annotations

import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]

DOCUMENTS = ("docs/02-functional-spec.md", "docs/03-nonfunctional-requirements.md")
SOURCE_DIRS = (
    "core/sbx_studio",
    "core/tests",
    "web/src",
    "web/e2e",
    "desktop/src",
    "desktop/scripts",
)
SOURCE_SUFFIXES = {".py", ".ts", ".tsx", ".mjs"}
# Сгенерированная схема и сам этот файл не считаются свидетельствами: иначе
# список исключений ниже находил бы сам себя.
SKIP_FILES = {
    Path(__file__).resolve(),
    (REPO_ROOT / "web" / "src" / "shared" / "api" / "schema.d.ts").resolve(),
}
ID_RE = re.compile(r"\b(?:FR|NFR)-[A-Z0-9]+-\d+\b")
ROW_RE = re.compile(r"^\|\s*((?:FR|NFR)-[A-Z0-9]+-\d+)\s*\|")

# Требования, которые проверяются вне автотестов: причина.
EXCEPTIONS: dict[str, str] = {
    "NFR-PERF-01": (
        "замер запуска приложения до первого экрана — tools/checks/app_start.py "
        "на собранном приложении, результат в docs/check-log.md и 9.8.13"
    ),
    "NFR-PERF-08": (
        "замер памяти интерфейса и ядра после часа работы с двумя песочницами — "
        "на стенде, не измерено (9.8.13)"
    ),
    "NFR-PKG-04": (
        "размер установщика измеряется при сборке комплекта (desktop/release/), "
        "результат в docs/check-log.md и 9.8.13"
    ),
}


def _release_requirements(root: Path) -> dict[str, str]:
    requirements: dict[str, str] = {}
    for relative in DOCUMENTS:
        text = (root / relative).read_text(encoding="utf-8")
        for line in text.splitlines():
            match = ROW_RE.match(line)
            if match is None:
                continue
            cells = line.split("|")
            version = cells[3].strip() if len(cells) > 3 else ""
            if "0.1" in version or "0.2" in version:
                requirements[match.group(1)] = version
    return requirements


def _referenced_ids(root: Path) -> set[str]:
    found: set[str] = set()
    for relative in SOURCE_DIRS:
        base = root / relative
        if not base.is_dir():
            continue
        for path in base.rglob("*"):
            if not path.is_file() or path.suffix not in SOURCE_SUFFIXES:
                continue
            if path.resolve() in SKIP_FILES:
                continue
            found.update(ID_RE.findall(path.read_text(encoding="utf-8", errors="ignore")))
    return found


def _missing(
    requirements: dict[str, str], referenced: set[str], exceptions: dict[str, str]
) -> list[str]:
    return sorted(
        f"{rid} ({version})"
        for rid, version in requirements.items()
        if rid not in referenced and rid not in exceptions
    )


def test_every_release_requirement_is_referenced_in_code_or_tests() -> None:
    """Каждое требование 0.1/0.2 упомянуто в коде или тестах; исключения — с причиной."""
    requirements = _release_requirements(REPO_ROOT)
    assert len(requirements) >= 250
    referenced = _referenced_ids(REPO_ROOT)
    missing = _missing(requirements, referenced, EXCEPTIONS)
    assert not missing, "Требования без упоминания в коде и тестах: " + ", ".join(missing)
    stale = sorted(rid for rid in EXCEPTIONS if rid not in requirements)
    assert not stale, f"Исключения вне требований 0.1/0.2: {stale}"
    assert all(reason.strip() for reason in EXCEPTIONS.values())


def test_release_filter_and_missing_detection(tmp_path: Path) -> None:
    """Механизм проверки: «потом» и «—» не требуют упоминания, отсутствие — находится."""
    docs = tmp_path / "docs"
    docs.mkdir()
    (docs / "02-functional-spec.md").write_text(
        "| ID | Требование | Версия | Критерий |\n"
        "|---|---|---|---|\n"
        "| FR-TST-01 | первое | 0.1 | — |\n"
        "| FR-TST-02 | второе | 0.1 / 0.2 | — |\n"
        "| FR-TST-03 | позже | потом | — |\n"
        "| FR-TST-04 | никогда | — | — |\n",
        encoding="utf-8",
    )
    (docs / "03-nonfunctional-requirements.md").write_text(
        "| ID | Требование | Версия | Проверка |\n"
        "|---|---|---|---|\n"
        "| NFR-TST-01 | третье | 0.2 | — |\n",
        encoding="utf-8",
    )
    requirements = _release_requirements(tmp_path)
    assert requirements == {
        "FR-TST-01": "0.1",
        "FR-TST-02": "0.1 / 0.2",
        "NFR-TST-01": "0.2",
    }
    assert _missing(requirements, {"FR-TST-01", "NFR-TST-01"}, {}) == ["FR-TST-02 (0.1 / 0.2)"]
    assert _missing(requirements, {"FR-TST-01", "FR-TST-02", "NFR-TST-01"}, {}) == []
    assert _missing(requirements, {"FR-TST-01", "NFR-TST-01"}, {"FR-TST-02": "причина"}) == []
