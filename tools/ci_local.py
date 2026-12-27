"""Локальный прогон заданий `.github/workflows/ci.yml` без GitHub Actions.

Запуск из корня репозитория:
    uv run --no-project --python 3.12 python tools/ci_local.py
    uv run --no-project --python 3.12 python tools/ci_local.py --list
    uv run --no-project --python 3.12 python tools/ci_local.py core,web

Шаги повторяют задания и шаги ci.yml: те же команды, рабочие каталоги и
переменные окружения. Команды запускаются списком аргументов без оболочки.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import zipfile
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
CI_YML = REPO_ROOT / ".github" / "workflows" / "ci.yml"


@dataclass(frozen=True)
class Step:
    name: str
    cwd: str
    commands: tuple[tuple[str, ...], ...] = ()
    env: tuple[tuple[str, str], ...] = ()
    kind: str = "run"
    requires: tuple[str, ...] = ()
    check_port: int | None = None


@dataclass(frozen=True)
class Job:
    key: str
    title: str
    steps: tuple[Step, ...]


@dataclass(frozen=True)
class StepResult:
    job_key: str
    job_title: str
    step_name: str
    duration: float
    outcome: str
    detail: str = ""



def _web_dev_port() -> int:
    """Порт сервера интерфейса заглушки; переопределяется SBX_WEB_DEV_PORT."""
    return int(os.environ.get("SBX_WEB_DEV_PORT", "5173"))


def _e2e_real_port() -> int:
    """Порт ядра сквозных сценариев; переопределяется SBX_E2E_REAL_PORT."""
    return int(os.environ.get("SBX_E2E_REAL_PORT", "5190"))

def _run(cwd: str, *commands: list[str], name: str | None = None) -> Step:
    argv = tuple(tuple(command) for command in commands)
    return Step(name=name or " ".join(argv[0]), cwd=cwd, commands=argv)


def _pipeline(cwd: str, left: list[str], right: list[str], *, name: str) -> Step:
    return Step(name=name, cwd=cwd, commands=(tuple(left), tuple(right)), kind="pipeline")


JOBS: tuple[Job, ...] = (
    Job(
        key="docs",
        title="Документы",
        steps=(
            _run(".", ["npx", "--yes", "markdownlint-cli2@0.24.2"]),
            _run(".", ["node", "tools/check-doc-links.mjs"], name="Ссылки в документах"),
            _run(
                ".",
                [
                    "uv",
                    "run",
                    "--no-project",
                    "--python",
                    "3.12",
                    "python",
                    "tools/check_command_coverage.py",
                ],
                name="Покрытие команд sbx 0.1 и 0.2",
            ),
        ),
    ),
    Job(
        key="core",
        title="Ядро",
        steps=(
            _run("core", ["uv", "sync", "--frozen"]),
            _run("core", ["uv", "run", "ruff", "check", "."]),
            _run("core", ["uv", "run", "ruff", "format", "--check", "."]),
            _run("core", ["uv", "run", "mypy"]),
            _run("core", ["uv", "run", "lint-imports"]),
            _run("core", ["uv", "run", "pytest"]),
        ),
    ),
    Job(
        key="web",
        title="Интерфейс",
        steps=(
            _run("web", ["pnpm", "install", "--frozen-lockfile"]),
            _run(
                "web",
                ["pnpm", "gen:api:check"],
                name="Типы клиента из схемы ядра — актуальны",
            ),
            _run("web", ["pnpm", "lint"]),
            _run("web", ["pnpm", "typecheck"]),
            _run("web", ["pnpm", "format:check"]),
            _run("web", ["pnpm", "test"]),
            _run("web", ["pnpm", "build"]),
            _run("web", ["pnpm", "check:csp"]),
        ),
    ),
    Job(
        key="e2e",
        title="Сквозные сценарии",
        steps=(
            _run("web", ["pnpm", "install", "--frozen-lockfile"]),
            _run("web", ["pnpm", "exec", "playwright", "install", "--with-deps", "chromium"]),
            Step(name="pnpm e2e", cwd="web", commands=(("pnpm", "e2e"),), check_port=_web_dev_port()),
            Step(
                name="Ядро — зависимости",
                cwd="core",
                commands=(("uv", "sync", "--frozen"),),
            ),
            Step(
                name="Сквозные сценарии против ядра (демо) — русский",
                cwd="web",
                commands=(("pnpm", "e2e:real"),),
                env=(("E2E_LANG", "ru"),),
                check_port=_e2e_real_port(),
            ),
            Step(
                name="Сквозные сценарии против ядра (демо) — английский",
                cwd="web",
                commands=(("pnpm", "e2e:real"),),
                env=(("E2E_LANG", "en"),),
                check_port=_e2e_real_port(),
            ),
        ),
    ),
    Job(
        key="build",
        title="Сборка",
        steps=(
            _run(
                "web",
                ["pnpm", "install", "--frozen-lockfile"],
                ["pnpm", "build"],
                ["pnpm", "check:csp"],
                name="Интерфейс",
            ),
            Step(
                name="Зеркало интерфейса в пакете ядра",
                cwd=".",
                commands=(
                    ("uv", "run", "--no-project", "--python", "3.12", "python", "tools/sync_webui.py"),
                ),
                requires=("web/dist", "tools/sync_webui.py"),
            ),
            _run(
                "core",
                ["uv", "sync", "--frozen"],
                ["uv", "build"],
                name="Пакет ядра",
            ),
            Step(
                name="Заморозка ядра (PyInstaller, режим с каталогом)",
                cwd="core",
                commands=(
                    (
                        "uv",
                        "run",
                        "python",
                        "-m",
                        "PyInstaller",
                        "../packaging/sbx-studio-core.spec",
                        "--noconfirm",
                        "--distpath",
                        "../dist/core",
                        "--workpath",
                        "../build/pyinstaller",
                    ),
                ),
                requires=("web/dist", "packaging/sbx-studio-core.spec"),
            ),
            Step(
                name="Проверка состава заморозки",
                cwd=".",
                commands=(
                    (
                        "uv",
                        "run",
                        "--no-project",
                        "--python",
                        "3.12",
                        "python",
                        "tools/check_frozen_core.py",
                        "dist/core/sbx-studio-core",
                    ),
                ),
                requires=("tools/check_frozen_core.py", "packaging/sbx-studio-core.spec"),
            ),
            _run(
                "desktop",
                ["pnpm", "install", "--frozen-lockfile"],
                ["pnpm", "build"],
                ["pnpm", "test"],
                ["pnpm", "check:security"],
                name="Оболочка",
            ),
            Step(
                name="Артефакты и контрольные суммы",
                cwd=".",
                kind="artifacts",
                requires=("core/dist", "web/dist", "desktop/out", "dist/core/sbx-studio-core"),
            ),
        ),
    ),
    Job(
        key="supply-chain",
        title="Цепочка поставки",
        steps=(
            _run("core", ["uv", "lock", "--check"], name="Файлы блокировки актуальны"),
            _pipeline(
                "core",
                ["uv", "export", "--frozen", "--no-emit-project", "--no-hashes", "--all-groups"],
                [
                    "uvx",
                    "pip-audit",
                    "-r",
                    "/dev/stdin",
                    "--no-deps",
                    "--disable-pip",
                    "--vulnerability-service",
                    "osv",
                    "--timeout",
                    "60",
                ],
                name="Известные уязвимости в зависимостях ядра",
            ),
            _run(
                ".",
                ["pnpm", "--dir", "web", "audit", "--audit-level", "high"],
                ["pnpm", "--dir", "desktop", "audit", "--audit-level", "high"],
                name="Известные уязвимости в зависимостях интерфейса и оболочки",
            ),
        ),
    ),
)


def parse_yaml_jobs(text: str) -> set[str]:
    """Имена заданий из раздела jobs: — простой разбор по отступам, без yaml."""
    jobs: set[str] = set()
    in_jobs = False
    for raw in text.splitlines():
        line = raw.rstrip()
        if not in_jobs:
            if re.match(r"^jobs:\s*(?:#.*)?$", line):
                in_jobs = True
            continue
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if not line[0].isspace():
            break
        match = re.match(r"^  ([A-Za-z_][A-Za-z0-9_-]*):\s*(?:#.*)?$", line)
        if match:
            jobs.add(match.group(1))
    return jobs


def verify_yaml_jobs() -> list[str]:
    """Сверяет множество заданий jobs: в ci.yml с заданиями скрипта."""
    if not CI_YML.is_file():
        return [f"нет файла {CI_YML.relative_to(REPO_ROOT).as_posix()}"]
    yaml_jobs = parse_yaml_jobs(CI_YML.read_text(encoding="utf-8"))
    script_jobs = {job.key for job in JOBS}
    problems: list[str] = []
    missing = sorted(yaml_jobs - script_jobs)
    extra = sorted(script_jobs - yaml_jobs)
    if missing:
        problems.append("есть в yaml, нет в скрипте: " + ", ".join(missing))
    if extra:
        problems.append("есть в скрипте, нет в yaml: " + ", ".join(extra))
    if not yaml_jobs:
        problems.append("в yaml не найден раздел jobs:")
    return problems


def port_is_busy(port: int) -> bool:
    """Порт занят, если на 127.0.0.1:port кто-то отвечает или его нельзя занять."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.settimeout(0.2)
        if probe.connect_ex(("127.0.0.1", port)) == 0:
            return True
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        try:
            probe.bind(("127.0.0.1", port))
        except OSError:
            return True
    return False


def skip_reason(step: Step) -> str | None:
    missing = [rel for rel in step.requires if not (REPO_ROOT / rel).exists()]
    if missing:
        return "нет в репозитории: " + ", ".join(missing)
    if step.check_port is not None and port_is_busy(step.check_port):
        return f"порт {step.check_port} занят"
    return None


def format_argv(argv: tuple[str, ...]) -> str:
    return json.dumps(list(argv), ensure_ascii=False)


def print_listing() -> None:
    print("Задания и шаги .github/workflows/ci.yml:")
    for job in JOBS:
        print(f"\n{job.key} — {job.title} (шагов: {len(job.steps)})")
        for index, step in enumerate(job.steps, start=1):
            print(f"  {index}. {step.name}")
            print(f"     каталог: {step.cwd}")
            print(f"     окружение: {json.dumps(dict(step.env), ensure_ascii=False)}")
            if step.kind == "pipeline":
                left, right = step.commands
                print(f"     команда: {format_argv(left)} | {format_argv(right)}")
            elif step.kind == "artifacts":
                print(
                    "     команда: Python (zipfile, hashlib) — dist/core/sbx-studio-core, "
                    "web/dist и desktop/out в архивы, SHA256SUMS.txt"
                )
            elif len(step.commands) == 1:
                print(f"     команда: {format_argv(step.commands[0])}")
            else:
                commands = [list(command) for command in step.commands]
                print(f"     команда: {json.dumps(commands, ensure_ascii=False)}")
            if step.requires:
                print(f"     требует: {', '.join(step.requires)}")
            if step.check_port is not None:
                print(f"     проверка порта: {step.check_port}")


def _resolve_command(argv: tuple[str, ...]) -> list[str]:
    # which находит pnpm.cmd/npx.cmd на Windows; полный путь запускается без shell=True.
    executable = shutil.which(argv[0])
    if executable is None:
        return list(argv)
    return [executable, *argv[1:]]


def _join_command(argv: tuple[str, ...]) -> str:
    return " ".join(argv)


def _run_command(argv: tuple[str, ...], cwd: Path, env: dict[str, str]) -> int:
    print(f"$ {_join_command(argv)}", flush=True)
    try:
        completed = subprocess.run(
            _resolve_command(argv), cwd=cwd, env=env, shell=False, check=False
        )
    except OSError as exc:
        print(f"не удалось запустить команду: {exc}", file=sys.stderr, flush=True)
        return 127
    return completed.returncode


def _run_pipeline_windows(
    left: tuple[str, ...], right: tuple[str, ...], cwd: Path, env: dict[str, str]
) -> int:
    # pip-audit проверяет существование пути из -r, а /dev/stdin на Windows нет.
    # Поэтому читаем вывод первой команды во временный файл и подставляем его путь.
    print("(Windows: /dev/stdin заменён временным файлом с выводом первой команды)", flush=True)
    try:
        with tempfile.TemporaryDirectory(prefix="ci_local_") as tmp:
            requirements = Path(tmp) / "requirements.txt"
            with requirements.open("wb") as sink:
                left_proc = subprocess.Popen(
                    _resolve_command(left), cwd=cwd, env=env, stdout=sink, shell=False
                )
                rc_left = left_proc.wait()
            if rc_left != 0:
                return rc_left
            right_argv = tuple(str(requirements) if arg == "/dev/stdin" else arg for arg in right)
            right_proc = subprocess.Popen(
                _resolve_command(right_argv), cwd=cwd, env=env, shell=False
            )
            return right_proc.wait()
    except OSError as exc:
        print(f"не удалось запустить команду: {exc}", file=sys.stderr, flush=True)
        return 127


def _run_pipeline(commands: tuple[tuple[str, ...], ...], cwd: Path, env: dict[str, str]) -> int:
    left, right = commands
    print(f"$ {_join_command(left)} | {_join_command(right)}", flush=True)
    if os.name == "nt" and "/dev/stdin" in right:
        return _run_pipeline_windows(left, right, cwd, env)
    left_proc: subprocess.Popen[bytes] | None = None
    try:
        left_proc = subprocess.Popen(
            _resolve_command(left), cwd=cwd, env=env, stdout=subprocess.PIPE, shell=False
        )
        assert left_proc.stdout is not None
        right_proc = subprocess.Popen(
            _resolve_command(right),
            cwd=cwd,
            env=env,
            stdin=left_proc.stdout,
            shell=False,
        )
        left_proc.stdout.close()
        rc_right = right_proc.wait()
        rc_left = left_proc.wait()
    except OSError as exc:
        print(f"не удалось запустить команду: {exc}", file=sys.stderr, flush=True)
        if left_proc is not None:
            left_proc.kill()
            left_proc.wait()
        return 127
    if rc_left != 0:
        return rc_left
    return rc_right


def _zip_directory(source: Path, destination: Path) -> None:
    # Compress-Archive -Path web/dist кладёт файлы внутрь папки dist/ — повторяем.
    root_name = source.name
    with zipfile.ZipFile(destination, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for path in sorted(source.rglob("*")):
            if path.is_file():
                relative = path.relative_to(source).as_posix()
                archive.write(path, arcname=f"{root_name}/{relative}")


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _run_artifacts() -> int:
    print(
        "$ (Python) zipfile: dist/core/sbx-studio-core -> core-frozen.zip, "
        "web/dist -> web-dist.zip, desktop/out -> desktop-out.zip",
        flush=True,
    )
    print("$ (Python) hashlib: SHA256SUMS.txt", flush=True)
    try:
        _zip_directory(
            REPO_ROOT / "dist" / "core" / "sbx-studio-core", REPO_ROOT / "core-frozen.zip"
        )
        _zip_directory(REPO_ROOT / "web" / "dist", REPO_ROOT / "web-dist.zip")
        _zip_directory(REPO_ROOT / "desktop" / "out", REPO_ROOT / "desktop-out.zip")
        core_files = sorted(
            # Только файлы-артефакты, как в tools/ci_artifacts.ps1
            # (core/dist -File; служебный .gitignore от uv build — не артефакт).
            (
                path
                for path in (REPO_ROOT / "core" / "dist").iterdir()
                if path.is_file() and path.name != ".gitignore"
            ),
            key=lambda path: path.name.lower(),
        )
        zip_files = [
            REPO_ROOT / name for name in ("core-frozen.zip", "web-dist.zip", "desktop-out.zip")
        ]
        lines = [f"{_sha256_file(path)}  {path.name}" for path in [*core_files, *zip_files]]
        # LF, как в tools/ci_artifacts.ps1 (шаг ci.yml): файл читается sha256sum -c.
        payload = "".join(line + "\n" for line in lines).encode("ascii")
        (REPO_ROOT / "SHA256SUMS.txt").write_bytes(payload)
    except OSError as exc:
        print(f"не удалось собрать артефакты: {exc}", file=sys.stderr, flush=True)
        return 1
    print("SHA256SUMS.txt:", flush=True)
    for line in lines:
        print(line, flush=True)
    return 0


def execute_step(job: Job, step: Step) -> StepResult:
    started = time.perf_counter()
    print(f"\n--- {job.key} / {step.name} (каталог: {step.cwd}) ---", flush=True)
    reason = skip_reason(step)
    if reason is not None:
        print(f"пропущено: {reason}", flush=True)
        return StepResult(
            job.key, job.title, step.name, time.perf_counter() - started, "skipped", reason
        )
    cwd = REPO_ROOT / step.cwd
    env = os.environ.copy()
    env.update(dict(step.env))
    rc = 0
    if step.kind == "artifacts":
        rc = _run_artifacts()
    elif step.kind == "pipeline":
        rc = _run_pipeline(step.commands, cwd, env)
    elif step.kind == "run":
        for command in step.commands:
            rc = _run_command(command, cwd, env)
            if rc != 0:
                break
    else:
        raise ValueError(f"неизвестный вид шага: {step.kind}")
    duration = time.perf_counter() - started
    if rc != 0:
        print(f"шаг упал: код {rc}", flush=True)
        return StepResult(job.key, job.title, step.name, duration, "failed", f"код {rc}")
    print(f"ок ({duration:.1f} с)", flush=True)
    return StepResult(job.key, job.title, step.name, duration, "ok")


def _result_text(result: StepResult) -> str:
    if result.outcome == "ok":
        return "ок"
    if result.outcome == "failed":
        return f"упал: {result.detail}" if result.detail else "упал"
    return f"пропущено: {result.detail}" if result.detail else "пропущено"


def _format_table(headers: list[str], rows: list[list[str]]) -> list[str]:
    widths = [len(header) for header in headers]
    for row in rows:
        for index, cell in enumerate(row):
            widths[index] = max(widths[index], len(cell))

    def format_row(cells: list[str]) -> str:
        return " | ".join(cell.ljust(widths[index]) for index, cell in enumerate(cells))

    separator = "-+-".join("-" * width for width in widths)
    return [format_row(headers), separator, *(format_row(row) for row in rows)]


def print_report(results: list[StepResult]) -> None:
    print("\n" + "=" * 78)
    print("Итоговая таблица")
    print("=" * 78)
    rows = [
        [
            result.job_key,
            result.step_name,
            f"{result.duration:.1f}",
            _result_text(result),
        ]
        for result in results
    ]
    for line in _format_table(["Задание", "Шаг", "Время, с", "Результат"], rows):
        print(line)
    print("\nИтоги по заданиям:")
    by_job: dict[str, list[StepResult]] = {}
    for result in results:
        by_job.setdefault(result.job_key, []).append(result)
    total = 0.0
    for job_key, job_results in by_job.items():
        duration = sum(item.duration for item in job_results)
        total += duration
        failed = sum(1 for item in job_results if item.outcome == "failed")
        skipped = sum(1 for item in job_results if item.outcome == "skipped")
        state = "упал" if failed else "ок"
        if skipped:
            state += f", пропущено {skipped}"
        title = job_results[0].job_title
        print(f"  {job_key} ({title}): {state} — {duration:.1f} с")
    print(f"  Всего: {total:.1f} с")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Локальный прогон заданий .github/workflows/ci.yml"
    )
    parser.add_argument("--list", action="store_true", help="показать задания и шаги и выйти")
    parser.add_argument(
        "jobs",
        nargs="*",
        help="задания через запятую или пробел; по умолчанию все",
    )
    args = parser.parse_args(argv)

    problems = verify_yaml_jobs()
    if problems:
        print("Сверка с .github/workflows/ci.yml не прошла:", file=sys.stderr)
        for problem in problems:
            print(f"  - {problem}", file=sys.stderr)
        return 1

    if args.list:
        print_listing()
        return 0

    job_map = {job.key: job for job in JOBS}
    selected: list[str] = []
    for item in args.jobs:
        for part in item.split(","):
            part = part.strip()
            if part and part not in selected:
                selected.append(part)
    unknown = [key for key in selected if key not in job_map]
    if unknown:
        print(
            "Неизвестные задания: " + ", ".join(unknown) + ". Доступны: " + ", ".join(job_map),
            file=sys.stderr,
        )
        return 2
    if not selected:
        selected = [job.key for job in JOBS]
    chosen = set(selected)
    jobs_to_run = [job for job in JOBS if job.key in chosen]

    print(f"Локальный прогон заданий: {', '.join(job.key for job in jobs_to_run)}")
    results: list[StepResult] = []
    for job in jobs_to_run:
        print("\n" + "=" * 78)
        print(f"Задание {job.key} — {job.title}")
        print("=" * 78)
        for step in job.steps:
            results.append(execute_step(job, step))
    print_report(results)
    return 1 if any(item.outcome == "failed" for item in results) else 0


if __name__ == "__main__":
    sys.exit(main())
