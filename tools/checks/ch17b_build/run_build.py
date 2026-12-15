# Проверка CH-17 (повтор) и путь «кит -> сборка -> проверки -> шаблон»:
# сборщик sbx-studio, сборка кита b1 холодно и из кеша, сценарий проверок в
# сборочной песочнице (командой, через stdin), шаблон save/load, песочница t1.
# Пробные имена — только sbxstudio-probe-ch17b*; чужие песочницы, шаблоны и
# сборщики не трогаются.
#
# Запуск из корня рабочего дерева:
#   uv run --project core python -u tools/checks/ch17b_build/run_build.py
# Кит готовится заранее:
#   uv run --project core python tools/checks/ch26_kit/prepare_kit.py <temp>/sbxlab-ch17b/ch17b-kit

from __future__ import annotations

import hashlib
import json
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "core"))

from sbx_studio.platform.builder import BuilderManager  # noqa: E402
from sbx_studio.platform.processes import ProcessRunner  # noqa: E402

WORKDIR = Path(tempfile.gettempdir()) / "sbxlab-ch17b"
KIT_DIR = WORKDIR / "ch17b-kit"
LOGS = WORKDIR / "logs"
PROBE_B1 = "sbxstudio-probe-ch17b-b1"
PROBE_B1C = "sbxstudio-probe-ch17b-b1c"
PROBE_T1 = "sbxstudio-probe-ch17b-t1"
PROBE_T0 = "sbxstudio-probe-ch17b-t0"
PROBE_TEMPLATE_TAG = "sbxstudio-probe-ch17b:1"
TAR_PATH = WORKDIR / "ch17b.tar"

_lines: list[str] = []


def say(text: str = "") -> None:
    print(text, flush=True)
    _lines.append(text)


def dump_logs() -> None:
    LOGS.mkdir(parents=True, exist_ok=True)
    (LOGS / "run_build.log").write_text("\n".join(_lines) + "\n", encoding="utf-8")


def template_entries(runner: ProcessRunner, sbx: str) -> list[dict]:
    result = runner.run([sbx, "template", "ls", "--format", "json"], timeout=60)
    if result.exit_code != 0:
        raise RuntimeError(f"template ls failed: {result.stderr[:300]}")
    return json.loads(result.stdout)


def template_key(entry: dict) -> tuple[str, str, str]:
    return (
        str(entry.get("repository")),
        str(entry.get("tag")),
        str(entry.get("digest")),
    )


def print_template_diff(baseline: list[dict], current: list[dict], label: str) -> None:
    base = {template_key(item) for item in baseline}
    now = {template_key(item) for item in current}
    say(f"--- template ls diff ({label}): total {len(current)} vs baseline {len(baseline)}")
    for item in current:
        if template_key(item) not in base:
            say(
                "  + "
                f"repository={item.get('repository')} tag={item.get('tag')} "
                f"digest={item.get('digest')} size={item.get('size')} flavor={item.get('flavor')} "
                f"id={item.get('id')}"
            )
    for item in baseline:
        if template_key(item) not in now:
            say(
                "  - "
                f"repository={item.get('repository')} tag={item.get('tag')} "
                f"digest={item.get('digest')}"
            )


def snapshot(runner: ProcessRunner, sbx: str, label: str, baseline_templates: list[dict]) -> None:
    say(f"=== snapshot: {label}")
    result = runner.run([sbx, "ls"], timeout=60)
    say(f"[sbx ls] exit={result.exit_code} ({result.duration_ms} ms)")
    say(result.stdout.rstrip())
    if result.stderr.strip():
        say(f"[stderr] {result.stderr.rstrip()}")
    templates = template_entries(runner, sbx)
    print_template_diff(baseline_templates, templates, label)
    result = runner.run([sbx, "kit", "builder", "status"], timeout=60)
    say(f"[kit builder status] exit={result.exit_code} ({result.duration_ms} ms)")
    say(result.stdout.rstrip())
    if result.stderr.strip():
        say(f"[stderr] {result.stderr.rstrip()}")
    result = runner.run(["docker", "buildx", "ls"], timeout=60)
    say(f"[docker buildx ls] exit={result.exit_code} ({result.duration_ms} ms)")
    say(result.stdout.rstrip())
    if result.stderr.strip():
        say(f"[stderr] {result.stderr.rstrip()}")


def run_sbx_exec(
    runner: ProcessRunner,
    sbx: str,
    label: str,
    args: list[str],
    *,
    stdin: bytes | None = None,
    timeout: float = 120.0,
    show_stdout: bool = True,
    show_stderr: bool = True,
) -> object:
    say(f"--- exec: {label}")
    started = time.monotonic()
    result = runner.run([sbx, "exec", *args], stdin=stdin, timeout=timeout)
    elapsed = time.monotonic() - started
    say(
        f"exit={result.exit_code} cancelled={result.cancelled} timed_out={result.timed_out} "
        f"elapsed={elapsed:.2f}s duration_ms={result.duration_ms}"
    )
    if show_stdout:
        say("[stdout]")
        say(result.stdout.rstrip())
    if show_stderr and result.stderr.strip():
        say("[stderr]")
        say(result.stderr.rstrip())
    return result


def sha256_file(path: Path) -> str:
    hasher = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(1024 * 1024):
            hasher.update(chunk)
    return hasher.hexdigest()


def sandbox_names(runner: ProcessRunner, sbx: str) -> list[str]:
    result = runner.run([sbx, "ls", "--format", "json"], timeout=60)
    if result.exit_code != 0:
        return []
    try:
        data = json.loads(result.stdout)
    except json.JSONDecodeError:
        return []
    return [str(item.get("name")) for item in data]


def main() -> int:
    WORKDIR.mkdir(parents=True, exist_ok=True)
    LOGS.mkdir(parents=True, exist_ok=True)
    sbx = shutil.which("sbx")
    if not sbx:
        say("FAIL: sbx not found on PATH")
        return 2
    if not KIT_DIR.is_dir():
        say(f"FAIL: kit dir not found: {KIT_DIR}")
        return 2

    baseline_file = WORKDIR / "template-baseline.json"
    if baseline_file.exists():
        baseline_templates = json.loads(baseline_file.read_text(encoding="utf-8"))
        say(f"baseline templates from {baseline_file}: {len(baseline_templates)}")
    else:
        baseline_templates = template_entries(ProcessRunner(), sbx)
        baseline_file.write_text(
            json.dumps(baseline_templates, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        say(f"baseline templates saved to {baseline_file}: {len(baseline_templates)}")

    events: list[dict] = []
    runner = ProcessRunner(
        on_event=lambda event: events.append(
            {
                "phase": event.phase,
                "args": event.args,
                "exit_code": event.exit_code,
                "duration_ms": event.duration_ms,
            }
        )
    )
    builder = BuilderManager(runner=runner)

    # --- 2. Сборщик ---------------------------------------------------------
    say("=== builder: BuilderManager().ensure()")
    status_before = builder.builder_status()
    say(
        f"builder before: name={status_before.name} exists={status_before.exists} "
        f"running={status_before.running} driver={status_before.driver}"
    )
    started = time.monotonic()
    state = builder.ensure()
    total = time.monotonic() - started
    say(
        f"ensure result: name={state.name} exists={state.exists} running={state.running} "
        f"driver={state.driver} error={state.error} total={total:.2f}s"
    )
    for event in events:
        if event["phase"] == "end":
            say(
                f"  docker cmd: {' '.join(event['args'])} -> exit={event['exit_code']} "
                f"duration_ms={event['duration_ms']}"
            )
    events.clear()

    # --- 3. Сборка b1 холодно ----------------------------------------------
    if PROBE_B1 in sandbox_names(runner, sbx):
        say(f"=== build cold skipped: {PROBE_B1} already exists (see previous log)")
    else:
        say(f"=== build cold: sbx create --name {PROBE_B1} <kit>")
        build_lines: list[str] = []
        started = time.monotonic()
        handle = runner.start(
            [sbx, "create", "--name", PROBE_B1, str(KIT_DIR)],
            env_extra=builder.builder_env(),
            on_output=lambda stream, text: build_lines.append(
                f"[{time.monotonic() - started:7.1f}s {stream}] {text}"
            ),
        )
        result = handle.wait()
        elapsed_cold = time.monotonic() - started
        say(
            f"build cold: exit={result.exit_code} cancelled={result.cancelled} "
            f"timed_out={result.timed_out} elapsed={elapsed_cold:.1f}s "
            f"duration_ms={result.duration_ms}"
        )
        say("last build output lines:")
        for line in build_lines[-25:]:
            say("  " + line)
        (LOGS / "build_cold.txt").write_text("\n".join(build_lines) + "\n", encoding="utf-8")

    snapshot(runner, sbx, "after cold build b1", baseline_templates)

    # --- 3b. Сборка b1c: тот же кит, ожидается кеш --------------------------
    if PROBE_B1C in sandbox_names(runner, sbx):
        say(f"=== build cached skipped: {PROBE_B1C} already exists")
    else:
        say(f"=== build cached: sbx create --name {PROBE_B1C} <kit>")
        cached_lines: list[str] = []
        started = time.monotonic()
        handle = runner.start(
            [sbx, "create", "--name", PROBE_B1C, str(KIT_DIR)],
            env_extra=builder.builder_env(),
            on_output=lambda stream, text: cached_lines.append(
                f"[{time.monotonic() - started:7.1f}s {stream}] {text}"
            ),
        )
        result = handle.wait()
        elapsed_cached = time.monotonic() - started
        say(
            f"build cached: exit={result.exit_code} cancelled={result.cancelled} "
            f"timed_out={result.timed_out} elapsed={elapsed_cached:.1f}s "
            f"duration_ms={result.duration_ms}"
        )
        say("last build output lines:")
        for line in cached_lines[-15:]:
            say("  " + line)
        (LOGS / "build_cached.txt").write_text("\n".join(cached_lines) + "\n", encoding="utf-8")

    snapshot(runner, sbx, "after cached build b1c", baseline_templates)

    # --- 4. Сценарий проверок в сборочной песочнице b1 ----------------------
    script_text = (KIT_DIR / "checks.sh").read_text(encoding="utf-8")
    script_bytes = script_text.encode("utf-8")

    if os.environ.get("CH17B_SKIP_CHECKS") == "1":
        say("=== checks skipped by CH17B_SKIP_CHECKS=1")
    else:
        # (а) есть ли файлы кита в песочнице
        run_sbx_exec(
            runner,
            sbx,
            "(a) ls -la /; find smoke",
            [
                PROBE_B1,
                "--",
                "sh",
                "-c",
                'ls -la / ; find / -maxdepth 3 -name "*smoke*" 2>/dev/null',
            ],
        )
        run_sbx_exec(
            runner,
            sbx,
            "(a) find kit files",
            [
                PROBE_B1,
                "--",
                "sh",
                "-c",
                'find / -maxdepth 5 \\( -name "checks.sh" -o -name "kit.yaml" '
                '-o -name "kit.dockerfile" \\) 2>/dev/null | head -20',
            ],
        )

        # (б) текст сценария командой bash -c
        run_sbx_exec(
            runner,
            sbx,
            "(b) bash -c <checks.sh text>",
            [PROBE_B1, "--", "bash", "-c", script_text],
            timeout=240.0,
        )
        # (б2) то же через sh -c (сценарий с shebang /bin/sh)
        run_sbx_exec(
            runner,
            sbx,
            "(b2) sh -c <checks.sh text>",
            [PROBE_B1, "--", "sh", "-c", script_text],
            timeout=60.0,
        )

        # (в) stdin: sh -s и bash -s, с -i и без
        run_sbx_exec(
            runner,
            sbx,
            "(c) sh -s via stdin (no -i)",
            [PROBE_B1, "--", "sh", "-s"],
            stdin=script_bytes,
            timeout=60.0,
        )
        run_sbx_exec(
            runner,
            sbx,
            "(c2) -i sh -s via stdin",
            ["-i", PROBE_B1, "--", "sh", "-s"],
            stdin=script_bytes,
            timeout=60.0,
        )
        run_sbx_exec(
            runner,
            sbx,
            "(c3) bash -s via stdin (no -i)",
            [PROBE_B1, "--", "bash", "-s"],
            stdin=script_bytes,
            timeout=240.0,
        )
        run_sbx_exec(
            runner,
            sbx,
            "(c4) -i bash -s via stdin",
            ["-i", PROBE_B1, "--", "bash", "-s"],
            stdin=script_bytes,
            timeout=240.0,
        )
        run_sbx_exec(
            runner,
            sbx,
            "(c5) env -u BASH_ENV bash -s via stdin",
            [PROBE_B1, "--", "env", "-u", "BASH_ENV", "bash", "-s"],
            stdin=script_bytes,
            timeout=60.0,
        )

    # Версии инструментов и конфигурация агента
    run_sbx_exec(
        runner,
        sbx,
        "versions and agent config",
        [
            PROBE_B1,
            "--",
            "sh",
            "-c",
            'echo "dotnet=$(dotnet --version 2>&1)"; '
            'echo "python=$(python --version 2>&1)"; '
            'echo "python3=$(python3 --version 2>&1)"; '
            'echo "node=$(node --version 2>&1)"; '
            'echo "npm=$(npm --version 2>&1)"; '
            'echo "opencode=$(opencode --version 2>&1)"; '
            'echo "--- /home/agent/.config/opencode"; '
            "ls -la /home/agent/.config/opencode 2>&1; "
            "cat /home/agent/.config/opencode/opencode.json 2>&1; "
            'echo "--- sandbox-persistent markers"; '
            'grep -n "opencode-serve\\|opencode service" /etc/sandbox-persistent.sh 2>&1; '
            'echo "--- service.json keys (values hidden)"; '
            "python3 -c \"import json; p='/home/agent/.config/opencode/service.json'; "
            'd=json.load(open(p)); print(sorted(d), [len(str(v)) for v in d.values()])" 2>&1; '
            'echo "--- agent server config candidates"; '
            "ls -la /etc/opencode* /var/lib/opencode* 2>&1 | head -40",
        ],
    )

    # --- 5. Шаблон: save ----------------------------------------------------
    say("=== template save")
    save_args = [sbx, "template", "save", PROBE_B1, "--output", str(TAR_PATH)]
    started = time.monotonic()
    save_result = runner.run(save_args, timeout=600.0)
    elapsed_save = time.monotonic() - started
    say(f"save without TAG: exit={save_result.exit_code} elapsed={elapsed_save:.2f}s")
    if save_result.stdout.strip():
        say("[stdout] " + save_result.stdout.strip()[:800])
    if save_result.stderr.strip():
        say("[stderr] " + save_result.stderr.strip()[:800])
    if not TAR_PATH.exists():
        say(f"stop {PROBE_B1} before save (save of a running sandbox prompts)")
        stop_result = runner.run([sbx, "stop", PROBE_B1], timeout=120.0)
        say(
            f"stop exit={stop_result.exit_code} elapsed={stop_result.duration_ms} ms "
            f"out={stop_result.stdout.strip()[:200]} err={stop_result.stderr.strip()[:200]}"
        )
        say(f"retry save with TAG={PROBE_TEMPLATE_TAG}")
        save_args = [
            sbx,
            "template",
            "save",
            PROBE_B1,
            PROBE_TEMPLATE_TAG,
            "--output",
            str(TAR_PATH),
        ]
        started = time.monotonic()
        save_result = runner.run(save_args, timeout=600.0)
        elapsed_save = time.monotonic() - started
        say(f"save with TAG: exit={save_result.exit_code} elapsed={elapsed_save:.2f}s")
        if save_result.stdout.strip():
            say("[stdout] " + save_result.stdout.strip()[:800])
        if save_result.stderr.strip():
            say("[stderr] " + save_result.stderr.strip()[:800])
    if TAR_PATH.exists():
        say(f"tar: {TAR_PATH} size={TAR_PATH.stat().st_size} bytes sha256={sha256_file(TAR_PATH)}")
    snapshot(runner, sbx, "after template save", baseline_templates)

    # --- 5b. Шаблон: load ---------------------------------------------------
    say("=== template load")
    started = time.monotonic()
    load_result = runner.run([sbx, "template", "load", str(TAR_PATH)], timeout=600.0)
    elapsed_load = time.monotonic() - started
    say(f"load: exit={load_result.exit_code} elapsed={elapsed_load:.2f}s")
    if load_result.stdout.strip():
        say("[stdout] " + load_result.stdout.strip()[:800])
    if load_result.stderr.strip():
        say("[stderr] " + load_result.stderr.strip()[:800])
    snapshot(runner, sbx, "after template load", baseline_templates)

    # --- 5c. Чистая песочница t1 из шаблона --------------------------------
    current_templates = template_entries(runner, sbx)
    base_keys = {template_key(item) for item in baseline_templates}
    added = [item for item in current_templates if template_key(item) not in base_keys]
    probe_saved = [
        item
        for item in added
        if "sbxstudio-probe-ch17b" in str(item.get("repository"))
        or "sbxstudio-probe-ch17b" in str(item.get("tag"))
    ]
    say("added templates suitable for t1:")
    for item in probe_saved:
        say(
            f"  repository={item.get('repository')} tag={item.get('tag')} "
            f"digest={item.get('digest')} size={item.get('size')}"
        )
    if not probe_saved:
        say("FAIL: no probe template found after save/load")
        return 1
    chosen = probe_saved[-1]
    reference = f"{chosen['repository']}:{chosen['tag']}"
    say(f"chosen template reference: {reference}")

    say(f"=== stop/rm {PROBE_B1} and {PROBE_B1C}")
    for name in (PROBE_B1, PROBE_B1C):
        for args in ([sbx, "stop", name], [sbx, "rm", "--force", name]):
            res = runner.run(args, timeout=120.0)
            say(
                f"{' '.join(args)}: exit={res.exit_code} "
                f"out={res.stdout.strip()[:200]} err={res.stderr.strip()[:200]}"
            )

    say(f"=== create {PROBE_T1} from template {reference}")
    started = time.monotonic()
    create_result = runner.run(
        [
            sbx,
            "create",
            "--name",
            PROBE_T1,
            "--template",
            reference,
            "--pull",
            "never",
            "shell",
        ],
        timeout=180.0,
    )
    elapsed_t1 = time.monotonic() - started
    say(
        f"create t1: exit={create_result.exit_code} elapsed={elapsed_t1:.2f}s "
        f"duration_ms={create_result.duration_ms}"
    )
    if create_result.stdout.strip():
        say("[stdout] " + create_result.stdout.strip()[:800])
    if create_result.stderr.strip():
        say("[stderr] " + create_result.stderr.strip()[:800])

    run_sbx_exec(
        runner,
        sbx,
        "t1 versions and opencode",
        [
            PROBE_T1,
            "--",
            "sh",
            "-c",
            'echo "dotnet=$(dotnet --version 2>&1)"; '
            'echo "python=$(python --version 2>&1)"; '
            'echo "python3=$(python3 --version 2>&1)"; '
            'echo "node=$(node --version 2>&1)"; '
            'echo "npm=$(npm --version 2>&1)"; '
            'echo "opencode=$(opencode --version 2>&1)"; '
            'echo "--- persistent hook"; '
            'grep -n "opencode-serve\\|opencode service" /etc/sandbox-persistent.sh 2>&1; '
            'echo "--- agent config"; '
            "cat /home/agent/.config/opencode/opencode.json 2>&1; "
            'echo "--- service.json keys (values hidden)"; '
            "python3 -c \"import json; p='/home/agent/.config/opencode/service.json'; "
            'd=json.load(open(p)); print(sorted(d), [len(str(v)) for v in d.values()])" 2>&1',
        ],
    )
    run_sbx_exec(
        runner,
        sbx,
        "t1 opencode --version (separate)",
        [PROBE_T1, "--", "sh", "-c", "opencode --version"],
    )
    snapshot(runner, sbx, "after t1", baseline_templates)

    # --- 5d. Напрямую из образа кита, минуя save/load ------------------------
    kit_images = [item for item in added if str(item.get("tag", "")).startswith("kit-")]
    say("kit image templates added by build:")
    for item in kit_images:
        say(f"  {item.get('repository')}:{item.get('tag')} digest={item.get('digest')}")
    if kit_images:
        kit_item = kit_images[-1]
        kit_ref = f"{kit_item['repository']}:{kit_item['tag']}"
        say(f"=== create {PROBE_T0} directly from kit image {kit_ref}")
        started = time.monotonic()
        direct_result = runner.run(
            [
                sbx,
                "create",
                "--name",
                PROBE_T0,
                "--template",
                kit_ref,
                "--pull",
                "never",
                "shell",
            ],
            timeout=180.0,
        )
        elapsed_t0 = time.monotonic() - started
        say(
            f"create t0: exit={direct_result.exit_code} elapsed={elapsed_t0:.2f}s "
            f"duration_ms={direct_result.duration_ms}"
        )
        if direct_result.stdout.strip():
            say("[stdout] " + direct_result.stdout.strip()[:800])
        if direct_result.stderr.strip():
            say("[stderr] " + direct_result.stderr.strip()[:800])
        if direct_result.exit_code == 0:
            run_sbx_exec(
                runner,
                sbx,
                "t0 opencode --version",
                [PROBE_T0, "--", "sh", "-c", "opencode --version"],
            )
            res = runner.run([sbx, "stop", PROBE_T0], timeout=120.0)
            res = runner.run([sbx, "rm", "--force", PROBE_T0], timeout=120.0)
            say(f"t0 cleanup: rm exit={res.exit_code}")
        snapshot(runner, sbx, "after direct t0", baseline_templates)
    return 0


if __name__ == "__main__":
    try:
        code = main()
    finally:
        dump_logs()
    sys.exit(code)
