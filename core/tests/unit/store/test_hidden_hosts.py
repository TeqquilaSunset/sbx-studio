"""Настройка hiddenHosts: чтение, запись и старый файл без поля."""

from __future__ import annotations

import json
from pathlib import Path

from sbx_studio.store.settings import SettingsStore


def test_hidden_hosts_read_and_written(tmp_path: Path) -> None:
    store = SettingsStore(tmp_path / "settings.json")
    assert store.data.hidden_hosts == []

    store.update(lambda data: setattr(data, "hidden_hosts", ["noise.example", "cdn.example:443"]))

    raw = json.loads(store.path.read_text(encoding="utf-8"))
    assert raw["hiddenHosts"] == ["noise.example", "cdn.example:443"]
    assert SettingsStore(store.path).data.hidden_hosts == ["noise.example", "cdn.example:443"]


def test_old_file_without_hidden_hosts_reads(tmp_path: Path) -> None:
    path = tmp_path / "settings.json"
    path.write_text(json.dumps({"version": 1, "theme": "dark"}), encoding="utf-8")

    data = SettingsStore(path).data

    assert data.theme == "dark"
    assert data.hidden_hosts == []
