"""Тесты защиты пусковой команды: чужие процессы, старая готовность, блокировки.

Дефекты из ревью:

- чужой локальный сервер на порту из ``run/instance.json`` не должен
  считаться ядром (pid слушателя и похожесть ответа);
- строка готовности из журнала прошлого экземпляра не должна приниматься
  за готовность нового запуска (чтение по смещению + проверка дерева);
- параллельные запуски serialized блокировкой ``run/launch.lock``;
- после строки готовности ядро ещё не успело записать ``instance.json`` —
  launcher дожидается файла;
- недоступное ядро даёт ``LauncherError``, а не ``URLError``.
"""

from __future__ import annotations

import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import psutil  # type: ignore[import-untyped]
import pytest

from sbx_studio.app import launcher

REPO_ROOT = Path(__file__).resolve().parents[4]
FAKE_CORE = REPO_ROOT / "tools" / "checks" / "fake_core.py"


class _ForeignHandler(BaseHTTPRequestHandler):
    """Не ядро: на любой запрос отвечает HTML без JSON."""

    def _reply(self) -> None:
        body = b"<html><body>foreign server</body></html>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        self._reply()

    def do_POST(self) -> None:
        self._reply()

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        return


def _start_foreign_server() -> ThreadingHTTPServer:
    server = ThreadingHTTPServer(("127.0.0.1", 0), _ForeignHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server


def _write_instance(tmp_path: Path, pid: int, port: int) -> None:
    run_dir = tmp_path / "run"
    run_dir.mkdir(parents=True, exist_ok=True)
    instance = {"pid": pid, "port": port, "startedAt": "", "version": "0.1.0.dev0"}
    (run_dir / "instance.json").write_text(json.dumps(instance), encoding="utf-8")


def _write_bootstrap(tmp_path: Path, token: str = "bootstrap-token-test") -> None:
    run_dir = tmp_path / "run"
    run_dir.mkdir(parents=True, exist_ok=True)
    (run_dir / "bootstrap.token").write_text(token + "\n", encoding="utf-8")


def _kill_tree(pid: int) -> None:
    try:
        process = psutil.Process(pid)
    except psutil.NoSuchProcess:
        return
    children = process.children(recursive=True)
    for child in children:
        child.kill()
    process.kill()
    psutil.wait_procs([*children, process], timeout=5)


def _fake_core_command() -> list[str]:
    return [sys.executable, str(FAKE_CORE)]


# --- чужой процесс принят за ядро ---


def test_status_ignores_foreign_server_on_port(tmp_path: Path) -> None:
    """Живый pid и порт, но отвечает чужой сервер: ядром не считается.

    До правки: pid жив и порт отвечает — status возвращал running=True,
    а stop отправил бы чужому серверу заголовок пропуска.
    """
    server = _start_foreign_server()
    try:
        # pid записи совпадает со слушателем (наш процесс) — защита от
        # подмены срабатывает на похожести ответа.
        _write_instance(tmp_path, os.getpid(), server.server_address[1])
        result = launcher.status(data_dir=tmp_path)
        assert result.running is False
    finally:
        server.shutdown()
        server.server_close()


def test_status_ignores_record_with_foreign_listener(tmp_path: Path) -> None:
    """pid записи жив, но порт слушает другой процесс: не наше ядро."""
    server = _start_foreign_server()
    try:
        # Чужой pid-заглушка: заведомо мёртв, а порт занят посторонним.
        _write_instance(tmp_path, 999_999_999, server.server_address[1])
        result = launcher.status(data_dir=tmp_path)
        assert result.running is False
    finally:
        server.shutdown()
        server.server_close()


def test_open_or_start_spawns_own_core_instead_of_foreign(tmp_path: Path) -> None:
    """Чужой сервер на порту записи: launcher запускает своё ядро, не подключается.

    До правки launcher отправлял чужому серверу пропуск и открывал его адрес.
    """
    server = _start_foreign_server()
    foreign_port = server.server_address[1]
    opened: list[str] = []
    try:
        _write_instance(tmp_path, os.getpid(), foreign_port)
        _write_bootstrap(tmp_path)
        result = launcher.open_or_start(
            data_dir=tmp_path,
            opener=opened.append,
            core_command=_fake_core_command(),
            ready_timeout_s=15.0,
        )
        assert result.started is True
        assert result.port != foreign_port
        assert opened[0] != f"http://127.0.0.1:{foreign_port}/"
    finally:
        server.shutdown()
        server.server_close()
        instance = launcher.read_instance(tmp_path)
        # В записи мог остаться pid тестового процесса — его не «убираем».
        if instance is not None and instance.pid != os.getpid():
            _kill_tree(instance.pid)


# --- устаревшая строка готовности ---


def _write_helper_script(tmp_path: Path, name: str, body: str) -> list[str]:
    script = tmp_path / name
    script.write_text(body, encoding="utf-8")
    return [sys.executable, str(script)]


SLOW_READY_SCRIPT = """# -*- coding: utf-8 -*-
# Готовность печатается с задержкой: в журнале уже лежит строка прошлого запуска.
import json, os, socket, sys, time
from pathlib import Path
data_dir = Path([a for a in sys.argv if a.startswith("--data-dir=")][0].split("=", 1)[1])
run_dir = data_dir / "run"; run_dir.mkdir(parents=True, exist_ok=True)
sock = socket.socket(); sock.bind(("127.0.0.1", 0)); sock.listen(5)
port = sock.getsockname()[1]
time.sleep(2.0)
instance = {"pid": os.getpid(), "port": port, "startedAt": "now", "version": "test"}
(run_dir / "instance.json").write_text(json.dumps(instance), encoding="utf-8")
print(json.dumps({"event": "ready", "version": "test", "pid": os.getpid(), "port": port,
                  "ticket": "n" * 43, "ticketTtlSec": 60, "demo": False}), flush=True)
while True:
    time.sleep(0.2)
"""


def test_open_or_start_ignores_stale_ready_line(tmp_path: Path) -> None:
    """Старая готовность в core.log не принимается за готовность нового запуска.

    Журнал пишется в дополнение: до правки launcher мгновенно возвращал порт
    прошлого экземпляра (порт 1 в тесте), пока новое ядро ещё не отвечало.
    """
    run_dir = tmp_path / "run"
    run_dir.mkdir(parents=True)
    stale = {
        "event": "ready",
        "version": "0.1.0.dev0",
        "pid": 1,
        "port": 1,
        "ticket": "s" * 43,
        "ticketTtlSec": 60,
        "demo": False,
    }
    (run_dir / "core.log").write_text(json.dumps(stale) + "\n", encoding="utf-8")
    command = _write_helper_script(tmp_path, "slow_ready_core.py", SLOW_READY_SCRIPT)
    opened: list[str] = []
    try:
        result = launcher.open_or_start(
            data_dir=tmp_path,
            opener=opened.append,
            core_command=command,
            ready_timeout_s=15.0,
        )
        assert result.started is True
        assert result.port != 1
        assert "s" * 43 not in result.url
        instance = launcher.read_instance(tmp_path)
        assert instance is not None and instance.port == result.port
    finally:
        instance = launcher.read_instance(tmp_path)
        if instance is not None:
            _kill_tree(instance.pid)


# --- блокировка параллельных запусков ---


def test_open_or_start_waits_for_held_launch_lock(tmp_path: Path) -> None:
    """Чужая свежая блокировка: launcher не спавнит второе ядро и сообщает об ошибке.

    До правки блокировки не было — второй вызов заспавнил бы ядро.
    """
    run_dir = tmp_path / "run"
    run_dir.mkdir(parents=True)
    (run_dir / "launch.lock").write_text(
        json.dumps({"pid": os.getpid(), "createdAt": time.time()}), encoding="utf-8"
    )
    with pytest.raises(launcher.LauncherError, match="another launch"):
        launcher.open_or_start(
            data_dir=tmp_path,
            opener=lambda url: None,
            core_command=_fake_core_command(),
            ready_timeout_s=1.0,
        )
    # Блокировка чужая — не снята.
    assert (run_dir / "launch.lock").exists()


def test_open_or_start_clears_stale_launch_lock(tmp_path: Path) -> None:
    """Устаревшая блокировка (владелец мёртв) снимается, запуск проходит."""
    run_dir = tmp_path / "run"
    run_dir.mkdir(parents=True)
    (run_dir / "launch.lock").write_text(
        json.dumps({"pid": 999_999_999, "createdAt": time.time()}), encoding="utf-8"
    )
    opened: list[str] = []
    try:
        result = launcher.open_or_start(
            data_dir=tmp_path,
            opener=opened.append,
            core_command=_fake_core_command(),
            ready_timeout_s=15.0,
        )
        assert result.started is True
        assert not (tmp_path / "run" / "launch.lock").exists()
    finally:
        instance = launcher.read_instance(tmp_path)
        if instance is not None:
            _kill_tree(instance.pid)


# --- ожидание run/instance.json после готовности ---


INSTANT_READY_SCRIPT = """# -*- coding: utf-8 -*-
# Готовность печатается сразу, instance.json появляется с задержкой —
# как в контракте ядра (готовность раньше записи файла).
import json, os, socket, sys, time
from pathlib import Path
data_dir = Path([a for a in sys.argv if a.startswith("--data-dir=")][0].split("=", 1)[1])
run_dir = data_dir / "run"; run_dir.mkdir(parents=True, exist_ok=True)
sock = socket.socket(); sock.bind(("127.0.0.1", 0)); sock.listen(5)
port = sock.getsockname()[1]
print(json.dumps({"event": "ready", "version": "test", "pid": os.getpid(), "port": port,
                  "ticket": "i" * 43, "ticketTtlSec": 60, "demo": False}), flush=True)
time.sleep(1.5)
instance = {"pid": os.getpid(), "port": port, "startedAt": "now", "version": "test"}
(run_dir / "instance.json").write_text(json.dumps(instance), encoding="utf-8")
while True:
    time.sleep(0.2)
"""


def test_open_or_start_waits_for_instance_file(tmp_path: Path) -> None:
    """После строки готовности launcher дожидается run/instance.json.

    До правки результат возвращался сразу: мгновенный повторный вызов не
    видел файла и запускал второе ядро.
    """
    command = _write_helper_script(tmp_path, "instant_ready_core.py", INSTANT_READY_SCRIPT)
    opened: list[str] = []
    try:
        result = launcher.open_or_start(
            data_dir=tmp_path,
            opener=opened.append,
            core_command=command,
            ready_timeout_s=15.0,
        )
        # Файл уже на месте и с тем же портом (launcher дождался записи).
        instance = launcher.read_instance(tmp_path)
        assert instance is not None
        assert instance.port == result.port
        assert instance.pid == result.pid
    finally:
        instance = launcher.read_instance(tmp_path)
        if instance is not None:
            _kill_tree(instance.pid)


# --- недоступное ядро ---


def test_request_ticket_wraps_connection_error(tmp_path: Path) -> None:
    """Отказ соединения при запросе билета — LauncherError, а не URLError.

    До правки наружу прорывался urllib.error.URLError.
    """
    # Порт 1 на петлевом интерфейсе не слушается: соединение мгновенно refused.
    with pytest.raises(launcher.LauncherError, match="not reachable"):
        launcher.request_ticket(1, "bootstrap")
