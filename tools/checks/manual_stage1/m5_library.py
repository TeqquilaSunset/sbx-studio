# -*- coding: utf-8 -*-
"""M-5: внешние правки подхватываются; правки приложения читаются редактором (9.3.5).

На работающем ядре (демо-режим):

а) файл группы меняется «внешним редактором» (дозапись комментария и смена
   хоста прямо в файле) — по WebSocket `/api/v1/events` приходит событие
   ``library.changed``, повторное чтение документа через API даёт новый хеш,
   совпадающий с хешем из события;

б) документ сохраняется через API (``PUT /api/v1/network/groups/{id}`` с
   ``baseHash`` и ``document``, изменено одно поле) — файл на диске читается,
   комментарии шапки и остальные узлы не тронуты (сравнение байтов до/после).

Запуск из корня репозитория:

    uv run --project core python tools/checks/manual_stage1/m5_library.py \
        <временный каталог данных>

Ядро запускается и останавливается самим скриптом; билеты и cookie в вывод
не попадают.
"""

from __future__ import annotations

import asyncio
import json
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

import websockets  # из зависимостей ядра (uvicorn[websockets])

REPO_ROOT = Path(__file__).resolve().parents[3]
REPO_CORE = REPO_ROOT / "core"


def header_of(headers: dict[str, str], name: str) -> str:
    """Заголовок без учёта регистра: сервер отдаёт set-cookie в нижнем регистре."""
    for key, value in headers.items():
        if key.lower() == name.lower():
            return value
    return ""


def http_json(url: str, *, method: str = "GET", data: bytes | None = None,
              headers: dict[str, str] | None = None, timeout: float = 10.0
              ) -> tuple[int, dict | list, dict[str, str]]:
    request = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=timeout) as response:
            raw = response.read()
            payload = json.loads(raw) if raw else {}
            return response.status, payload, dict(response.headers)
    except urllib.error.HTTPError as error:
        body = error.read()
        try:
            payload = json.loads(body)
        except ValueError:
            payload = {"raw": body.decode("utf-8", errors="replace")}
        return error.code, payload, dict(error.headers)


def start_core(data_dir: Path) -> tuple[subprocess.Popen[bytes], int, str]:
    """Запускает ядро; возвращает процесс, порт и cookie сеанса."""
    proc = subprocess.Popen(
        ["uv", "run", "sbx-studio", "serve", "--demo",
         "--data-dir", str(data_dir), "--port", "0"],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd=REPO_CORE,
    )
    deadline = time.monotonic() + 60.0
    ready: dict[str, object] = {}
    while time.monotonic() < deadline:
        line = proc.stdout.readline()
        if not line:
            if proc.poll() is not None:
                err = proc.stderr.read().decode("utf-8", errors="replace")
                raise RuntimeError(f"core exited: {err[-400:]}")
            continue
        text = line.decode("utf-8", errors="replace").strip()
        if text.startswith("{") and '"ready"' in text:
            ready = json.loads(text)
            break
    if not ready:
        raise RuntimeError("ready line did not arrive")
    port = int(ready["port"])
    ticket = str(ready["ticket"])
    code, _, headers = http_json(
        f"http://127.0.0.1:{port}/api/v1/auth/session",
        method="POST",
        data=json.dumps({"ticket": ticket}).encode(),
        headers={"Content-Type": "application/json", "X-Sbx-Studio": "1"},
    )
    if code != 204:
        raise RuntimeError(f"ticket exchange failed: {code}")
    cookie = header_of(headers, "Set-Cookie").split(";", 1)[0]
    return proc, port, cookie


def stop_core(proc: subprocess.Popen[bytes], data_dir: Path) -> None:
    subprocess.run(
        ["uv", "run", "sbx-studio", "stop", "--data-dir", str(data_dir)],
        cwd=REPO_CORE, capture_output=True, timeout=30.0, check=False,
    )
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()


async def wait_library_changed(ws_url: str, headers: dict[str, str],
                               timeout_s: float) -> tuple[float | None, str | None]:
    """Ждёт первого события library.changed; возвращает (момент, данные)."""
    try:
        async with websockets.connect(ws_url, additional_headers=headers,
                                      open_timeout=10, close_timeout=5) as ws:
            deadline = time.monotonic() + timeout_s
            while True:
                left = deadline - time.monotonic()
                if left <= 0:
                    return None, None
                raw = await asyncio.wait_for(ws.recv(), timeout=left)
                message = json.loads(raw)
                if message.get("kind") == "library.changed":
                    return time.time(), json.dumps(message.get("data", {}), ensure_ascii=False)
    except (TimeoutError, asyncio.TimeoutError, OSError):
        return None, None


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    data_dir = Path(sys.argv[1]).resolve()
    if data_dir.exists():
        # Остатки прошлого прогона не сносить силой: файлы может держать живое
        # ядро. Используем свежий подкаталог с номером.
        index = 1
        while (data_dir.parent / f"{data_dir.name}-{index}").exists():
            index += 1
        data_dir = data_dir.parent / f"{data_dir.name}-{index}"
    data_dir.mkdir(parents=True, exist_ok=True)
    results: list[str] = []
    failures: list[str] = []
    proc, port, cookie = start_core(data_dir)
    base = f"http://127.0.0.1:{port}/api/v1"
    auth = {"Cookie": cookie, "X-Sbx-Studio": "1"}
    try:
        code, groups, _ = http_json(f"{base}/network/groups", headers=auth)
        if code != 200 or not isinstance(groups, list):
            raise RuntimeError(f"group list failed: {code}")
        results.append(f"список групп: {len(groups)} шт.")

        group_id = "pypi"
        code, envelope, _ = http_json(f"{base}/network/groups/{group_id}", headers=auth)
        if code != 200:
            raise RuntimeError(f"group read failed: {code}")
        old_hash = envelope["hash"]
        results.append(f"чтение группы {group_id}: хеш {old_hash[:12]}…")

        # (а) Внешняя правка: дозапись комментария и смена хоста прямо в файле
        file_path = data_dir / "demo-library" / "groups" / f"{group_id}.yaml"
        before_bytes = file_path.read_bytes()
        edited = before_bytes.replace(b"- pypi.demo:443", b"- pypi.example.org:443")
        edited += "# правка внешним редактором (M-5)\n".encode("utf-8")
        file_path.write_bytes(edited)
        edit_wall = time.time()
        results.append("внешняя правка записана: хост заменён, комментарий дописан")

        arrived_at, event_data = asyncio.run(
            wait_library_changed(
                f"ws://127.0.0.1:{port}/api/v1/events",
                {"Cookie": cookie},
                timeout_s=15.0,
            )
        )
        if arrived_at is None:
            failures.append("событие library.changed не пришло за 15 с")
            results.append("СОБЫТИЕ library.changed НЕ ПРИШЛО за 15 с")
        else:
            delay = arrived_at - edit_wall
            results.append(f"событие library.changed пришло через {delay:.2f} с после правки")
            results.append(f"данные события: {event_data}")

        code, envelope2, _ = http_json(f"{base}/network/groups/{group_id}", headers=auth)
        new_hash = envelope2["hash"]
        changed = new_hash != old_hash
        event_hash_ok = (
            event_data is not None and new_hash in event_data
        ) or arrived_at is None
        results.append(
            f"повторное чтение: хеш {'изменился' if changed else 'НЕ изменился'} "
            f"({new_hash[:12]}…), совпадает с событием={event_hash_ok}"
        )
        if not changed:
            failures.append("хеш документа не изменился после внешней правки")
        results.append(f"hosts после внешней правки: {envelope2['document'].get('hosts')}")

        # (б) Сохранение через API: меняется одно поле (title)
        doc = envelope2["document"]
        doc["title"] = str(doc.get("title", "")) + " (правка приложения)"
        code, saved, _ = http_json(
            f"{base}/network/groups/{group_id}",
            method="PUT",
            data=json.dumps({"document": doc, "baseHash": new_hash}).encode(),
            headers={**auth, "Content-Type": "application/json"},
        )
        if code != 200:
            body = json.dumps(saved, ensure_ascii=False)[:300]
            failures.append(f"сохранение через API не удалось: {code} {body}")
            results.append(f"СОХРАНЕНИЕ ЧЕРЕЗ API НЕ УДАЛОСЬ: {code} {body}")
        else:
            results.append(f"сохранение через API: код {code}, хеш {saved['hash'][:12]}…")
            after_bytes = file_path.read_bytes()
            after_text = after_bytes.decode("utf-8")
            header_line = before_bytes.decode("utf-8").splitlines()[0]
            header_ok = header_line in after_text.splitlines()
            comment_ok = "# правка внешним редактором (M-5)" in after_text
            other_host_ok = "*.pypi.demo:443" in after_text
            title_ok = "(правка приложения)" in after_text
            old_bytes_gone = b"pypi.example.org:443" in after_bytes
            results.append(
                "файл после сохранения: шапка на месте=" + str(header_ok)
                + f", внешний комментарий сохранён={comment_ok}"
                + f", второй хост не тронут={other_host_ok}"
                + f", внешняя правка не потеряна={old_bytes_gone}"
                + f", изменённое поле записано={title_ok}"
            )
            for name, ok in (("шапка", header_ok), ("комментарий", comment_ok),
                             ("второй хост", other_host_ok), ("внешняя правка", old_bytes_gone),
                             ("поле title", title_ok)):
                if not ok:
                    failures.append(f"после сохранения потеряно: {name}")
            code, envelope3, _ = http_json(f"{base}/network/groups/{group_id}", headers=auth)
            disk_readable = "\u0414\u0415\u041c\u041e" in after_text
            results.append(
                f"файл на диске читается как текст с комментариями: {disk_readable}, "
                f"хеш по API совпадает с сохранённым={envelope3['hash'] == saved['hash']}"
            )
            if envelope3["hash"] != saved["hash"]:
                failures.append("хеш по API не совпал с сохранённым")
    finally:
        stop_core(proc, data_dir)

    leftovers = subprocess.run(
        ["powershell", "-NoProfile", "-Command",
         "$probe = '" + str(data_dir).replace("'", "''") + "';"
         "Get-CimInstance Win32_Process -Filter \"Name='python.exe' or Name='uv.exe' "
         "or Name='sbx-studio.exe' or Name='sbx-studio-core.exe'\" | "
         "Where-Object { $_.CommandLine -like \"*$probe*\" } | Measure-Object | "
         "Select-Object -ExpandProperty Count"],
        capture_output=True, text=True, check=False,
    ).stdout.strip()
    print("=== M-5: внешние правки и сохранение через API ===")
    for row in results:
        print(row)
    print(f"процессов ядра с этим каталогом данных после остановки: {leftovers}")
    if leftovers not in ("0", ""):
        failures.append("остались процессы")
    if failures:
        print("ИТОГ: не работает — " + "; ".join(failures))
        return 1
    print("ИТОГ: работает")
    return 0


if __name__ == "__main__":
    sys.exit(main())
