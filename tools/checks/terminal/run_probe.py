"""Проба новых возможностей ядра на настоящем sbx 0.57.0 (17.12.2026).

Через настоящие классы ядра: SandboxService.list_dir / agent_log и открытие
внешнего окна терминала (open_terminal_for). Открывает реальные окна терминала
на рабочем столе (сеанс агента и оболочка) и закрывает их остановкой песочницы.
Песочницу zc-probe создаёт и удаляет.

Запуск из core/: uv run python ../tools/checks/terminal/run_probe.py
Нужен шаблон docker.io/library/opencode:0.1.0 в хранилище (собран приложением).
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time

sys.stdout.reconfigure(encoding="cp1251", errors="replace")

from sbx_studio.platform.processes import ProcessRunner, build_child_env  # noqa: E402
from sbx_studio.sandboxes.service import SandboxService  # noqa: E402
from sbx_studio.sandboxes.terminal import open_terminal_for  # noqa: E402
from sbx_studio.sbx.client import SbxClient  # noqa: E402
from sbx_studio.shared.problems import CodeError  # noqa: E402

SBX = os.path.join(os.environ["LOCALAPPDATA"], "DockerSandboxes", "bin", "sbx.exe")
NAME = "zc-probe"
TEMPLATE = "docker.io/library/opencode:0.1.0"
NO_PROXY = "localhost,127.0.0.1,::1,gateway.docker.internal,0.0.0.0"


def cli(*args: str, timeout: float = 120) -> tuple[int, str, str]:
    proc = subprocess.run(
        [SBX, *args], capture_output=True, text=True, encoding="utf-8", errors="replace",
        timeout=timeout, stdin=subprocess.DEVNULL,
    )
    return proc.returncode, proc.stdout, proc.stderr


def show(label: str, action):  # noqa: ANN001, ANN002
    started = time.perf_counter()
    try:
        result = action()
    except CodeError as error:
        print(f"\n=== {label}: CodeError {error.body.code} {dict(error.body.params)} ({time.perf_counter() - started:.2f} с)")
        return None
    print(f"\n=== {label} ({time.perf_counter() - started:.2f} с) ===")
    return result


def run_processes() -> list[str]:
    script = (
        "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'sbx.exe' -and $_.CommandLine -match 'zc-probe' }"
        " | ForEach-Object { $_.ProcessId.ToString() + ' ' + $_.CommandLine }"
    )
    proc = subprocess.run(["powershell", "-NoProfile", "-Command", script], capture_output=True, text=True)
    return [line.strip() for line in proc.stdout.splitlines() if line.strip()]


def main() -> int:
    cli("rm", "--force", NAME, timeout=180)
    code, out, err, = (*cli(
        "create", "--name", NAME, "--template", TEMPLATE, "--pull", "never",
        "-e", f"NO_PROXY={NO_PROXY}", "-e", f"no_proxy={NO_PROXY}", "shell", timeout=300,
    ),)
    print(f"create: код {code}")
    if code != 0:
        print(out[-300:], err[-300:])
        return 1

    client = SbxClient(runner=ProcessRunner(), executable=SBX, env_extra=build_child_env())
    service = SandboxService(client, None, None)  # type: ignore[arg-type]
    try:
        info = show("inspect", lambda: client.inspect(NAME))
        print("  state:", info.state, "| agent:", info.agent, "| workspace:", info.workspace, "| effective:", info.effective_working_dir)

        listing = show("list_dir /home/agent (остановленная — не будим)", lambda: service.list_dir(NAME, "/home/agent"))
        if listing is not None:
            print("  entries:", len(listing.entries))
            for entry in listing.entries[:6]:
                print("   ", entry.kind, entry.size, entry.modified_at, entry.name)

        show("list_dir /home/agent (после запуска)", lambda: service.list_dir(NAME, "/home/agent/AGENTS.md"))
        cli("exec", NAME, "--", "mkdir", "-p", "/home/agent/Папка проба")
        cli("exec", NAME, "--", "sh", "-c", "echo hi > '/home/agent/Папка проба/файл.txt'; ln -sfn /etc/hostname '/home/agent/Папка проба/ссылка'")
        listing = show("list_dir путь с пробелом и кириллицей", lambda: service.list_dir(NAME, "/home/agent/Папка проба"))
        if listing is not None:
            print("  parent:", listing.parent)
            for entry in listing.entries:
                print("   ", entry.kind, entry.size, entry.modified_at, entry.target, entry.name)
        show("list_dir нет пути", lambda: service.list_dir(NAME, "/home/agent/нет-такого"))
        show("list_dir без прав", lambda: service.list_dir(NAME, "/root"))
        show("list_dir относительный путь", lambda: service.list_dir(NAME, "home"))

        log = show("agent_log до старта сервера", lambda: service.agent_log(NAME, 20))
        if log is not None:
            print("  exists:", log.exists, "lines:", len(log.lines))
        cli("exec", NAME, "--", "bash", "-lc", "true")
        time.sleep(2)
        log = show("agent_log после старта сервера", lambda: service.agent_log(NAME, 20))
        if log is not None:
            print("  exists:", log.exists, "lines:", len(log.lines))
            for line in log.lines[-3:]:
                print("   ", line[:150])

        opened = show("open_terminal_for agent (sbx run --name)", lambda: open_terminal_for(client, NAME, "agent"))
        print("  окно:", opened)
        time.sleep(8)
        code, out, _ = cli("ls", "--format", "json")
        rows = [row for row in json.loads(out) if row["name"] == NAME]
        print("  через 8 с — статус:", rows[0]["status"] if rows else None)
        print("  процессы sbx с zc-probe:", run_processes())
        code, out, _ = cli("stop", NAME)
        print(f"  stop: код {code} {out.strip()}")
        time.sleep(4)
        print("  после stop — процессы:", run_processes())

        cli("run", "--name", NAME, "--detach")
        opened = show("open_terminal_for shell (sbx exec -it … bash)", lambda: open_terminal_for(client, NAME, "shell"))
        print("  окно:", opened)
        time.sleep(6)
        print("  процессы sbx с zc-probe:", run_processes())
        cli("stop", NAME)
        time.sleep(4)
        print("  после stop — процессы:", run_processes())
    finally:
        code, out, err = cli("rm", "--force", NAME, timeout=180)
        print(f"\nrm: код {code}; {out.strip()} {err.strip()[:200]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
