"""Эталонные случаи рендера: вход библиотеки и ожидаемый кит (T-1.6.3).

Используется тестом `test_render_golden.py` и утилитой обновления
`tools/update_render_golden.py`. Каталог агентов и инструментов — встроенный
(`load_catalogs()`); вход случая — файлы библиотеки, как их пишет пакет
библиотеки, плюс при необходимости записанные ответы метаданных выпусков.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ruamel.yaml import YAML

from sbx_studio.catalogs import load_catalogs
from sbx_studio.catalogs.models import AssetArch, Catalog, Release
from sbx_studio.library.models import Image, NetworkGroup, Provider
from sbx_studio.render.manifest import build_manifest, manifest_bytes
from sbx_studio.render.ports import CertificateSource, GroupSource, ProviderSource
from sbx_studio.render.render import render_image
from sbx_studio.render.versions import metadata_asset_name, parse_dotnet_metadata

CASES_DIR = Path(__file__).resolve().parent / "cases"
ARCH = AssetArch.X64

_loader = YAML(typ="safe", pure=True)


@dataclass(frozen=True)
class CaseResult:
    """Выход рендера случая: файлы кита вместе с render.json."""

    name: str
    files: dict[str, str]

    def expected_dir(self) -> Path:
        return CASES_DIR / self.name / "expected"


def case_names() -> list[str]:
    """Имена эталонных случаев по каталогам с input/."""
    return sorted(item.name for item in CASES_DIR.iterdir() if (item / "input").is_dir())


def _load_yaml(path: Path) -> Any:
    with path.open("rb") as handle:
        return _loader.load(handle)


def render_case(name: str) -> CaseResult:
    """Отрендерить эталонный случай: вход из `input/`, чистая функция рендера."""
    catalog = load_catalogs()
    input_dir = CASES_DIR / name / "input"
    image = Image.model_validate(_load_yaml(input_dir / "image.yaml"))

    groups: list[GroupSource] = []
    for path in sorted((input_dir / "groups").glob("*.yaml")):
        model = NetworkGroup.model_validate(_load_yaml(path))
        groups.append(GroupSource(path.stem, model))

    providers = (input_dir / "providers").glob("*.yaml")
    provider: ProviderSource | None = None
    for path in sorted(providers):
        provider = ProviderSource(path.stem, Provider.model_validate(_load_yaml(path)))
        break

    certificates: list[CertificateSource] = []
    certs_dir = input_dir / "certs"
    if certs_dir.is_dir():
        for path in sorted(certs_dir.glob("*.pem")):
            certificates.append(
                CertificateSource(
                    path.stem, hashlib.sha256(path.read_bytes()).hexdigest(), path=path
                )
            )

    metadata = _resolve_metadata(catalog, image, input_dir)
    result = render_image(
        name=name,
        image=image,
        catalog=catalog,
        groups=groups,
        provider=provider,
        certificates=certificates,
        arch=ARCH,
        metadata_releases=metadata,
    )
    files = {**result.files, "render.json": manifest_bytes(build_manifest(result)).decode("utf-8")}
    return CaseResult(name=name, files=files)


def _resolve_metadata(catalog: Catalog, image: Image, input_dir: Path) -> dict[str, Release]:
    """Разрешённые выпуски из записанных ответов метаданных (`metadata/<tool>__<версия>.json`)."""
    resolved: dict[str, Release] = {}
    meta_dir = input_dir / "metadata"
    if not meta_dir.is_dir():
        return resolved
    tools: dict[str, str] = {}
    for entry in image.tools:
        if isinstance(entry, dict) and len(entry) == 1:
            tool_name, options = next(iter(entry.items()))
            if isinstance(options, dict) and isinstance(options.get("sdk"), str):
                tools[str(tool_name)] = str(options["sdk"])
    for path in sorted(meta_dir.glob("*.json")):
        tool_name, _, version = path.stem.partition("__")
        record = catalog.tools.get(tool_name)
        if record is None or not version:
            continue
        expected_name = metadata_asset_name(record, version, ARCH)
        payload = json.loads(path.read_text(encoding="utf-8"))
        resolved[tool_name] = parse_dotnet_metadata(payload, record, version, ARCH)
        # Записанный ответ обязан содержать файл с ожидаемым именем — иначе случай
        # расходится с шаблоном `assetName` записи каталога.
        assert resolved[tool_name].assets[0].name == expected_name, path
    return resolved


def update_case(name: str) -> list[str]:
    """Перезаписать эталоны случая; возвращает список записанных путей."""
    result = render_case(name)
    expected = result.expected_dir()
    written: list[str] = []
    for relative, content in sorted(result.files.items()):
        path = expected / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8", newline="\n")
        written.append(str(path))
    return written


def remove_stale_expected(name: str) -> list[str]:
    """Эталонные файлы, которых больше нет в рендере, — для проверки полноты."""
    result = render_case(name)
    expected = result.expected_dir()
    stale: list[str] = []
    if not expected.is_dir():
        return stale
    for path in sorted(expected.rglob("*")):
        if path.is_file():
            relative = path.relative_to(expected).as_posix()
            if relative not in result.files:
                stale.append(relative)
    return stale
