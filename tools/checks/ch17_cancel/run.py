# Проверка CH-17: отмена долгой команды sbx со сборкой кита; что происходит
# на стороне демона после завершения CLI (10.5.3, 10.6.6, T-1.3.1).
# Только для песочницы sbxstudio-probe-ch17: создаётся и удаляется этим сценарием.
# Остальные песочницы (dotnet10, sbx-kit-builder), шаблоны и ключи не трогаются.
#
# Запуск (только из корня рабочего дерева, sbx установлен):
#   uv run --project core python -u tools/checks/ch17_cancel/run.py
# (ProcessRunner тянет зависимости ядра, например psutil, поэтому --project core)
# Для отмены середины сборки сборка должна идти: задай BUILDX_BUILDER на
# сборщик с драйвером docker-container и некэшированный кит в SBX_KIT_DIR
# (см. tools/checks/builder_driver/RESULTS.md).

from __future__ import annotations

import os
import shutil
import sys
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "core"))

from sbx_studio.platform.processes import ProcessRunner
from sbx_studio.sbx.client import SbxClient

PROBE_NAME = "sbxstudio-probe-ch17"
# Каталог кита v3 (только читается): задаётся переменной окружения SBX_KIT_DIR.
KIT_DIR = os.environ.get("SBX_KIT_DIR", r"C:\Users\User\Documents\sbx-opencode\kit")
CANCEL_AFTER_S = 17.0
OBSERVE_AFTER_CANCEL_S = 30.0


def observe(client: SbxClient, runner: ProcessRunner, sbx_path: str, label: str) -> dict:
    """Читающие снимки состояния: список песочниц, статус сборщика, история сборок."""
    print(f"--- {label}")
    state: dict = {}
    try:
        sandboxes = client.list_sandboxes()
        state["sandboxes"] = [s.name for s in sandboxes]
        print("sandboxes:", ", ".join(f"{s.name}({s.status})" for s in sandboxes))
    except Exception as exc:  # печать наблюдений не должна останавливать проверку
        state["sandboxes_error"] = str(exc)
        print("ls failed:", exc)
    try:
        status = client.kit_builder_status()
        state["builder"] = f"{status.builder_name} {status.state}"
        print("builder status:", status.raw.replace("\n", " | "))
    except Exception as exc:
        state["builder_error"] = str(exc)
        print("builder status failed:", exc)
    try:
        result = runner.run(
            [sbx_path, "kit", "builder", "history", "ls", "--format", "json"],
            timeout=30,
        )
        state["history_exit"] = result.exit_code
        state["history_stdout"] = result.stdout[:400]
        history = result.stdout[:400].replace("\n", " ")
        print(f"history ls (exit {result.exit_code}): {history}")
    except Exception as exc:
        print("history ls failed:", exc)
    return state


def main() -> int:
    sbx_path = shutil.which("sbx")
    if not sbx_path:
        print("FAIL: sbx not found on PATH")
        return 2

    runner = ProcessRunner()
    client = SbxClient(runner=runner, executable=sbx_path)

    baseline = observe(client, runner, sbx_path, "baseline before the run")

    # Долгая команда: создание песочницы из локального кита v3 — buildx-сборка
    # через сборочную песочницу (7.4: из кеша 32-58 с). Отмена в середине.
    args = [sbx_path, "create", "--name", PROBE_NAME, KIT_DIR]
    print("--- start:", " ".join(args[:4]), "...")
    lines: list[str] = []
    started = time.monotonic()
    handle = runner.start(
        args,
        on_output=lambda stream, text: lines.append(
            f"[{time.monotonic() - started:6.1f}s {stream}] {text}"
        ),
    )

    time.sleep(CANCEL_AFTER_S)
    cancel_started = time.monotonic()
    handle.cancel()
    result = handle.wait()
    cancel_elapsed = time.monotonic() - cancel_started
    total = time.monotonic() - started
    print(
        f"--- cancelled after {CANCEL_AFTER_S:.0f}s; teardown {cancel_elapsed:.2f}s;"
        f" total {total:.1f}s"
    )
    print(f"exit_code={result.exit_code} cancelled={result.cancelled} timed_out={result.timed_out}")
    print("cli output during the run:")
    for line in lines[-15:]:
        print("   ", line)

    after_cancel = observe(client, runner, sbx_path, "immediately after cancel")

    print(f"--- waiting {OBSERVE_AFTER_CANCEL_S:.0f}s to see whether the daemon continues")
    time.sleep(OBSERVE_AFTER_CANCEL_S)

    after_wait = observe(client, runner, sbx_path, "30s after cancel")

    # Очистка: остановить (если стартовала) и удалить только свою песочницу.
    print("--- cleanup")
    runner.run([sbx_path, "stop", PROBE_NAME], timeout=60)
    rm_result = runner.run([sbx_path, "rm", PROBE_NAME], timeout=60)
    print(
        "rm exit:",
        rm_result.exit_code,
        rm_result.stderr.strip()[:200],
        rm_result.stdout.strip()[:200],
    )
    final = observe(client, runner, sbx_path, "after cleanup")

    restored = final.get("sandboxes") == baseline.get("sandboxes")
    print("--- verdict")
    print("teardown_seconds:", round(cancel_elapsed, 2))
    print(
        "sandbox_present_right_after_cancel:", PROBE_NAME in (after_cancel.get("sandboxes") or [])
    )
    print("sandbox_present_after_30s:", PROBE_NAME in (after_wait.get("sandboxes") or []))
    print("builder_state_after_cancel:", after_cancel.get("builder"))
    print("builder_state_after_30s:", after_wait.get("builder"))
    print("baseline restored:", restored)
    return 0 if restored else 1


if __name__ == "__main__":
    sys.exit(main())
