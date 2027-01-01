"""Зафиксированные схемы `schemas/*.json` совпадают с генерируемыми побайтово (T-1.5.1)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from sbx_studio.company.models import CompanyProfile
from sbx_studio.library.models import Image, LibraryManifest, NetworkGroup, Provider, Store

REPO_ROOT = Path(__file__).resolve().parents[4]
SCHEMA_DIR = REPO_ROOT / "schemas"

SCHEMAS: dict[str, type[Any]] = {
    "manifest": LibraryManifest,
    "group": NetworkGroup,
    "provider": Provider,
    "image": Image,
    "store": Store,
    "company-profile": CompanyProfile,
}


def test_schemas_dir_exists() -> None:
    assert SCHEMA_DIR.is_dir()


def test_schema_files_match_generated_bytes() -> None:
    for name, model in SCHEMAS.items():
        path = SCHEMA_DIR / f"{name}.json"
        assert path.is_file(), f"schemas/{name}.json is missing, run tools/gen_schemas.py"
        schema = model.model_json_schema(by_alias=True)
        expected = (json.dumps(schema, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
        assert path.read_bytes() == expected, f"schemas/{name}.json is stale"


def test_schemas_forbid_unknown_properties() -> None:
    for name in SCHEMAS:
        schema = json.loads((SCHEMA_DIR / f"{name}.json").read_text(encoding="utf-8"))
        assert schema["additionalProperties"] is False, name
