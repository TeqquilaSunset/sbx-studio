# Проверка CH-17 (повторно на сборке образа): отмена сборки кита и отмена
# импорта тара. Входит в пакет проверок ch17b_build (см. run_build.py).
# Пробные имена — только sbxstudio-probe-ch17b*; чужие объекты не трогаются.
#
# Запуск из корня рабочего дерева:
#   uv run --project core python -u tools/checks/ch17b_build/run_cancel.py
# Кит для отмены сборки готовится из эталонного случая prepare_kit.py в
# <temp>/sbxlab-ch17b/ch17b-kit2 (общий кеш ассетов с ch17b-kit); перед сборкой
# добавляется ранняя RUN-строка, чтобы кеш сборщика точно не сработал.

from __future__ import annotations

import hashlib
import json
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
KIT2_DIR = WORKDIR / "ch17b-kit2"
TAR_PATH = WORKDIR / "ch17b.tar"
LOGS = WORKDIR / "logs"
PREPARE_KIT = REPO_ROOT / "tools" / "checks" / "ch26_kit" / "prepare_kit.py"

PROBE_B2 = "sbxstudio-probe-ch17b-b2"
PROBE_T1 = "sbxstudio-probe-ch17b-t1"
PROBE_TEMPLATE = "docker.io/library/sbxstudio-probe-ch17b:1"

CANCEL_BUILD_AFTER_S = 15.0
CANCEL_LOAD_AFTER_S = 1.0
OBSERVE_AFTER_S = 30.0

_lines: list[str] = []


def say(text: str = "") -> None:
    print(text, flush=True)
    _lines.append(text)


def dump_logs() -> None:
    LOGS.mkdir(parents=True, exist_ok=True)
    (LOGS / "run_cancel.log").write_text("\n".join(_lines) + "\n", encoding="utf-8")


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


def print_template_diff(before: list[dict], after: list[dict], label: str) -> None:
    old = {template_key(item) for item in before}
    new = {template_key(item) for item in after}
    say(f"--- template diff ({label}): {len(after)} vs {len(before)}")
    for item in after:
        if template_key(item) not in old:
            say(
                "  + "
                f"repository={item.get('repository')} tag={item.get('tag')} "
                f"digest={item.get('digest')} size={item.get('size')} "
                f"flavor={item.get('flavor')}"
            )
    for item in before:
        if template_key(item) not in new:
            say(
                "  - "
                f"repository={item.get('repository')} tag={item.get('tag')} "
                f"digest={item.get('digest')}"
            )


def sbx_kb_state(ls_text: str) -> str:
    for line in ls_text.splitlines():
        if line.startswith("sbx-kit-builder"):
            return " ".join(line.split())
    return "<not found>"


def snapshot(
    runner: ProcessRunner,
    sbx: str,
    label: str,
    *,
    templates_before: list[dict] | None = None,
) -> tuple[list[dict], str]:
    say(f"=== snapshot: {label}")
    result = runner.run([sbx, "ls"], timeout=60)
    say(f"[sbx ls] exit={result.exit_code} ({result.duration_ms} ms)")
    say(result.stdout.rstrip())
    if result.stderr.strip():
        say(f"[stderr] {result.stderr.rstrip()}")
    say(f"sbx-kit-builder: {sbx_kb_state(result.stdout)}")
    templates = template_entries(runner, sbx)
    if templates_before is not None:
        print_template_diff(templates_before, templates, label)
    else:
        say(f"templates total: {len(templates)}")
    result = runner.run([sbx, "kit", "builder", "status"], timeout=60)
    say(f"[kit builder status] exit={result.exit_code} ({result.duration_ms} ms)")
    say(result.stdout.rstrip())
    if result.stderr.strip():
        say(f"[stderr] {result.stderr.rstrip()}")
    result = runner.run([sbx, "kit", "builder", "history", "ls", "--format", "json"], timeout=60)
    say(f"[kit builder history ls] exit={result.exit_code}")
    say(result.stdout.strip()[:800] or result.stderr.strip()[:300])
    result = runner.run(["docker", "buildx", "ls"], timeout=60)
    say(f"[docker buildx ls] exit={result.exit_code} ({result.duration_ms} ms)")
    say(result.stdout.rstrip())
    if result.stderr.strip():
        say(f"[stderr] {result.stderr.rstrip()}")
    return templates, result.stdout


def sha256_file(path: Path) -> str:
    hasher = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(1024 * 1024):
            hasher.update(chunk)
    return hasher.hexdigest()


def remove_sandbox(runner: ProcessRunner, sbx: str, name: str) -> None:
    for args in ([sbx, "stop", name], [sbx, "rm", "--force", name]):
        res = runner.run(args, timeout=120.0)
        say(
            f"{' '.join(args)}: exit={res.exit_code} "
            f"out={res.stdout.strip()[:200]} err={res.stderr.strip()[:200]}"
        )


def prepare_modified_kit(runner: ProcessRunner) -> None:
    """Рендер эталонного случая в ch17b-kit2 и правка для промаха кеша."""
    if not (KIT2_DIR / "kit.dockerfile").exists():
        say(f"=== prepare_kit -> {KIT2_DIR}")
        started = time.monotonic()
        result = runner.run([sys.executable, str(PREPARE_KIT), str(KIT2_DIR)], timeout=600.0)
        say(f"prepare_kit: exit={result.exit_code} elapsed={time.monotonic() - started:.2f}s")
        for line in result.stdout.splitlines()[-8:]:
            say("  " + line)
        if result.stderr.strip():
            say("[stderr] " + result.stderr.strip()[:500])
    instructions = KIT2_DIR / "instructions.md"
    text = instructions.read_text(encoding="utf-8")
    marker = "<!-- ch17b cancel probe -->"
    if marker not in text:
        instructions.write_text(
            text.rstrip("\n")
            + "\n\n## Probe\n\n"
            + marker
            + " Extra paragraph so the kit content differs from the built one.\n",
            encoding="utf-8",
            newline="\n",
        )
    dockerfile = KIT2_DIR / "kit.dockerfile"
    df_text = dockerfile.read_text(encoding="utf-8")
    run_marker = "# ch17b cancel probe layer"
    if run_marker not in df_text:
        lines = df_text.splitlines(keepends=True)
        out: list[str] = []
        inserted = False
        for line in lines:
            out.append(line)
            if not inserted and line.startswith("FROM "):
                out.append(f"{run_marker}\nRUN echo ch17b-cancel-probe > /tmp/ch17b-probe-cancel\n")
                inserted = True
        dockerfile.write_text("".join(out), encoding="utf-8", newline="\n")
    say("kit2 modified: instructions.md (+paragraph), kit.dockerfile (+early RUN)")


def main() -> int:
    WORKDIR.mkdir(parents=True, exist_ok=True)
    LOGS.mkdir(parents=True, exist_ok=True)
    sbx = shutil.which("sbx")
    if not sbx:
        say("FAIL: sbx not found on PATH")
        return 2

    runner = ProcessRunner()
    builder = BuilderManager(runner=runner)
    state = builder.ensure()
    say(
        f"builder ensure: name={state.name} exists={state.exists} "
        f"running={state.running} driver={state.driver} error={state.error}"
    )

    prepare_modified_kit(runner)

    # --- 6. Отмена сборки b2 ------------------------------------------------
    if PROBE_B2 in _sandbox_names(runner, sbx):
        say("b2 exists from a previous run, removing")
        remove_sandbox(runner, sbx, PROBE_B2)

    templates_before_build, _ = snapshot(runner, sbx, "before cancel build b2")

    say(f"=== start build {PROBE_B2} (cancel after {CANCEL_BUILD_AFTER_S:.0f}s)")
    build_lines: list[str] = []
    started = time.monotonic()
    handle = runner.start(
        [sbx, "create", "--name", PROBE_B2, str(KIT2_DIR)],
        env_extra=builder.builder_env(),
        on_output=lambda stream, text: build_lines.append(
            f"[{time.monotonic() - started:7.1f}s {stream}] {text}"
        ),
    )
    time.sleep(CANCEL_BUILD_AFTER_S)
    cancel_started = time.monotonic()
    handle.cancel()
    result = handle.wait()
    cancel_elapsed = time.monotonic() - cancel_started
    total = time.monotonic() - started
    say(
        f"build b2 cancelled: exit={result.exit_code} cancelled={result.cancelled} "
        f"timed_out={result.timed_out} teardown={cancel_elapsed:.2f}s total={total:.1f}s"
    )
    say("build lines before/at cancel:")
    for line in build_lines[-15:]:
        say("  " + line)
    (LOGS / "build_cancel.txt").write_text("\n".join(build_lines) + "\n", encoding="utf-8")

    templates_after_cancel, _ = snapshot(
        runner, sbx, "immediately after cancel build", templates_before=templates_before_build
    )

    say(f"wait {OBSERVE_AFTER_S:.0f}s after cancel build")
    time.sleep(OBSERVE_AFTER_S)
    templates_after_wait, _ = snapshot(
        runner, sbx, "30s after cancel build", templates_before=templates_before_build
    )
    print_template_diff(templates_after_cancel, templates_after_wait, "cancel vs 30s")
    say(f"b2 present after cancel: {PROBE_B2 in _sandbox_names(runner, sbx)}")

    remove_sandbox(runner, sbx, PROBE_B2)

    # --- 7. Отмена импорта тара ---------------------------------------------
    if not TAR_PATH.exists():
        say(f"FAIL: tar not found: {TAR_PATH}")
        return 1
    say(f"tar: {TAR_PATH} size={TAR_PATH.stat().st_size} sha256={sha256_file(TAR_PATH)}")
    if PROBE_T1 in _sandbox_names(runner, sbx):
        say("remove t1 before tar load cancel test")
        remove_sandbox(runner, sbx, PROBE_T1)
    say(f"remove probe template {PROBE_TEMPLATE} before load cancel test")
    rm_tpl = runner.run([sbx, "template", "rm", "--force", PROBE_TEMPLATE], timeout=120.0)
    say(
        f"template rm: exit={rm_tpl.exit_code} out={rm_tpl.stdout.strip()[:300]} "
        f"err={rm_tpl.stderr.strip()[:300]}"
    )

    templates_before_load, _ = snapshot(runner, sbx, "before cancel tar load")

    say(f"=== start template load (cancel after {CANCEL_LOAD_AFTER_S:.2f}s)")
    load_lines: list[str] = []
    started = time.monotonic()
    load_handle = runner.start(
        [sbx, "template", "load", str(TAR_PATH)],
        on_output=lambda stream, text: load_lines.append(
            f"[{time.monotonic() - started:7.2f}s {stream}] {text}"
        ),
    )
    time.sleep(CANCEL_LOAD_AFTER_S)
    cancel_started = time.monotonic()
    load_handle.cancel()
    load_result = load_handle.wait()
    load_cancel_elapsed = time.monotonic() - cancel_started
    load_total = time.monotonic() - started
    say(
        f"load cancelled: exit={load_result.exit_code} cancelled={load_result.cancelled} "
        f"timed_out={load_result.timed_out} teardown={load_cancel_elapsed:.2f}s "
        f"total={load_total:.2f}s"
    )
    say("load lines before/at cancel:")
    for line in load_lines[-15:]:
        say("  " + line)
    (LOGS / "load_cancel.txt").write_text("\n".join(load_lines) + "\n", encoding="utf-8")

    templates_after_load_cancel, _ = snapshot(
        runner, sbx, "immediately after cancel load", templates_before=templates_before_load
    )
    say(f"wait {OBSERVE_AFTER_S:.0f}s after cancel load")
    time.sleep(OBSERVE_AFTER_S)
    templates_after_load_wait, _ = snapshot(
        runner, sbx, "30s after cancel load", templates_before=templates_before_load
    )
    print_template_diff(
        templates_after_load_cancel,
        templates_after_load_wait,
        "load cancel vs 30s",
    )

    # Повторная загрузка после отмены
    say("=== repeated template load after cancel")
    started = time.monotonic()
    reload_result = runner.run([sbx, "template", "load", str(TAR_PATH)], timeout=600.0)
    elapsed_reload = time.monotonic() - started
    say(
        f"reload: exit={reload_result.exit_code} elapsed={elapsed_reload:.2f}s "
        f"duration_ms={reload_result.duration_ms}"
    )
    if reload_result.stdout.strip():
        say("[stdout] " + reload_result.stdout.strip()[:800])
    if reload_result.stderr.strip():
        say("[stderr] " + reload_result.stderr.strip()[:800])
    snapshot(
        runner,
        sbx,
        "after repeated load",
        templates_before=templates_before_load,
    )
    return 0


def _sandbox_names(runner: ProcessRunner, sbx: str) -> list[str]:
    result = runner.run([sbx, "ls", "--format", "json"], timeout=60)
    if result.exit_code != 0:
        return []
    try:
        data = json.loads(result.stdout)
    except json.JSONDecodeError:
        return []
    return [str(item.get("name")) for item in data]


if __name__ == "__main__":
    try:
        code = main()
    finally:
        dump_logs()
    sys.exit(code)
