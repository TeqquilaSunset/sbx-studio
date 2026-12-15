"""Юнит-тесты watcher.py: время, размер, хеш, таймер, событие library.changed."""

from __future__ import annotations

import threading
import time
from pathlib import Path

import pytest

from sbx_studio.library.watcher import (
    POLL_INTERVAL_SEC,
    FileChange,
    LibraryChange,
    LibraryWatcher,
)

BASE = "schema: 1\ntitle: {}\n"


def make_library(tmp_path: Path) -> Path:
    (tmp_path / "groups").mkdir()
    (tmp_path / "library.yaml").write_bytes(BASE.format("Библиотека").encode("utf-8"))
    (tmp_path / "groups" / "main.yaml").write_bytes(BASE.format("Main").encode("utf-8"))
    return tmp_path


def test_poll_detects_change_and_reports_hash(tmp_path: Path) -> None:
    root = make_library(tmp_path)
    watcher = LibraryWatcher(root)
    assert watcher.poll() == []  # первое чтение только запоминает состояние
    time.sleep(0.01)
    (root / "groups" / "main.yaml").write_bytes(BASE.format("Изменена").encode("utf-8"))
    changes = watcher.poll()
    assert [change.path for change in changes] == ["groups/main.yaml"]
    assert changes[0].hash is not None and len(changes[0].hash) == 64


def test_poll_detects_added_and_removed_files(tmp_path: Path) -> None:
    root = make_library(tmp_path)
    watcher = LibraryWatcher(root)
    watcher.poll()
    time.sleep(0.01)
    (root / "groups" / "extra.yaml").write_bytes(BASE.format("Extra").encode("utf-8"))
    (root / "library.yaml").unlink()
    changes = {change.path: change.hash for change in watcher.poll()}
    assert changes["groups/extra.yaml"] is not None
    assert changes["library.yaml"] is None  # удаление
    watcher.poll()  # состояние обновлено, повторных изменений нет
    assert watcher.poll() == []


def test_size_change_with_same_mtime_is_detected(tmp_path: Path) -> None:
    root = make_library(tmp_path)
    watcher = LibraryWatcher(root)
    watcher.poll()
    path = root / "groups" / "main.yaml"
    stat_before = path.stat()
    # Пишем файл с тем же mtime_ns и другим размером: сравнение по паре время+размер.
    path.write_bytes(BASE.format("Main2").encode("utf-8"))
    import os

    os.utime(path, ns=(stat_before.st_atime_ns, stat_before.st_mtime_ns))
    changes = watcher.poll()
    assert [change.path for change in changes] == ["groups/main.yaml"]


def test_run_once_calls_callback_only_on_changes(tmp_path: Path) -> None:
    root = make_library(tmp_path)
    watcher = LibraryWatcher(root)
    watcher.poll()
    received: list[list[FileChange]] = []
    watcher.run_once(received.append)
    assert received == []
    time.sleep(0.01)
    (root / "groups" / "main.yaml").write_bytes(BASE.format("Другая").encode("utf-8"))
    watcher.run_once(received.append)
    assert len(received) == 1


def test_timer_loop_with_fake_clock_detects_within_three_seconds(tmp_path: Path) -> None:
    """Изменение обнаруживается не позднее 3 секунд (подмена времени, FR-LIB-06).

    Правка сделана между проверками; таймер срабатывает на виртуальной 2-й секунде,
    то есть раньше предельных 3 секунд.
    """
    root = make_library(tmp_path)

    class FakeClock:
        now = 0.0

        @staticmethod
        def sleep(seconds: float) -> None:
            FakeClock.now += seconds

    watcher = LibraryWatcher(root, interval=POLL_INTERVAL_SEC, sleep=FakeClock.sleep)
    watcher.poll()  # состояние снято до правки
    (root / "groups" / "main.yaml").write_bytes(BASE.format("Внешняя правка").encode("utf-8"))
    detected_at: list[float] = []
    changes_seen: list[list[FileChange]] = []

    def callback(changes: list[FileChange]) -> None:
        detected_at.append(FakeClock.now)
        changes_seen.append(changes)

    FakeClock.sleep(POLL_INTERVAL_SEC)  # таймер сработал через 2 секунды
    watcher.run_once(callback)
    assert len(detected_at) == 1
    assert detected_at[0] <= 3.0
    assert [change.path for change in changes_seen[0]] == ["groups/main.yaml"]


def test_start_and_stop_real_timer(tmp_path: Path) -> None:
    root = make_library(tmp_path)
    watcher = LibraryWatcher(root, interval=0.05)
    watcher.poll()
    received: list[list[FileChange]] = []
    done = threading.Event()

    def callback(changes: list[FileChange]) -> None:
        received.append(changes)
        done.set()

    watcher.start(callback)
    try:
        time.sleep(0.05)
        (root / "groups" / "main.yaml").write_bytes(BASE.format("По таймеру").encode("utf-8"))
        assert done.wait(2), "таймер не сообщил об изменении"
    finally:
        watcher.stop()
    assert not watcher._thread or not watcher._thread.is_alive()


def test_library_change_model() -> None:
    change = LibraryChange(library="lib-00000000", files=["groups/main.yaml"], data={})
    assert change.kind == "library.changed"
    assert change.model_dump(mode="json", by_alias=True)["kind"] == "library.changed"


def test_loop_survives_step_failure(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Сбой шага не убивает поток наблюдателя навсегда (10.7.5)."""
    root = make_library(tmp_path)
    watcher = LibraryWatcher(root, interval=0.02)
    watcher.poll()
    calls = {"count": 0}
    original_poll = watcher.poll

    def flaky_poll() -> list[FileChange]:
        calls["count"] += 1
        if calls["count"] == 2:
            raise RuntimeError("сбой шага наблюдателя")
        return original_poll()

    monkeypatch.setattr(watcher, "poll", flaky_poll)
    received: list[list[FileChange]] = []
    watcher.start(received.append)
    try:
        deadline = time.monotonic() + 2.0
        while calls["count"] < 4 and time.monotonic() < deadline:
            time.sleep(0.01)
        assert watcher._thread is not None and watcher._thread.is_alive()
        assert calls["count"] >= 4  # шаг после сбоя выполнен
    finally:
        monkeypatch.undo()
        watcher.stop()
