"""Ожидания проверок каталога против настоящего вывода программ в песочнице.

Сценарий проверок сравнивает вывод команды с регулярным выражением построчно
(`grep -Eq`), поэтому ожидание проверяется тем же способом — `re.search` по
строке. Образцы вывода записаны на настоящей сборке (CH-17 повторно).
"""

from __future__ import annotations

import re

import pytest

from sbx_studio.catalogs.loader import load_catalogs
from sbx_studio.catalogs.models import Catalog


@pytest.fixture
def catalog() -> Catalog:
    return load_catalogs()


def _check_expect(catalog: Catalog, owner: str, check_id: str) -> str:
    records = catalog.agents if owner in catalog.agents else catalog.tools
    return next(check.expect for check in records[owner].recipe.checks if check.id == check_id)


def test_opencode_version_accepts_program_prefix(catalog: Catalog) -> None:
    """`opencode --version` печатает «opencode v2.5.1»: имя программы и буква перед версией."""
    expect = re.compile(_check_expect(catalog, "opencode", "opencode-version"))
    # Настоящий вывод сборочной песочницы 16.12.2026.
    assert expect.search("opencode v2.5.1")
    assert expect.search("v2.5.1")
    assert expect.search("2.5.1")
    # Не версия, а что-то другое: проверка обязана провалиться.
    assert not expect.search("opencode")
    assert not expect.search("command not found")
    assert not expect.search("opencode v2.5.1-beta")


@pytest.mark.parametrize(
    ("owner", "check_id", "values", "output"),
    [
        ("dotnet", "dotnet-version", {"sdk": "10.0.405"}, "10.0.405"),
        ("python", "python-version", {"version": "3.12.16"}, "Python 3.12.16"),
        ("node", "node-version", {"version": "26.15.0"}, "v26.15.0"),
    ],
)
def test_tool_versions_accept_real_output(
    catalog: Catalog, owner: str, check_id: str, values: dict[str, str], output: str
) -> None:
    """Выводы инструментов записаны на той же сборке: ожидания не дают ложного отказа.

    Плейсхолдеры версии подставляет рендер — здесь то же подставляется вручную.
    """
    expect = re.compile(_check_expect(catalog, owner, check_id).format(**values))
    assert expect.search(output)
    assert not expect.search("not found")
