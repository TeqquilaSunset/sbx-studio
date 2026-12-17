"""Команда `serve`: каталог данных от родительского парсера и диагностика падения.

Дефекты из ревью:

- `--data-dir X serve …` молча игнорировал X: подпарсер затирал родительское
  значение своим default, ядро уходило в каталог по умолчанию;
- при невозможности стартовать `serve` возвращал код 1 с пустыми потоками —
  причина оставалась только в logs/app.log (NFR-REL-03).
"""

from __future__ import annotations

import socket
import time
from pathlib import Path

import pytest

from sbx_studio import cli
from sbx_studio.app import lifecycle
from sbx_studio.app.config import AppConfig
from sbx_studio.app.lifecycle import EXIT_ALREADY_RUNNING, EXIT_FAILED
from sbx_studio.platform.instance import InstanceLock


def _capture_serve(monkeypatch: pytest.MonkeyPatch) -> dict[str, AppConfig]:
    captured: dict[str, AppConfig] = {}

    def fake_serve(config: AppConfig, **_kwargs: object) -> int:
        captured["config"] = config
        return 0

    monkeypatch.setattr(lifecycle, "serve", fake_serve)
    return captured


def test_serve_uses_parent_data_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """`--data-dir X serve` создаёт данные в X, а не в каталоге по умолчанию."""
    captured = _capture_serve(monkeypatch)
    assert cli.main(["--data-dir", str(tmp_path), "serve", "--port", "0"]) == 0
    assert captured["config"].data_dir == tmp_path


def test_serve_accepts_data_dir_after_subcommand(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Обе позиции аргумента работают: и до подкоманды, и после."""
    captured = _capture_serve(monkeypatch)
    assert cli.main(["serve", "--data-dir", str(tmp_path), "--port", "0"]) == 0
    assert captured["config"].data_dir == tmp_path


def test_serve_uses_parent_demo_flag(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """`--demo serve` включает демо-режим, а не настоящий (дефект 17.12.2026).

    Значение по умолчанию аргумента `--demo` в подпарсере затирало флаг
    родительского парсера: `sbx-studio --demo serve` молча запускал настоящий
    режим, хотя во встроенной справке флаг описан до подкоманды.
    """
    captured = _capture_serve(monkeypatch)
    assert cli.main(["--demo", "--data-dir", str(tmp_path), "serve", "--port", "0"]) == 0
    assert captured["config"].demo is True


def test_serve_accepts_demo_after_subcommand(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`serve --demo` работает как прежде; без флага — настоящий режим."""
    captured = _capture_serve(monkeypatch)
    assert cli.main(["serve", "--demo", "--data-dir", str(tmp_path), "--port", "0"]) == 0
    assert captured["config"].demo is True
    assert cli.main(["serve", "--data-dir", str(tmp_path), "--port", "0"]) == 0
    assert captured["config"].demo is False


def test_serve_busy_port_reports_failure_on_stderr(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """Занятый порт: код 1 и причина в stderr (NFR-REL-03), а не пустые потоки."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen(1)
    port = int(sock.getsockname()[1])
    try:
        code = cli.main(["serve", "--port", str(port), "--data-dir", str(tmp_path)])
        assert code == EXIT_FAILED
        captured = capsys.readouterr()
        assert captured.out == ""
        assert "failed to start" in captured.err
    finally:
        sock.close()


def test_serve_already_running_reports_on_stderr(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """Занятый одиночный экземпляр: код 3 и сообщение в stderr."""
    lock = InstanceLock(tmp_path)
    assert lock.acquire() is True
    try:
        code = cli.main(["serve", "--data-dir", str(tmp_path)])
        assert code == EXIT_ALREADY_RUNNING
        captured = capsys.readouterr()
        assert "already running" in captured.err
    finally:
        lock.release()


def test_serve_startup_failure_releases_instance(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """Сбой служб на старте: код 1, сокет закрыт, блокировка каталога свободна.

    Дефект из ревью: ожидание незавершающегося serveTask оставлял ядро сиротой —
    со строкой готовности так и не напечатанной, но с блокировкой и портом.
    """
    (tmp_path / "history").mkdir()
    (tmp_path / "history" / "operations.jsonl").mkdir()  # файл истории не читается
    started = time.monotonic()
    code = cli.main(["serve", "--data-dir", str(tmp_path), "--port", "0"])
    assert code == EXIT_FAILED
    assert time.monotonic() - started < 15
    lock = InstanceLock(tmp_path)
    assert lock.acquire() is True
    lock.release()
    assert "failed to start" in capsys.readouterr().err
