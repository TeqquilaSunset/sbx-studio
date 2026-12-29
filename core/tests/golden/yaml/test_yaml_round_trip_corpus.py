"""CH-04: обратный круг YAML — побайтовое совпадение на поддерживаемом корпусе.

Требования: FR-GEN-09, NFR-CMP-05.

Корпус — `fixtures/yaml-corpus/`: файлы, созданные приложением (app/), и ручные
правки (manual/). Конструкции, которые круг не воспроизводит, лежат в
`unsupported/` и перечислены в `tools/checks/ch04_yaml/RESULTS.md`.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from sbx_studio.library.yaml_io import dump_bytes, load_bytes

REPO_ROOT = Path(__file__).resolve().parents[4]
CORPUS = REPO_ROOT / "fixtures" / "yaml-corpus"

SUPPORTED_DIRS = ("app", "manual")


def corpus_files() -> list[Path]:
    files: list[Path] = []
    for name in SUPPORTED_DIRS:
        files.extend(sorted((CORPUS / name).glob("*.yaml")))
    return files


def unsupported_files() -> list[Path]:
    return sorted((CORPUS / "unsupported").glob("*.yaml"))


@pytest.mark.parametrize("path", corpus_files(), ids=lambda path: path.name)
def test_round_trip_is_byte_identical(path: Path) -> None:
    raw = path.read_bytes()
    node, formatting = load_bytes(raw)
    assert dump_bytes(node, formatting) == raw, f"{path.name}: round-trip changed bytes"


def test_corpus_is_not_empty() -> None:
    assert len(corpus_files()) >= 15
    assert len(unsupported_files()) >= 5


def test_unsupported_mixed_newlines_is_detected() -> None:
    from sbx_studio.library.yaml_io import has_mixed_newlines

    path = CORPUS / "unsupported" / "mixed-eol.yaml"
    assert has_mixed_newlines(path.read_bytes())
    assert not has_mixed_newlines((CORPUS / "manual" / "crlf.yaml").read_bytes())
