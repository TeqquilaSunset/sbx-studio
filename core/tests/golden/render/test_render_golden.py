"""Эталонные тесты рендера: вход как файлы библиотеки, ожидаемый кит (T-1.6.3).

По каждому случаю: рендер дважды — байт в байт; файлы сверяются с `expected/`
файл за файлом; каждый файл — UTF-8, LF, с завершающим переводом строки, без
времени и машинных путей (10.8).
"""

from __future__ import annotations

import re

import pytest

from .cases import case_names, render_case

# Признаки недетерминированности: машинные пути и даты в файлах кита.
# /home/agent внутри образа — часть рецепта агента, не путь машины.
_MACHINE_PATH = re.compile(r"(C:\\|/Users/|/home/(?!agent\b)[a-z0-9-]+/)")
_ISO_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")


@pytest.mark.parametrize("name", case_names())
def test_golden_case_matches_expected(name: str) -> None:
    """Рендер случая совпадает с эталоном файл за файлом."""
    result = render_case(name)
    expected_dir = result.expected_dir()
    expected_files = {
        path.relative_to(expected_dir).as_posix()
        for path in expected_dir.rglob("*")
        if path.is_file()
    }
    assert set(result.files) == expected_files
    for relative, content in result.files.items():
        expected = (expected_dir / relative).read_text(encoding="utf-8")
        assert content == expected, relative


@pytest.mark.parametrize("name", case_names())
def test_golden_case_is_deterministic(name: str) -> None:
    """Повторный рендер без изменения входов даёт те же файлы (NFR-MAINT-02)."""
    first = render_case(name)
    second = render_case(name)
    assert first.files == second.files


@pytest.mark.parametrize("name", case_names())
def test_golden_case_files_are_clean(name: str) -> None:
    """Файлы кита: LF, завершающий перевод строки, без дат и машинных путей."""
    result = render_case(name)
    for relative, content in result.files.items():
        assert "\r" not in content, relative
        assert content.endswith("\n"), relative
        assert not _MACHINE_PATH.search(content), relative
        assert not _ISO_DATE.search(content), relative
