"""CH-16: пункты 4, 5, 8 (и сбор подтверждений к пункту 9) на настоящем ``sbx``.

Проверяется:
- пункт 4: разбор текста ``sbx kit builder status`` через ``SbxClient`` сверяется
  с независимым разбором сырого вывода;
- пункт 5: переменная ``CH16_VAR``, заданная при создании песочницы, видна в
  ``sbx exec`` и в сеансе ``sbx run --name`` после остановки и повторного старта
  в псевдотерминале (методика CH-03);
- пункт 8: какие переменные доверия заданы в песочнице из шаблона
  (``SSL_CERT_FILE``, ``REQUESTS_CA_BUNDLE``, ``NODE_EXTRA_CA_CERTS`` и др.);
- пункт 9 (сбор доказательств): ключи ``sbx settings ls --json`` и справки
  ``sbx settings --help`` / ``sbx daemon --help``.

Временная песочница — ``sbxstudio-probe-ch16-env`` (создаётся и удаляется).
Шаблоны, ключи и чужие песочницы (``dotnet10``, ``sbx-kit-builder``) не
трогаются. Полный журнал — во временном каталоге, в репозиторий не входит.

Запуск из корня рабочего дерева:

    uv run --project core python -u tools/checks/ch16_env/run_env.py
"""

from __future__ import annotations

import json
import re
import shutil
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path
from typing import Any

import psutil
import winpty

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "core"))
sys.path.insert(0, str(REPO_ROOT / "tools" / "checks" / "ch03_pty"))

from pty_util import Session, redact, strip_ansi
from sbx_studio.platform.processes import ProcessRunner
from sbx_studio.sbx.client import SbxClient
from sbx_studio.sbx.parsers import SbxError

PROBE_ENV = "sbxstudio-probe-ch16-env"
PROBE_VAR = "CH16_VAR"
PROBE_VALUE = "ch16-value"
MIN_TEMPLATE_BYTES = 10_000_000

TRUST_VARS = (
    "SSL_CERT_FILE",
    "REQUESTS_CA_BUNDLE",
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_DIR",
    "CURL_CA_BUNDLE",
    "GIT_SSL_CAINFO",
    "JAVA_TOOL_OPTIONS",
    "PROXY_CA_CERT_B64",
)
SHOWN_ENV_VARS = (
    *TRUST_VARS,
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "no_proxy",
    "BASH_ENV",
)
SECRET_NAME_RE = re.compile(
    r"(SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|APIKEY|PRIVATE_KEY|CREDENTIAL|AUTH)",
    re.IGNORECASE,
)


def sanitize(text: str) -> str:
    """Скрывает личный каталог пользователя в путях."""
    return redact(text)


class Journal:
    """Пишет строки в журнал во временном каталоге и в консоль."""

    def __init__(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        self._fh = path.open("a", encoding="utf-8")

    def record(self, text: str = "") -> None:
        clean = sanitize(text)
        self._fh.write(clean + "\n")
        self._fh.flush()
        print(clean, flush=True)

    def close(self) -> None:
        self._fh.close()


def safe_env_value(name: str, value: str) -> str:
    """Значение для отчёта; секреты и длинные значения не раскрываются."""
    if SECRET_NAME_RE.search(name):
        return "<скрыто>"
    if name.upper() in {"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"}:
        return re.sub(r"://[^/@\s]+@", "://<скрыто>@", value)
    if name == "PROXY_CA_CERT_B64":
        return f"<base64-сертификат прокси, {len(value)} символов>"
    if len(value) > 400:
        return f"<значение длиной {len(value)} символов>"
    return value


def list_sandboxes(
    client: SbxClient, journal: Journal, label: str
) -> list[tuple[str, str]]:
    try:
        sandboxes = client.list_sandboxes()
    except Exception as exc:  # noqa: BLE001 — наблюдение
        journal.record(f"{label}: sbx ls не удался: {type(exc).__name__}: {exc}")
        return []
    pairs = [(s.name, s.status) for s in sandboxes]
    journal.record(f"{label}: {pairs}")
    return pairs


def select_shell_template(
    runner: ProcessRunner, sbx_path: str, journal: Journal
) -> dict[str, Any] | None:
    """Наименьший подходящий локальный шаблон из sbx template ls."""
    result = runner.run([sbx_path, "template", "ls", "--format", "json"], timeout=60.0)
    if result.exit_code != 0:
        journal.record(
            f"template ls: exit={result.exit_code} {sanitize(result.stderr.strip())[:200]}"
        )
        return None
    try:
        items = json.loads(result.stdout)
    except ValueError as exc:
        journal.record(f"template ls: JSON не разобран: {exc}")
        return None
    candidates: list[dict[str, Any]] = []
    for item in items if isinstance(items, list) else []:
        if not isinstance(item, dict):
            continue
        repo = str(item.get("repository") or "")
        tag = str(item.get("tag") or "")
        size = int(item.get("size") or 0)
        if not repo or not tag or size < MIN_TEMPLATE_BYTES or "synth" in repo:
            continue
        candidates.append(
            {
                "ref": f"{repo}:{tag}",
                "size": size,
                "digest": str(item.get("digest") or item.get("id") or ""),
                "flavor": item.get("flavor"),
            }
        )
    candidates.sort(key=lambda c: (c["size"], c["ref"]))
    if not candidates:
        journal.record("подходящий локальный шаблон не найден")
        return None
    chosen = candidates[0]
    journal.record(
        f"выбран шаблон: {chosen['ref']} ({chosen['size'] / 1024 / 1024:.1f} МБ, "
        f"digest {chosen['digest'][:23]}…)"
    )
    return chosen


def check_point4(client: SbxClient, journal: Journal) -> dict[str, Any]:
    """Пункт 4: сверка parse_kit_builder_status с настоящим выводом."""
    journal.record("=== Пункт 4: разбор sbx kit builder status ===")
    result: dict[str, Any] = {"ok": False}
    try:
        status = client.kit_builder_status()
    except SbxError as exc:
        journal.record(f"kit builder status: ошибка вызова: {exc.body.code}: {exc}")
        result["error"] = f"{exc.body.code}: {exc}"
        return result
    journal.record("сырой вывод:")
    journal.record(status.raw.rstrip())
    journal.record(
        "разобрано: "
        + json.dumps(
            {
                "builder_name": status.builder_name,
                "state": status.state,
                "created_age": status.created_age,
                "build_cache": status.build_cache,
                "builder_kit": status.builder_kit,
                "kit_registry": status.kit_registry,
                "registry_reachable": status.registry_reachable,
            },
            ensure_ascii=False,
        )
    )
    # Независимый разбор тех же строк для сверки.
    expected: dict[str, Any] = {}
    for line in status.raw.splitlines():
        label, separator, value = line.strip().partition(":")
        if not separator:
            continue
        value = value.strip()
        if label == "Builder":
            name, _, state = value.partition("(")
            expected["builder_name"] = name.strip() or None
            expected["state"] = state.rstrip(")").strip() or None
        elif label == "Created":
            expected["created_age"] = value or None
        elif label == "Build cache":
            expected["build_cache"] = value or None
        elif label == "Builder kit":
            expected["builder_kit"] = value or None
        elif label == "Kit registry":
            expected["kit_registry"] = value or None
            tail = value.replace("—", "-").rsplit("-", 1)[-1].strip()
            expected["registry_reachable"] = tail == "reachable"
    actual = {
        "builder_name": status.builder_name,
        "state": status.state,
        "created_age": status.created_age,
        "build_cache": status.build_cache,
        "builder_kit": status.builder_kit,
        "kit_registry": status.kit_registry,
        "registry_reachable": status.registry_reachable,
    }
    mismatches = [
        f"{key}: разобрано {actual.get(key)!r}, ожидалось {value!r}"
        for key, value in expected.items()
        if actual.get(key) != value
    ]
    result.update(
        {
            "ok": not mismatches and bool(expected),
            "raw": status.raw.strip(),
            "parsed": actual,
            "expected": expected,
            "mismatches": mismatches,
        }
    )
    journal.record(
        "сверка разбора: "
        + ("совпадает" if result["ok"] else f"РАСХОЖДЕНИЯ: {mismatches}")
    )
    return result


def collect_point9(
    runner: ProcessRunner, sbx_path: str, journal: Journal
) -> dict[str, Any]:
    """Пункт 9: ключи настроек и справки как доказательства."""
    journal.record("=== Пункт 9: ключи настроек и справки ===")
    result: dict[str, Any] = {}
    res = runner.run([sbx_path, "settings", "ls", "--json"], timeout=60.0)
    if res.exit_code == 0:
        try:
            items = json.loads(res.stdout)
        except ValueError:
            items = []
        keys = [str(item.get("key", "")) for item in items if isinstance(item, dict)]
        tls_like = []
        for item in items:
            if not isinstance(item, dict):
                continue
            key = str(item.get("key", ""))
            desc = str(item.get("description", ""))
            if re.search(
                r"tls|cert|trust|authority|\bca\b", f"{key} {desc}", re.IGNORECASE
            ):
                tls_like.append(
                    {
                        "key": key,
                        "env_var": item.get("env_var"),
                        "description": desc,
                    }
                )
        ca_keys = [
            item["key"]
            for item in tls_like
            if re.search(
                r"certificate authorit|trusted cert|root cert|custom ca|ca bundle|"
                r"certificate bundle|trust\s?store",
                f"{item['key']} {item['description']}",
                re.IGNORECASE,
            )
        ]
        result = {"settings_count": len(keys), "tls_like": tls_like, "ca_keys": ca_keys}
        journal.record(f"settings ls: ключей {len(keys)}")
        for item in tls_like:
            journal.record(
                f"  {item['key']} (env_var={item['env_var']}): {item['description'][:160]}"
            )
        journal.record(f"ключи, задающие доверие ЦС: {ca_keys or 'нет'}")
    else:
        result["settings_error"] = f"exit={res.exit_code}"
        journal.record(f"settings ls: exit={res.exit_code}")

    settings_help = runner.run([sbx_path, "settings", "--help"], timeout=30.0)
    daemon_help = runner.run([sbx_path, "daemon", "--help"], timeout=30.0)
    for label, text, exit_code in (
        ("settings", settings_help.stdout, settings_help.exit_code),
        ("daemon", daemon_help.stdout, daemon_help.exit_code),
    ):
        commands = []
        in_commands = False
        for line in text.splitlines():
            if line.strip() == "Available Commands:":
                in_commands = True
                continue
            if in_commands:
                stripped = line.strip()
                if not stripped:
                    if commands:
                        break
                    continue
                parts = stripped.split()
                if parts:
                    commands.append(parts[0])
        result[f"{label}_help_exit"] = exit_code
        result[f"{label}_commands"] = commands
        journal.record(f"sbx {label} --help: подкоманды {commands}")
    result["settings_has_cert_word"] = bool(
        re.search(r"\b(cert|certificate|tls|ca)\b", settings_help.stdout, re.IGNORECASE)
    )
    result["daemon_has_cert_word"] = bool(
        re.search(r"\b(cert|certificate|tls|ca)\b", daemon_help.stdout, re.IGNORECASE)
    )
    journal.record(
        "упоминание cert/tls/CA в справках: "
        f"settings={result['settings_has_cert_word']}, daemon={result['daemon_has_cert_word']}"
    )
    return result


def parse_env_dump(text: str) -> dict[str, str]:
    env: dict[str, str] = {}
    for line in text.splitlines():
        name, separator, value = line.partition("=")
        if separator and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name):
            env[name] = value
    return env


def run_pty_session(sbx_path: str, journal: Journal) -> dict[str, Any]:
    """Пункт 5: сеанс sbx run --name в псевдотерминале после остановки."""
    journal.record("=== Пункт 5: sbx run --name в псевдотерминале ===")
    result: dict[str, Any] = {"prompt": False, "exit": False}
    session = Session(
        [sbx_path, "run", "--name", PROBE_ENV],
        dimensions=(40, 120),
        backend=winpty.Backend.ConPTY,
    )
    mark = session.mark()
    started = time.monotonic()
    prompt_line: str | None = None
    cleaned = ""
    try:
        while time.monotonic() - started < 45.0:
            cleaned = strip_ansi(session.raw_since(mark))
            normalized = cleaned.replace("\r\n", "\n").replace("\r", "\n")
            lines = [line.rstrip() for line in normalized.split("\n") if line.strip()]
            if lines and re.search(r"[#$%]$", lines[-1]) and len(lines[-1]) < 240:
                prompt_line = lines[-1]
                break
            if not session.isalive():
                break
            time.sleep(0.05)
        prompt_elapsed = time.monotonic() - started
        result["prompt"] = prompt_line is not None
        result["prompt_elapsed_s"] = prompt_elapsed
        result["prompt_line"] = prompt_line
        startup = strip_ansi(session.raw_since(mark))
        result["startup_text"] = startup
        journal.record(
            f"приглашение получено={result['prompt']} за {prompt_elapsed:.2f} с"
        )
        journal.record(f"строка приглашения: {prompt_line!r}")
        journal.record("вывод sbx run до приглашения:")
        journal.record(startup.replace("\r", "")[-1500:])
        if not result["prompt"]:
            journal.record("приглашение не распознано — сеанс закрывается")
            result["session_alive"] = session.isalive()
            return result

        mark2 = session.mark()
        session.write("printenv CH16_VAR\r")
        found = False
        deadline = time.monotonic() + 15.0
        while time.monotonic() < deadline:
            segment = strip_ansi(session.raw_since(mark2))
            if PROBE_VALUE in segment:
                found = True
                break
            if not session.isalive():
                break
            time.sleep(0.05)
        # Дать оболочке вернуть приглашение после вывода.
        time.sleep(0.3)
        segment = strip_ansi(session.raw_since(mark2))
        result["printenv_output"] = segment
        result["printenv_found"] = found
        journal.record(f"вывод printenv CH16_VAR (найдено={found}):")
        journal.record(segment.replace("\r", "")[-1200:])

        mark3 = session.mark()
        session.write("exit\r")
        exited, elapsed, status = session.wait_exit(15.0)
        tail = strip_ansi(session.raw_since(mark3))
        result["exit"] = exited
        result["exit_elapsed_s"] = elapsed
        result["exit_status"] = status
        result["exit_tail"] = tail
        journal.record(
            f"после exit: завершён={exited} за {elapsed:.2f} с, код={status}; "
            f"хвост={tail.replace(chr(13), '')[-300:]!r}"
        )
        result["session_alive"] = session.isalive()
    finally:
        children: list[int] = []
        try:
            pid = int(getattr(session.proc, "pid", 0) or 0)
            if pid:
                parent = psutil.Process(pid)
                children = [child.pid for child in parent.children(recursive=True)]
        except (psutil.Error, OSError, ValueError):
            children = []
        session.close()
        # Если процесс сеанса не завершился штатно, его потомки не должны остаться.
        if not result.get("exit"):
            for child_pid in children:
                try:
                    psutil.Process(child_pid).terminate()
                except (psutil.Error, OSError):
                    pass
    return result


def cleanup_sandbox(
    runner: ProcessRunner, client: SbxClient, sbx_path: str, journal: Journal
) -> dict[str, Any]:
    journal.record(f"=== Очистка {PROBE_ENV} ===")
    pairs = list_sandboxes(client, journal, "перед очисткой: ls")
    present = any(name == PROBE_ENV for name, _ in pairs)
    if not present:
        journal.record(f"{PROBE_ENV} нет — очистка не требуется")
        return {"present": False}
    stop = runner.run([sbx_path, "stop", PROBE_ENV], timeout=60.0)
    rm = runner.run([sbx_path, "rm", "--force", PROBE_ENV], timeout=60.0)
    journal.record(
        f"stop: exit={stop.exit_code} {sanitize((stop.stdout + stop.stderr).strip())[:200]}"
    )
    journal.record(
        f"rm --force: exit={rm.exit_code} {sanitize((rm.stdout + rm.stderr).strip())[:200]}"
    )
    return {
        "present": True,
        "stop_exit": stop.exit_code,
        "stop_out": (stop.stdout + stop.stderr).strip(),
        "rm_exit": rm.exit_code,
        "rm_out": (rm.stdout + rm.stderr).strip(),
    }


def check_materials(journal: Journal) -> dict[str, Any]:
    """Наличие материалов к пунктам 3 и 4 (закрыты другими проверками)."""
    paths = {
        "ch03_script": REPO_ROOT / "tools/checks/ch03_pty/s3_secret_rm.py",
        "ch03_util": REPO_ROOT / "tools/checks/ch03_pty/pty_util.py",
        "ch03_results": REPO_ROOT / "tools/checks/ch03_pty/RESULTS.md",
        "ch16_parsers": REPO_ROOT / "core/sbx_studio/sbx/parsers.py",
        "ch16_parser_tests": REPO_ROOT / "core/tests/unit/sbx/test_parsers.py",
    }
    result = {key: path.exists() for key, path in paths.items()}
    journal.record(
        "материалы пунктов 3–4: "
        + ", ".join(f"{key}={'есть' if ok else 'НЕТ'}" for key, ok in result.items())
    )
    return result


def main() -> int:
    sbx_path = shutil.which("sbx")
    if not sbx_path:
        print("FAIL: sbx не найден в PATH")
        return 2
    log_dir = Path(tempfile.gettempdir()) / "sbxlab-ch16"
    log_path = log_dir / f"run_env_{datetime.now():%Y%m%d_%H%M%S}.log"
    journal = Journal(log_path)
    journal.record(
        "=== CH-16: run_env.py (пункты 4, 5, 8; доказательства к пункту 9) ==="
    )
    journal.record(f"журнал: {log_path}")
    runner = ProcessRunner()
    client = SbxClient(runner=runner, executable=sbx_path)
    summary: dict[str, Any] = {"materials": check_materials(journal)}
    baseline = list_sandboxes(client, journal, "база: ls")
    summary["baseline"] = [list(pair) for pair in baseline]
    summary["point9"] = collect_point9(runner, sbx_path, journal)
    summary["point4"] = check_point4(client, journal)
    template: dict[str, Any] | None = None
    created = False
    try:
        journal.record("=== Пункт 5: создание песочницы с переменной ===")
        template = select_shell_template(runner, sbx_path, journal)
        if template is None:
            raise RuntimeError("подходящий шаблон не найден")
        summary["template"] = template
        args = [
            sbx_path,
            "create",
            "--name",
            PROBE_ENV,
            "--template",
            str(template["ref"]),
            "--pull",
            "never",
            "-e",
            f"{PROBE_VAR}={PROBE_VALUE}",
            "shell",
        ]
        started = time.monotonic()
        result = runner.run(args, timeout=180.0)
        create_s = time.monotonic() - started
        journal.record(
            f"sbx create: exit={result.exit_code} за {create_s:.2f} с; "
            f"stdout={sanitize(result.stdout.strip())[:400]!r}; "
            f"stderr={sanitize(result.stderr.strip())[:400]!r}"
        )
        summary["create"] = {
            "exit": result.exit_code,
            "elapsed_s": create_s,
            "stdout": sanitize(result.stdout.strip()),
            "stderr": sanitize(result.stderr.strip()),
        }
        pairs = list_sandboxes(client, journal, "после создания: ls")
        created = any(name == PROBE_ENV for name, _ in pairs)
        summary["created"] = created
        if result.exit_code != 0 or not created:
            raise RuntimeError("песочница не создана")

        journal.record("=== Пункт 5: проверка переменной через sbx exec ===")
        started = time.monotonic()
        exec_res = runner.run(
            [sbx_path, "exec", PROBE_ENV, "--", "printenv", PROBE_VAR],
            timeout=60.0,
        )
        journal.record(
            f"sbx exec printenv: exit={exec_res.exit_code} за {time.monotonic() - started:.2f} с; "
            f"stdout={exec_res.stdout.strip()!r}; stderr={sanitize(exec_res.stderr.strip())[:200]!r}"
        )
        summary["exec_printenv"] = {
            "exit": exec_res.exit_code,
            "stdout": exec_res.stdout.strip(),
            "stderr": sanitize(exec_res.stderr.strip()),
            "found": PROBE_VALUE in exec_res.stdout,
        }

        journal.record("=== Пункт 8: env внутри песочницы ===")
        env_res = runner.run([sbx_path, "exec", PROBE_ENV, "--", "env"], timeout=60.0)
        env = parse_env_dump(env_res.stdout)
        shown = {}
        for name in SHOWN_ENV_VARS:
            if name in env:
                shown[name] = safe_env_value(name, env[name])
            else:
                shown[name] = None
        trust = {
            name: (safe_env_value(name, env[name]) if name in env else None)
            for name in TRUST_VARS
        }
        journal.record(
            f"sbx exec env: exit={env_res.exit_code}, переменных {len(env)}; "
            f"stderr={sanitize(env_res.stderr.strip())[:200]!r}"
        )
        for name, value in shown.items():
            state = "не задана" if value is None else value
            journal.record(f"  {name}={state}")
        summary["env"] = {
            "exit": env_res.exit_code,
            "count": len(env),
            "trust": trust,
            "shown": shown,
        }

        journal.record("=== Пункт 5: остановка и запуск sbx run --name в PTY ===")
        started = time.monotonic()
        stop_res = runner.run([sbx_path, "stop", PROBE_ENV], timeout=60.0)
        stop_s = time.monotonic() - started
        journal.record(
            f"sbx stop: exit={stop_res.exit_code} за {stop_s:.2f} с; "
            f"вывод={sanitize((stop_res.stdout + stop_res.stderr).strip())[:200]!r}"
        )
        summary["stop"] = {
            "exit": stop_res.exit_code,
            "elapsed_s": stop_s,
            "out": sanitize((stop_res.stdout + stop_res.stderr).strip()),
        }
        pairs = list_sandboxes(client, journal, "после остановки: ls")
        summary["status_after_stop"] = dict(pairs).get(PROBE_ENV)
        summary["pty"] = run_pty_session(sbx_path, journal)
    except Exception as exc:  # noqa: BLE001 — итог должен быть записан
        journal.record(f"ОШИБКА: {type(exc).__name__}: {exc}")
        summary["error"] = f"{type(exc).__name__}: {exc}"
    finally:
        if created or summary.get("created"):
            summary["cleanup"] = cleanup_sandbox(runner, client, sbx_path, journal)
        else:
            list_sandboxes(client, journal, "очистка не требуется, ls")
        final_pairs = list_sandboxes(client, journal, "после очистки: ls")
        summary["final"] = [list(pair) for pair in final_pairs]
        journal.record(
            f"сверка с базой: {'совпадает' if final_pairs == baseline else 'РАСХОЖДЕНИЕ'}"
        )
        # Побочный эффект: мог ли появиться новый тег шаблона.
        try:
            after_tpl = runner.run(
                [sbx_path, "template", "ls", "--format", "json"], timeout=60.0
            )
            if after_tpl.exit_code == 0:
                items = json.loads(after_tpl.stdout)
                refs = sorted(
                    {
                        f"{item.get('repository')}:{item.get('tag')}"
                        for item in items
                        if isinstance(item, dict)
                    }
                )
                summary["templates_after"] = refs
        except Exception as exc:  # noqa: BLE001
            journal.record(f"template ls после: {type(exc).__name__}: {exc}")

    summary_path = log_dir / f"run_env_{datetime.now():%Y%m%d_%H%M%S}.json"
    summary_path.write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    journal.record(f"итоговая сводка: {summary_path}")
    journal.close()
    ok = bool(
        summary.get("point4", {}).get("ok")
        and summary.get("created")
        and summary.get("exec_printenv", {}).get("found")
        and summary.get("pty", {}).get("prompt")
        and summary.get("pty", {}).get("printenv_found")
        and summary.get("final") == summary.get("baseline")
    )
    print("ИТОГ run_env:", "успех" if ok else "ЕСТЬ ОТКЛОНЕНИЯ/ОШИБКА")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
