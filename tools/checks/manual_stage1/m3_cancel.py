# -*- coding: utf-8 -*-
"""M-3: отмена настоящего длинного вызова на демо-песочнице (9.3.5, 10.5.3, 10.6.6).

Проверяется настоящий ``ProcessRunner`` и ``SbxClient`` против настоящего
``sbx`` v0.56.0. Временные песочницы ``sbxstudio-probe-m3`` и
``sbxstudio-probe-m3b`` создаются и удаляются этим сценарием; остальные
песочницы (``dotnet10``, ``sbx-kit-builder``), шаблоны и ключи не трогаются.

А. Три прогона долгого вызова с потоком вывода:
   ``sbx exec sbxstudio-probe-m3 -- sh -c "while true; do echo tick; sleep 1; done"``
   через ``runner.start(..., on_output=...)``. Ждём не меньше трёх строк
   ``tick``, ещё 5 с, затем ``handle.cancel()`` и ``handle.wait()``.
   Сразу после отмены и через 30 с: исчезли ли процесс CLI и его потомки,
   вернулось ли число потоков Python, живёт ли команда внутри песочницы
   (``pgrep -af sleep``), состояние песочницы (``inspect``/``ls``), жив ли
   демон (``daemon status``). Хвост ``daemon logs -n 60`` сохраняется.

Б. Два прогона отмены ``sbx create --name sbxstudio-probe-m3b ...`` через
   3 с: появилась ли песочница в ``sbx ls`` сразу и через 30 с и в каком она
   состоянии.

Полный вывод команд пишется в журнал во временном каталоге:
``tempfile.gettempdir()/sbxlab-m3/m3_<дата>.log`` (личные пути заменяются
на ``C:\\Users\\User``). В репозиторий попадают только скрипт и документы.

Запуск из корня рабочего дерева:

    uv run --project core python -u tools/checks/manual_stage1/m3_cancel.py
"""

from __future__ import annotations

import json
import re
import shutil
import sys
import tempfile
import threading
import time
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

import psutil

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "core"))

from sbx_studio.platform.processes import ProcessRunner  # noqa: E402
from sbx_studio.sbx.client import SbxClient  # noqa: E402

PROBE_NAME = "sbxstudio-probe-m3"
PROBE_NAME_B = "sbxstudio-probe-m3b"
A_RUNS = 3
TICKS_NEEDED = 3
TICKS_TIMEOUT_S = 30.0
WAIT_AFTER_TICKS_S = 5.0
B_RUNS = 2
B_CANCEL_AFTER_S = 3.0
OBSERVE_AFTER_CANCEL_S = 30.0
TEARDOWN_LIMIT_S = 5.0

LONG_COMMAND = ["sh", "-c", "while true; do echo tick; sleep 1; done"]
# Синтетический образ synth (4 965 Б) не является rootfs песочницы (CH-21);
# меньше этого порога — не настоящий образ.
MIN_TEMPLATE_BYTES = 10_000_000

_USER_PATH_RE = re.compile(r"([A-Za-z]):(\\+|/)Users(\\+|/)([^\\/\"'\s:]+)")
_MSYS_PATH_RE = re.compile(r"/([A-Za-z])/Users/[^/\"'\s:]+")


def sanitize(text: str) -> str:
    """Заменяет личные пути вида C:\\Users\\<имя> на C:\\Users\\User."""
    text = _USER_PATH_RE.sub(
        lambda m: f"{m.group(1)}:{m.group(2)}Users{m.group(3)}User", text
    )
    text = _MSYS_PATH_RE.sub(lambda m: f"/{m.group(1)}/Users/User", text)
    return text


class Journal:
    """Пишет строки во временный журнал; в консоль — по флагу."""

    def __init__(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        self._fh = path.open("a", encoding="utf-8")
        self._lock = threading.Lock()

    def record(self, text: str = "", *, echo: bool = True) -> None:
        clean = sanitize(text)
        with self._lock:
            self._fh.write(clean + "\n")
            self._fh.flush()
            if echo:
                print(clean, flush=True)

    def close(self) -> None:
        self._fh.close()


@dataclass
class Captured:
    exit_code: int | None
    stdout: str
    stderr: str
    elapsed_s: float
    cancelled: bool = False
    timed_out: bool = False


def run_capture(
    runner: ProcessRunner,
    journal: Journal,
    label: str,
    args: list[str],
    *,
    timeout: float = 60.0,
    show: str = "summary",
) -> Captured:
    """Запускает команду через ProcessRunner; полный вывод — в журнал."""
    started = time.monotonic()
    result = runner.run(args, timeout=timeout)
    elapsed = time.monotonic() - started
    echo = show != "quiet"
    journal.record(f"$ {label}: {' '.join(args)}", echo=echo)
    journal.record(
        f"  exit={result.exit_code} elapsed={elapsed:.2f}s "
        f"cancelled={result.cancelled} timed_out={result.timed_out}",
        echo=echo,
    )
    if result.stdout:
        journal.record("  --- stdout ---\n" + result.stdout, echo=show == "full")
    if result.stderr:
        journal.record("  --- stderr ---\n" + result.stderr, echo=show == "full")
    return Captured(
        exit_code=result.exit_code,
        stdout=result.stdout,
        stderr=result.stderr,
        elapsed_s=elapsed,
        cancelled=result.cancelled,
        timed_out=result.timed_out,
    )


def sandboxes_text(sandboxes: list[Any]) -> str:
    if not sandboxes:
        return "нет"
    return ", ".join(f"{s.name}({s.status})" for s in sandboxes)


def client_list_sandboxes(
    client: SbxClient, journal: Journal, label: str
) -> list[Any]:
    lines: list[str] = []
    started = time.monotonic()
    sandboxes = client.list_sandboxes(
        on_output=lambda stream, text: lines.append(f"[{stream}] {text}")
    )
    elapsed = time.monotonic() - started
    journal.record(f"$ {label}: sbx ls --format json (SbxClient)", echo=False)
    journal.record(f"  exit=0 elapsed={elapsed:.2f}s", echo=False)
    if lines:
        journal.record("  --- output ---\n" + "\n".join(lines), echo=False)
    return sandboxes


def client_inspect(
    client: SbxClient, journal: Journal, name: str, label: str
) -> Any:
    lines: list[str] = []
    started = time.monotonic()
    info = client.inspect(
        name, on_output=lambda stream, text: lines.append(f"[{stream}] {text}")
    )
    elapsed = time.monotonic() - started
    journal.record(f"$ {label}: sbx inspect {name} --format json (SbxClient)", echo=False)
    journal.record(f"  exit=0 elapsed={elapsed:.2f}s", echo=False)
    if lines:
        journal.record("  --- output ---\n" + "\n".join(lines), echo=False)
    return info


def list_sbx_processes() -> list[tuple[int, str]]:
    """Процессы sbx.exe на хосте: (pid, командная строка)."""
    found: list[tuple[int, str]] = []
    for proc in psutil.process_iter(["pid", "name"]):
        try:
            name = proc.info.get("name") or ""
            if name.lower() != "sbx.exe":
                continue
            try:
                cmdline = " ".join(proc.cmdline())
            except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
                cmdline = ""
            found.append((proc.pid, cmdline))
        except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
            continue
    return sorted(found)


def stable_sbx_processes(timeout: float = 3.0) -> list[tuple[int, str]]:
    """Устойчивый снимок процессов sbx.exe: два одинаковых замера подряд."""
    deadline = time.monotonic() + timeout
    previous = list_sbx_processes()
    while time.monotonic() < deadline:
        time.sleep(0.5)
        current = list_sbx_processes()
        if current == previous:
            return current
        previous = current
    return previous


def matching_sbx_processes(needles: list[str]) -> list[tuple[int, str]]:
    matches: list[tuple[int, str]] = []
    for pid, cmdline in list_sbx_processes():
        lower = cmdline.lower()
        if any(needle.lower() in lower for needle in needles):
            matches.append((pid, cmdline))
    return matches


@dataclass
class ProcessIdentity:
    pid: int
    create_time: float | None
    cmdline: str = ""


def identify(pid: int) -> ProcessIdentity:
    try:
        proc = psutil.Process(pid)
        return ProcessIdentity(pid, proc.create_time(), " ".join(proc.cmdline()))
    except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess, OSError):
        return ProcessIdentity(pid, None, "")


def still_alive(ident: ProcessIdentity) -> bool:
    try:
        proc = psutil.Process(ident.pid)
        if not proc.is_running() or proc.status() == psutil.STATUS_ZOMBIE:
            return False
        if ident.create_time is not None:
            return abs(proc.create_time() - ident.create_time) < 0.01
        return True
    except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess, OSError):
        return False


def child_identities(pid: int) -> list[ProcessIdentity]:
    children: list[ProcessIdentity] = []
    try:
        parent = psutil.Process(pid)
        for child in parent.children(recursive=True):
            try:
                children.append(
                    ProcessIdentity(
                        child.pid, child.create_time(), " ".join(child.cmdline())
                    )
                )
            except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
                continue
    except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess, OSError):
        pass
    return children


def wait_threads(baseline: int, timeout: float = 2.0) -> tuple[int, float]:
    started = time.monotonic()
    while True:
        count = threading.active_count()
        elapsed = time.monotonic() - started
        if count == baseline or elapsed >= timeout:
            return count, elapsed
        time.sleep(0.05)


def thread_names() -> list[str]:
    return [thread.name for thread in threading.enumerate()]


class OutputCollector:
    """Копит строки вывода вызова и отмечает время прихода tick."""

    def __init__(self, started: float) -> None:
        self.started = started
        self.lines: list[tuple[float, str, str]] = []
        self.tick_times: list[float] = []
        self._lock = threading.Lock()
        self._ticks_ready = threading.Event()

    def on_output(self, stream: str, text: str) -> None:
        elapsed = time.monotonic() - self.started
        with self._lock:
            self.lines.append((elapsed, stream, text))
            if stream == "stdout" and text.strip() == "tick":
                self.tick_times.append(elapsed)
                if len(self.tick_times) >= TICKS_NEEDED:
                    self._ticks_ready.set()

    def wait_ticks(self, timeout: float) -> bool:
        return self._ticks_ready.wait(timeout=timeout)

    def tick_count(self) -> int:
        with self._lock:
            return len(self.tick_times)

    def dump(self, journal: Journal) -> None:
        with self._lock:
            text = "\n".join(
                f"[{elapsed:6.2f}s {stream}] {line}"
                for elapsed, stream, line in self.lines
            )
        journal.record("  --- полный вывод вызова ---\n" + text, echo=False)

    def tail(self, count: int = 8) -> list[str]:
        with self._lock:
            return [
                f"[{elapsed:6.2f}s {stream}] {line}"
                for elapsed, stream, line in self.lines[-count:]
            ]


def select_template(
    runner: ProcessRunner, journal: Journal, sbx_path: str
) -> str | None:
    """Наименьший подходящий локальный шаблон из sbx template ls."""
    cap = run_capture(
        runner,
        journal,
        "выбор шаблона",
        [sbx_path, "template", "ls", "--format", "json"],
        timeout=60.0,
        show="quiet",
    )
    if cap.exit_code != 0:
        journal.record(f"template ls вернул exit={cap.exit_code}: {cap.stderr.strip()[:200]}")
        return None
    try:
        items = json.loads(cap.stdout)
    except ValueError as exc:
        journal.record(f"template ls: не разобран JSON: {exc}")
        return None
    candidates: list[dict[str, Any]] = []
    for item in items if isinstance(items, list) else []:
        if not isinstance(item, dict):
            continue
        size = int(item.get("size") or 0)
        repository = str(item.get("repository") or "")
        tag = str(item.get("tag") or "")
        digest = str(item.get("digest") or item.get("id") or "")
        if not repository or not tag:
            continue
        # Синтетический образ и мелкие заглушки не годятся как rootfs.
        if "synth" in repository or size < MIN_TEMPLATE_BYTES:
            continue
        candidates.append(
            {"ref": f"{repository}:{tag}", "size": size, "digest": digest}
        )
    candidates.sort(key=lambda c: (c["size"], c["ref"]))
    seen_digests: set[str] = set()
    for candidate in candidates:
        digest = candidate["digest"]
        if digest and digest in seen_digests:
            continue
        if digest:
            seen_digests.add(digest)
        journal.record(
            f"выбран локальный шаблон: {candidate['ref']} "
            f"({candidate['size'] / 1024 / 1024:.1f} МБ)"
        )
        return str(candidate["ref"])
    journal.record("подходящий локальный шаблон не найден — создание без шаблона")
    return None


def sandbox_snapshot(
    client: SbxClient,
    journal: Journal,
    name: str,
    label: str,
    *,
    inspect_if_present: bool = True,
) -> dict[str, Any]:
    """Снимок ls (+ inspect): есть ли песочница, статус и state."""
    snapshot: dict[str, Any] = {
        "present": False,
        "status": None,
        "state": None,
        "sessions": None,
        "error": None,
    }
    try:
        sandboxes = client_list_sandboxes(client, journal, f"{label}: ls")
        found = next((s for s in sandboxes if s.name == name), None)
        snapshot["present"] = found is not None
        snapshot["status"] = found.status if found is not None else None
        snapshot["all"] = [(s.name, s.status) for s in sandboxes]
        journal.record(f"  {label}: ls: {sandboxes_text(sandboxes)}")
    except Exception as exc:  # noqa: BLE001 — наблюдение не должно ронять проверку
        snapshot["error"] = f"{type(exc).__name__}: {exc}"
        journal.record(f"  {label}: ls не удался: {snapshot['error']}")
        return snapshot
    if snapshot["present"] and inspect_if_present:
        try:
            info = client_inspect(client, journal, name, f"{label}: inspect")
            snapshot["state"] = info.state
            snapshot["sessions"] = info.sessions
            journal.record(
                f"  {label}: inspect: state={info.state}, sessions={info.sessions}"
            )
        except Exception as exc:  # noqa: BLE001
            snapshot["error"] = f"{type(exc).__name__}: {exc}"
            journal.record(f"  {label}: inspect не удался: {snapshot['error']}")
    return snapshot


def pgrep_sleep(
    runner: ProcessRunner,
    journal: Journal,
    sbx_path: str,
    name: str,
    label: str,
) -> dict[str, Any]:
    cap = run_capture(
        runner,
        journal,
        f"{label}: pgrep",
        [sbx_path, "exec", name, "--", "pgrep", "-af", "sleep"],
        timeout=30.0,
        show="quiet",
    )
    lines = [line for line in cap.stdout.splitlines() if line.strip()]
    our_lines = [
        line
        for line in lines
        if ("while true" in line.lower() or "sleep 1" in line.lower())
        and "sleep infinity" not in line.lower()
    ]
    journal.record(
        f"  {label}: pgrep -af sleep exit={cap.exit_code}, строк {len(lines)}: {lines}"
    )
    journal.record(f"  {label}: команда while true жива: {bool(our_lines)}")
    return {
        "exit": cap.exit_code,
        "lines": lines,
        "our_lines": our_lines,
        "our_alive": bool(our_lines),
    }


def daemon_status(
    runner: ProcessRunner, journal: Journal, sbx_path: str, label: str
) -> dict[str, Any]:
    cap = run_capture(
        runner,
        journal,
        f"{label}: daemon status",
        [sbx_path, "daemon", "status"],
        timeout=30.0,
        show="quiet",
    )
    first = next((line.strip() for line in cap.stdout.splitlines() if line.strip()), "")
    journal.record(f"  {label}: daemon status exit={cap.exit_code}: {first}")
    return {
        "exit": cap.exit_code,
        "stdout": cap.stdout,
        "running": "running" in cap.stdout.lower(),
    }


def daemon_tail(
    runner: ProcessRunner,
    journal: Journal,
    sbx_path: str,
    label: str,
    needles: list[str],
) -> dict[str, Any]:
    cap = run_capture(
        runner,
        journal,
        f"{label}: daemon logs -n 60",
        [sbx_path, "daemon", "logs", "-n", "60"],
        timeout=30.0,
        show="quiet",
    )
    lines = cap.stdout.splitlines()
    interesting: list[str] = []
    for line in lines:
        lower = line.lower()
        if (
            any(needle in line for needle in needles)
            or "canceled" in lower
            or "cancelled" in lower
            or ("error" in lower and ("exec" in lower or "session" in lower or "sandbox" in lower))
        ):
            interesting.append(line)
    journal.record(
        f"  {label}: daemon logs: всего {len(lines)} строк, "
        f"относящихся к пробе/отмене: {len(interesting)}"
    )
    for line in interesting[-12:]:
        journal.record("    " + line)
    return {"raw": cap.stdout, "interesting": interesting}


def observe_main(
    runner: ProcessRunner,
    client: SbxClient,
    sbx_path: str,
    journal: Journal,
    label: str,
    probe_name: str,
    cli_ident: ProcessIdentity,
    children_before: list[ProcessIdentity],
    threads_baseline: int,
) -> dict[str, Any]:
    """Снимок после отмены: процессы хоста, потоки, pgrep, состояние, демон."""
    observation: dict[str, Any] = {}
    cli_alive = still_alive(cli_ident)
    children_alive = [child for child in children_before if still_alive(child)]
    matches = matching_sbx_processes([probe_name, "while true"])
    sbx_procs = list_sbx_processes()
    observation["cli_alive"] = cli_alive
    observation["children_alive"] = [
        (child.pid, child.cmdline[:80]) for child in children_alive
    ]
    observation["matching_sbx"] = matches
    observation["sbx_count"] = len(sbx_procs)
    journal.record(
        f"  {label}: процесс CLI PID {cli_ident.pid} жив={cli_alive}; "
        f"потомков до отмены {len(children_before)}, живых {len(children_alive)}; "
        f"sbx.exe с пробой/while true: {matches or 'нет'}; всего sbx.exe: {len(sbx_procs)}"
    )

    immediate_threads = threading.active_count()
    settled_threads, waited = wait_threads(threads_baseline)
    observation["threads_immediate"] = immediate_threads
    observation["threads_settled"] = settled_threads
    observation["threads_wait_s"] = waited
    journal.record(
        f"  {label}: потоков Python сразу {immediate_threads}, "
        f"через {waited:.2f} с {settled_threads} (исходное {threads_baseline})"
    )
    if settled_threads != threads_baseline:
        journal.record(f"  {label}: потоки: {thread_names()}")

    # Состояние читаем до pgrep: sbx exec запускает остановленную песочницу.
    before_exec = sandbox_snapshot(client, journal, probe_name, f"{label}: состояние до pgrep")
    observation["snapshot_before_exec"] = before_exec
    journal.record(
        f"  {label}: состояние до pgrep: present={before_exec['present']}, "
        f"status={before_exec['status']}, state={before_exec['state']}"
    )

    grep = pgrep_sleep(runner, journal, sbx_path, probe_name, label)
    observation["pgrep"] = grep

    if before_exec["present"] and before_exec["state"] != "running":
        after_exec = sandbox_snapshot(
            client, journal, probe_name, f"{label}: состояние после pgrep"
        )
        observation["snapshot_after_exec"] = after_exec
        journal.record(
            f"  {label}: состояние после pgrep: status={after_exec['status']}, "
            f"state={after_exec['state']}"
        )

    daemon = daemon_status(runner, journal, sbx_path, label)
    observation["daemon"] = daemon
    return observation


def kill_inside_loop(
    runner: ProcessRunner,
    sbx_path: str,
    journal: Journal,
    label: str,
    probe_name: str,
) -> dict[str, Any]:
    cap = run_capture(
        runner,
        journal,
        f"{label}: pkill",
        [sbx_path, "exec", probe_name, "--", "pkill", "-f", "while true"],
        timeout=30.0,
        show="quiet",
    )
    time.sleep(1.0)
    grep = pgrep_sleep(runner, journal, sbx_path, probe_name, f"{label}: после pkill")
    journal.record(
        f"  {label}: pkill exit={cap.exit_code}; while true жива после pkill: "
        f"{grep['our_alive']}"
    )
    return {"exit": cap.exit_code, "grep": grep}


def run_variant_a(
    index: int,
    runner: ProcessRunner,
    client: SbxClient,
    sbx_path: str,
    journal: Journal,
    threads_baseline: int,
) -> dict[str, Any]:
    label = f"A-{index}"
    args = [sbx_path, "exec", PROBE_NAME, "--", *LONG_COMMAND]
    journal.record(f"--- {label}: старт: {' '.join(args)}")
    started = time.monotonic()
    collector = OutputCollector(started)
    handle = runner.start(args, on_output=collector.on_output)
    cli_ident = identify(handle.pid)

    ticks_ok = collector.wait_ticks(timeout=TICKS_TIMEOUT_S)
    if not ticks_ok:
        journal.record(
            f"{label}: ВНИМАНИЕ: за {TICKS_TIMEOUT_S:.0f} с не пришло {TICKS_NEEDED} "
            f"строк tick (пришло {collector.tick_count()})"
        )
    time.sleep(WAIT_AFTER_TICKS_S)

    children_before = child_identities(handle.pid)
    before_cancel = time.monotonic() - started
    ticks_before_cancel = collector.tick_count()
    journal.record(
        f"{label}: tick={ticks_before_cancel}, до отмены {before_cancel:.2f} с; "
        f"потомков CLI до отмены: {len(children_before)} "
        f"{[(c.pid, c.cmdline[:60]) for c in children_before]}"
    )

    cancel_started = time.monotonic()
    handle.cancel()
    cancel_call_s = time.monotonic() - cancel_started
    result = handle.wait()
    wait_s = time.monotonic() - cancel_started - cancel_call_s
    teardown_s = time.monotonic() - cancel_started
    collector.dump(journal)
    journal.record("  последние строки вывода вызова:")
    for line in collector.tail(6):
        journal.record("    " + line)
    journal.record(
        f"{label}: отмена: cancel() {cancel_call_s:.2f} с, wait() {wait_s:.2f} с, "
        f"разбор дерева {teardown_s:.2f} с (предел {TEARDOWN_LIMIT_S:.0f} с); "
        f"exit_code={result.exit_code} cancelled={result.cancelled} "
        f"timed_out={result.timed_out}"
    )
    if result.stdout:
        journal.record("  --- result.stdout ---\n" + result.stdout, echo=False)
    if result.stderr:
        journal.record("  --- result.stderr ---\n" + result.stderr, echo=False)

    tail = daemon_tail(runner, journal, sbx_path, f"{label} после отмены", [PROBE_NAME])

    immediate = observe_main(
        runner,
        client,
        sbx_path,
        journal,
        f"{label} сразу после отмены",
        PROBE_NAME,
        cli_ident,
        children_before,
        threads_baseline,
    )

    journal.record(f"--- {label}: ожидание {OBSERVE_AFTER_CANCEL_S:.0f} с")
    time.sleep(OBSERVE_AFTER_CANCEL_S)

    after_30 = observe_main(
        runner,
        client,
        sbx_path,
        journal,
        f"{label} через 30 с",
        PROBE_NAME,
        cli_ident,
        children_before,
        threads_baseline,
    )

    killed: dict[str, Any] | None = None
    if after_30["pgrep"]["our_alive"]:
        journal.record(f"{label}: команда внутри песочницы жива через 30 с — останавливаем")
        killed = kill_inside_loop(runner, sbx_path, journal, label, PROBE_NAME)

    return {
        "label": label,
        "before_cancel_s": before_cancel,
        "ticks_before_cancel": ticks_before_cancel,
        "ticks_ok": ticks_ok,
        "cancel_call_s": cancel_call_s,
        "wait_s": wait_s,
        "teardown_s": teardown_s,
        "exit_code": result.exit_code,
        "cancelled": result.cancelled,
        "timed_out": result.timed_out,
        "immediate": immediate,
        "after_30": after_30,
        "killed": killed,
        "daemon_tail_lines": tail["interesting"],
        "output_lines": len(collector.lines),
    }


def create_probe_sandbox(
    runner: ProcessRunner,
    client: SbxClient,
    sbx_path: str,
    journal: Journal,
) -> tuple[list[str], float, str | None]:
    """Создаёт основную песочницу; возвращает флаги для варианта Б."""
    template = select_template(runner, journal, sbx_path)
    flags = (
        ["--template", template, "--pull", "never", "shell"]
        if template
        else ["shell"]
    )
    args = [sbx_path, "create", "--name", PROBE_NAME, *flags]
    journal.record(f"--- создание {PROBE_NAME}: {' '.join(args)}")
    started = time.monotonic()
    cap = run_capture(
        runner, journal, f"создание {PROBE_NAME}", args, timeout=180.0, show="summary"
    )
    elapsed = time.monotonic() - started
    sandboxes = client_list_sandboxes(client, journal, "проверка создания")
    present = any(s.name == PROBE_NAME for s in sandboxes)
    journal.record(
        f"создание {PROBE_NAME}: exit={cap.exit_code}, время {elapsed:.2f} с, "
        f"есть в ls={present}; ls: {sandboxes_text(sandboxes)}"
    )

    if cap.exit_code != 0 or not present:
        journal.record(
            f"создание по шаблону не удалось (exit={cap.exit_code}, present={present}); "
            f"запасной путь: sbx create --name {PROBE_NAME} shell"
        )
        if present:
            cleanup_sandbox(runner, client, journal, sbx_path, PROBE_NAME)
        flags = ["shell"]
        args = [sbx_path, "create", "--name", PROBE_NAME, "shell"]
        started = time.monotonic()
        cap = run_capture(
            runner, journal, f"создание {PROBE_NAME} (без шаблона)", args,
            timeout=180.0, show="summary",
        )
        elapsed = time.monotonic() - started
        sandboxes = client_list_sandboxes(client, journal, "проверка создания (без шаблона)")
        present = any(s.name == PROBE_NAME for s in sandboxes)
        journal.record(
            f"создание без шаблона: exit={cap.exit_code}, время {elapsed:.2f} с, "
            f"есть в ls={present}; ls: {sandboxes_text(sandboxes)}"
        )
        if cap.exit_code != 0 or not present:
            raise RuntimeError(
                f"не удалось создать {PROBE_NAME}: exit={cap.exit_code}, present={present}"
            )
    return flags, elapsed, template


def run_variant_b(
    index: int,
    runner: ProcessRunner,
    client: SbxClient,
    sbx_path: str,
    journal: Journal,
    create_flags: list[str],
) -> dict[str, Any]:
    b_label = f"B-{index}"
    args = [sbx_path, "create", "--name", PROBE_NAME_B, *create_flags]
    journal.record(f"--- {b_label}: старт: {' '.join(args)}")
    started = time.monotonic()
    collector = OutputCollector(started)
    handle = runner.start(args, on_output=collector.on_output)
    cli_ident = identify(handle.pid)
    time.sleep(B_CANCEL_AFTER_S)

    before_cancel = time.monotonic() - started
    children_before = child_identities(handle.pid)
    journal.record(
        f"{b_label}: до отмены {before_cancel:.2f} с; строк вывода {len(collector.lines)}; "
        f"потомков CLI {len(children_before)}"
    )
    cancel_started = time.monotonic()
    handle.cancel()
    cancel_call_s = time.monotonic() - cancel_started
    result = handle.wait()
    teardown_s = time.monotonic() - cancel_started
    collector.dump(journal)
    journal.record("  последние строки вывода создания:")
    for line in collector.tail(8):
        journal.record("    " + line)
    journal.record(
        f"{b_label}: отмена через {before_cancel:.2f} с: cancel() {cancel_call_s:.2f} с, "
        f"wait() {teardown_s - cancel_call_s:.2f} с, разбор дерева {teardown_s:.2f} с; "
        f"exit_code={result.exit_code} cancelled={result.cancelled}"
    )
    if result.stdout:
        journal.record("  --- result.stdout ---\n" + result.stdout, echo=False)
    if result.stderr:
        journal.record("  --- result.stderr ---\n" + result.stderr, echo=False)

    cli_alive = still_alive(cli_ident)
    matches = matching_sbx_processes([PROBE_NAME_B])
    sbx_count = len(list_sbx_processes())
    journal.record(
        f"{b_label}: PID {cli_ident.pid} жив={cli_alive}; sbx.exe с {PROBE_NAME_B}: "
        f"{matches or 'нет'}; всего sbx.exe: {sbx_count}"
    )
    daemon_tail(runner, journal, sbx_path, f"{b_label} после отмены", [PROBE_NAME_B])

    immediate = sandbox_snapshot(
        client, journal, PROBE_NAME_B, f"{b_label} сразу после отмены"
    )
    journal.record(
        f"{b_label}: сразу после отмены: present={immediate['present']}, "
        f"status={immediate['status']}, state={immediate['state']}"
    )

    journal.record(f"--- {b_label}: ожидание {OBSERVE_AFTER_CANCEL_S:.0f} с")
    time.sleep(OBSERVE_AFTER_CANCEL_S)

    after_30 = sandbox_snapshot(client, journal, PROBE_NAME_B, f"{b_label} через 30 с")
    journal.record(
        f"{b_label}: через 30 с: present={after_30['present']}, "
        f"status={after_30['status']}, state={after_30['state']}"
    )
    return {
        "label": b_label,
        "before_cancel_s": before_cancel,
        "cancel_call_s": cancel_call_s,
        "teardown_s": teardown_s,
        "exit_code": result.exit_code,
        "cancelled": result.cancelled,
        "cli_alive": cli_alive,
        "matching_sbx": matches,
        "sbx_count": sbx_count,
        "immediate": immediate,
        "after_30": after_30,
    }


def cleanup_sandbox(
    runner: ProcessRunner,
    client: SbxClient,
    journal: Journal,
    sbx_path: str,
    name: str,
) -> dict[str, Any]:
    """Останавливает и удаляет пробную песочницу, если она есть."""
    try:
        sandboxes = client.list_sandboxes()
        present = any(s.name == name for s in sandboxes)
    except Exception as exc:  # noqa: BLE001
        journal.record(f"очистка {name}: ls не удался: {type(exc).__name__}: {exc}")
        present = True
    if not present:
        journal.record(f"очистка {name}: песочницы нет — не требуется")
        return {"present": False, "stop_exit": None, "rm_exit": None}
    stop = run_capture(
        runner, journal, f"очистка {name}: stop",
        [sbx_path, "stop", name], timeout=60.0, show="quiet",
    )
    # Без терминала sbx rm требует --force (7.5 п. 27).
    rm = run_capture(
        runner, journal, f"очистка {name}: rm --force",
        [sbx_path, "rm", "--force", name], timeout=60.0, show="quiet",
    )
    journal.record(
        f"очистка {name}: stop exit={stop.exit_code} "
        f"({stop.stdout.strip()[:120]}{stop.stderr.strip()[:120]}); "
        f"rm --force exit={rm.exit_code} "
        f"({rm.stdout.strip()[:120]}{rm.stderr.strip()[:120]})"
    )
    return {
        "present": True,
        "stop_exit": stop.exit_code,
        "rm_exit": rm.exit_code,
        "stop_out": stop.stdout.strip(),
        "stop_err": stop.stderr.strip(),
        "rm_out": rm.stdout.strip(),
        "rm_err": rm.stderr.strip(),
    }


def main() -> int:
    sbx_path = shutil.which("sbx")
    if not sbx_path:
        print("FAIL: sbx not found on PATH")
        return 2

    log_dir = Path(tempfile.gettempdir()) / "sbxlab-m3"
    log_path = log_dir / f"m3_{datetime.now():%Y%m%d_%H%M%S}.log"
    journal = Journal(log_path)
    journal.record(f"=== M-3: отмена настоящего вызова на песочнице ===")
    journal.record(f"журнал: {log_path}")

    runner = ProcessRunner()
    client = SbxClient(runner=runner, executable=sbx_path)
    threads_baseline = threading.active_count()
    journal.record(f"потоков Python на старте: {threads_baseline} {thread_names()}")

    baseline: dict[str, Any] = {}
    a_results: list[dict[str, Any]] = []
    b_results: list[dict[str, Any]] = []
    b_cleanups: list[dict[str, Any]] = []
    create_info: dict[str, Any] = {}
    final: dict[str, Any] = {}
    cleanup_main: dict[str, Any] = {}
    cleanup_b: dict[str, Any] = {}
    exit_code = 1

    try:
        # --- база ------------------------------------------------------------
        journal.record("--- база")
        base_sandboxes = client_list_sandboxes(client, journal, "база: ls")
        baseline["sandboxes"] = [(s.name, s.status) for s in base_sandboxes]
        initial_processes = list_sbx_processes()
        baseline["sbx_processes"] = stable_sbx_processes()
        journal.record(f"база: ls: {sandboxes_text(base_sandboxes)}")
        journal.record(
            f"база: процессов sbx.exe: {len(baseline['sbx_processes'])} "
            f"{[(pid, cmd[:80]) for pid, cmd in baseline['sbx_processes']]} "
            f"(первичный снимок: {len(initial_processes)})"
        )
        base_daemon = daemon_status(runner, journal, sbx_path, "база")
        baseline["daemon"] = base_daemon

        # --- песочница -------------------------------------------------------
        journal.record("--- песочница")
        create_flags, create_elapsed, template = create_probe_sandbox(
            runner, client, sbx_path, journal
        )
        create_info = {
            "flags": create_flags,
            "elapsed_s": create_elapsed,
            "template": template,
        }
        main_snapshot = sandbox_snapshot(client, journal, PROBE_NAME, "созданная песочница")
        journal.record(
            f"созданная {PROBE_NAME}: status={main_snapshot['status']}, "
            f"state={main_snapshot['state']}, sessions={main_snapshot['sessions']}"
        )

        # --- вариант А -------------------------------------------------------
        journal.record("--- вариант А: три прогона отмены долгого вызова")
        for index in range(1, A_RUNS + 1):
            a_results.append(
                run_variant_a(
                    index, runner, client, sbx_path, journal, threads_baseline
                )
            )

        # --- вариант Б -------------------------------------------------------
        journal.record("--- вариант Б: отмена в середине создания")
        for index in range(1, B_RUNS + 1):
            b_results.append(
                run_variant_b(index, runner, client, sbx_path, journal, create_flags)
            )
            last_b = b_results[-1]
            if last_b["immediate"]["present"] or last_b["after_30"]["present"]:
                b_cleanups.append(
                    cleanup_sandbox(runner, client, journal, sbx_path, PROBE_NAME_B)
                )

    finally:
        # --- очистка ---------------------------------------------------------
        journal.record("--- очистка")
        cleanup_main = cleanup_sandbox(runner, client, journal, sbx_path, PROBE_NAME)
        cleanup_b = cleanup_sandbox(runner, client, journal, sbx_path, PROBE_NAME_B)

        final_sandboxes = client_list_sandboxes(client, journal, "после очистки: ls")
        final["sandboxes"] = [(s.name, s.status) for s in final_sandboxes]
        final_processes = stable_sbx_processes()
        final["sbx_count"] = len(final_processes)
        final["sbx_processes"] = final_processes
        final["daemon"] = daemon_status(runner, journal, sbx_path, "после очистки")
        journal.record(f"после очистки: ls: {sandboxes_text(final_sandboxes)}")
        journal.record(
            f"после очистки: процессов sbx.exe: {len(final_processes)} "
            f"{[(pid, cmd[:80]) for pid, cmd in final_processes]}"
        )

        # --- итог ------------------------------------------------------------
        journal.record("--- итог")
        if not baseline:
            journal.record("базовое состояние не снято — итог невозможен")
        else:
            base_pairs = sorted(baseline["sandboxes"])
            final_pairs = sorted(final["sandboxes"])
            ls_restored = base_pairs == final_pairs
            probes_absent = all(
                name not in {n for n, _ in final["sandboxes"]}
                for name in (PROBE_NAME, PROBE_NAME_B)
            )
            proc_restored = final["sbx_count"] == len(baseline["sbx_processes"])
            restored = ls_restored and probes_absent and proc_restored

            a_ok = True
            for item in a_results:
                im = item["immediate"]
                af = item["after_30"]
                no_orphans = (
                    not im["cli_alive"]
                    and not im["children_alive"]
                    and not im["matching_sbx"]
                )
                after_no_orphans = (
                    not af["matching_sbx"]
                )
                threads_ok = (
                    im["threads_settled"] == threads_baseline
                    and af["threads_settled"] == threads_baseline
                )
                teardown_ok = item["teardown_s"] <= TEARDOWN_LIMIT_S
                cancelled_ok = item["cancelled"] and item["exit_code"] is None
                daemon_ok = im["daemon"]["running"] and af["daemon"]["running"]
                item["checks"] = {
                    "teardown_ok": teardown_ok,
                    "cancelled_ok": cancelled_ok,
                    "no_orphans": no_orphans,
                    "after_no_orphans": after_no_orphans,
                    "threads_ok": threads_ok,
                    "daemon_ok": daemon_ok,
                }
                item_ok = all(
                    [
                        teardown_ok,
                        cancelled_ok,
                        no_orphans,
                        after_no_orphans,
                        threads_ok,
                        daemon_ok,
                    ]
                )
                item["ok"] = item_ok
                a_ok = a_ok and item_ok
                journal.record(
                    f"{item['label']}: до отмены {item['before_cancel_s']:.2f} с, "
                    f"разбор дерева {item['teardown_s']:.2f} с, exit_code={item['exit_code']}, "
                    f"cancelled={item['cancelled']}, сироты сразу="
                    f"{not no_orphans}, потоки={item['immediate']['threads_settled']}/"
                    f"{threads_baseline}, "
                    f"команда внутри сразу={item['immediate']['pgrep']['our_alive']}, "
                    f"через 30 с={item['after_30']['pgrep']['our_alive']}, "
                    f"state сразу={item['immediate']['snapshot_before_exec']['state']}, "
                    f"через 30 с={item['after_30']['snapshot_before_exec']['state']}"
                )
            if not b_results:
                journal.record("B: нет данных")
            for item in b_results:
                journal.record(
                    f"{item['label']}: отмена через {item['before_cancel_s']:.2f} с, "
                    f"разбор дерева {item['teardown_s']:.2f} с, exit_code={item['exit_code']}, "
                    f"cancelled={item['cancelled']}; сразу present="
                    f"{item['immediate']['present']} status={item['immediate']['status']} "
                    f"state={item['immediate']['state']}; через 30 с present="
                    f"{item['after_30']['present']} status={item['after_30']['status']} "
                    f"state={item['after_30']['state']}"
                )
            journal.record(
                f"база восстановлена: ls={ls_restored}, пробы отсутствуют={probes_absent}, "
                f"sbx.exe {len(baseline['sbx_processes'])}→{final['sbx_count']}: {proc_restored}"
            )
            journal.record(f"итог варианта А: {'да' if a_ok else 'НЕТ'}")
            journal.record(f"общий итог: {'да' if (a_ok and restored) else 'НЕТ'}")
            exit_code = 0 if (a_ok and restored) else 1

    journal.record(f"журнал сохранён: {log_path}")
    journal.close()
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
