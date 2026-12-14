"""Одиночный экземпляр: именованный мьютекс Windows (T-1.2.2, FR-APP-04)."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

from sbx_studio.platform.instance import InstanceLock

pytestmark = pytest.mark.skipif(
    sys.platform != "win32", reason="проверяется только Windows-мьютекс"
)


def test_first_acquire_succeeds_second_fails(tmp_path: Path) -> None:
    first = InstanceLock(tmp_path)
    second = InstanceLock(tmp_path)

    assert first.acquire() is True
    try:
        # Второй экземпляр с тем же каталогом данных захват не получает.
        assert second.acquire() is False
    finally:
        first.release()


def test_release_allows_reacquire(tmp_path: Path) -> None:
    lock = InstanceLock(tmp_path)
    assert lock.acquire() is True
    lock.release()

    again = InstanceLock(tmp_path)
    assert again.acquire() is True
    again.release()


def test_different_data_dirs_are_independent(tmp_path: Path) -> None:
    first = InstanceLock(tmp_path / "one")
    second = InstanceLock(tmp_path / "two")

    assert first.acquire() is True
    assert second.acquire() is True
    first.release()
    second.release()


def test_release_without_acquire_is_safe(tmp_path: Path) -> None:
    lock = InstanceLock(tmp_path)
    lock.release()  # не падает
    assert lock.acquire() is True
    lock.release()


def test_context_manager_releases_on_exit(tmp_path: Path) -> None:
    with InstanceLock(tmp_path) as lock:
        assert isinstance(lock, InstanceLock)
    assert InstanceLock(tmp_path).acquire() is True


def test_mutex_name_is_stable_and_unique(tmp_path: Path) -> None:
    lock = InstanceLock(tmp_path)
    first = lock._mutex_name()
    assert first == lock._mutex_name()
    other = InstanceLock(tmp_path / "other")._mutex_name()
    assert first != other
    assert first.startswith("Local\\sbx-studio-")
