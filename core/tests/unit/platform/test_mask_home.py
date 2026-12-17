"""Сокрытие домашнего каталога пользователя в текстах истории (T-3.5.4)."""

from __future__ import annotations

import os
from pathlib import Path

from sbx_studio.platform.paths import mask_home


def test_mask_home_replaces_both_separators() -> None:
    home = Path("C:/Users/Alice")
    text = r"open C:\Users\Alice\proj\file.txt and C:/Users/Alice/other"
    assert mask_home(text, home=home) == r"open %USERPROFILE%\proj\file.txt and %USERPROFILE%/other"


def test_mask_home_keeps_foreign_prefix() -> None:
    home = Path("C:/Users/Alice")
    assert mask_home(r"C:\Users\Alice2\x", home=home) == r"C:\Users\Alice2\x"
    assert mask_home(r"C:\Users\Bob\x", home=home) == r"C:\Users\Bob\x"


def test_mask_home_handles_json_escaped_backslashes() -> None:
    home = Path("C:/Users/Alice")
    text = '"C:\\\\Users\\\\Alice\\\\project"'
    masked = mask_home(text, home=home)
    assert "Alice" not in masked
    assert masked.startswith('"%USERPROFILE%')
    assert masked.endswith('project"')


def test_mask_home_empty_and_repeated() -> None:
    home = Path("C:/Users/Alice")
    assert mask_home("", home=home) == ""
    assert mask_home(r"C:\Users\Alice;C:\Users\Alice", home=home) == "%USERPROFILE%;%USERPROFILE%"


def test_mask_home_case_insensitive_on_windows() -> None:
    home = Path("C:/Users/Alice")
    text = r"c:\users\ALICE\project"
    if os.name == "nt":
        assert mask_home(text, home=home) == r"%USERPROFILE%\project"
    else:
        assert "ALICE" in mask_home(text, home=home)
