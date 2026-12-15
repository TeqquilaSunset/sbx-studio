"""Колесо для PyPI несёт демо-данные внутри пакета (10.12, 10.13).

Дефект из ревью: `fixtures/` лежит вне пакета — без принудительного включения
установленное колесо запускало демо-режим без библиотеки и без записей.

Дефект конвейера: `uv build` собирает колесо из sdist — в распакованном архиве
нет внешнего `../fixtures`, сборка падала на «Forced include not found».
Теперь sdist несёт демо-данные внутри себя, а хук `hatch_build.py` заменяет
внешний путь на внутренний. Здесь та же цепочка настоящим построителем
hatchling, без подпроцессов: sdist из рабочего дерева, колесо из архива.
"""

from __future__ import annotations

import runpy
import tarfile
import tomllib
import zipfile
from collections.abc import Callable
from pathlib import Path
from typing import cast

from hatchling.builders.sdist import SdistBuilder
from hatchling.builders.wheel import WheelBuilder
from hatchling.metadata.core import ProjectMetadata
from hatchling.plugin.manager import PluginManager

REPO_ROOT = Path(__file__).resolve().parents[3]
CORE_ROOT = REPO_ROOT / "core"

WHEEL_SOURCES = {
    "../fixtures/demo-library": "sbx_studio/demo_library",
    "../fixtures/sbx": "sbx_studio/demo_records",
}


def test_hatch_config_carries_demo_data_from_tree_and_from_sdist() -> None:
    pyproject = tomllib.loads((CORE_ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    build = pyproject["tool"]["hatch"]["build"]
    assert build["targets"]["wheel"]["force-include"] == WHEEL_SOURCES
    # sdist кладёт те же каталоги внутрь себя — по ним колесо строится из архива
    inside = {source: source.removeprefix("../") for source in WHEEL_SOURCES}
    assert build["targets"]["sdist"]["force-include"] == inside
    for source in inside.values():
        assert (REPO_ROOT / source).is_dir(), source
    assert build["hooks"]["custom"]["path"] == "hatch_build.py"
    assert (CORE_ROOT / "hatch_build.py").is_file()


def test_wheel_built_from_sdist_carries_demo_data(tmp_path: Path) -> None:
    """Путь `uv build`: sdist из дерева, колесо из распакованного sdist."""
    sdist = _build(SdistBuilder, CORE_ROOT, tmp_path)
    with tarfile.open(sdist) as archive:
        archived = archive.getnames()
    project_id = archived[0].split("/")[0]
    assert f"{project_id}/hatch_build.py" in archived
    assert f"{project_id}/fixtures/demo-library/library.yaml" in archived
    assert not any(".import_linter_cache" in name for name in archived)

    unpacked = tmp_path / "unpacked"
    with tarfile.open(sdist) as archive:
        archive.extractall(unpacked, filter="data")
    project = unpacked / project_id
    assert not (project.parent / "fixtures").exists()  # внешнего каталога нет

    wheel = _build(WheelBuilder, project, tmp_path)
    with zipfile.ZipFile(wheel) as archive:
        names = archive.namelist()
    assert "sbx_studio/demo_library/library.yaml" in names
    assert "sbx_studio/demo_records/README.md" in names
    # В колесе демо-данные — только внутри пакета, копии в корне нет
    assert not any(name.startswith("fixtures/") for name in names)


def test_redirect_uses_inside_path_only_when_outside_is_missing(tmp_path: Path) -> None:
    redirect = _redirect_function()
    (tmp_path / "core").mkdir()
    (tmp_path / "fixtures" / "sbx").mkdir(parents=True)

    # Рабочее дерево: внешний каталог на месте — конфигурация не меняется
    unchanged = {"../fixtures/sbx": "fixtures/sbx", "pyproject.toml": "pyproject.toml"}
    assert redirect(str(tmp_path / "core"), unchanged) == unchanged

    # Распакованный sdist: внешнего нет, внутренний на месте — путь переключён
    assert redirect(str(tmp_path), {"../fixtures/sbx": "sbx_studio/demo_records"}) == {
        "fixtures/sbx": "sbx_studio/demo_records",
    }

    # Нет ни там, ни там: ключ на месте, ошибку предъявит сам hatchling
    missing = {"../fixtures/demo-library": "sbx_studio/demo_library"}
    assert redirect(str(tmp_path), missing) == missing


def test_demo_module_reads_package_data_dirs() -> None:
    source = (CORE_ROOT / "sbx_studio" / "app" / "demo.py").read_text(encoding="utf-8")
    assert '_package_demo_dir("demo_library")' in source
    assert '"demo_records"' in source


def _build(
    builder_type: type[SdistBuilder] | type[WheelBuilder],
    root: Path,
    directory: Path,
) -> Path:
    """Собирает дистрибутив настоящим построителем hatchling, как `uv build`."""
    manager = PluginManager()
    builder = builder_type(str(root), manager, metadata=ProjectMetadata(str(root), manager))
    return Path(next(builder.build(directory=str(directory), versions=["standard"])))


def _redirect_function() -> Callable[[str, dict[str, str]], dict[str, str]]:
    namespace = runpy.run_path(str(CORE_ROOT / "hatch_build.py"))
    return cast(
        Callable[[str, dict[str, str]], dict[str, str]],
        namespace["redirect_outside_sources"],
    )
