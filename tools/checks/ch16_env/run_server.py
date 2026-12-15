"""CH-08 (и пункт 6 CH-16): время ответа сервера агента после кика с NO_PROXY.

Три запуска на холодной песочнице ``sbxstudio-probe-ch16-srv`` из локального
шаблона с ``flavor: opencode``:
- создание ``sbx create --template <ref> --pull never shell``;
- публикация порта ``sbx port publish ... 4096:4096``;
- снимок ``sbx policy log --json --limit 100`` до кика;
- кик через настоящий ``ProcessRunner``:
  ``sbx exec -e NO_PROXY=... -e no_proxy=... <имя> -- bash -lc "echo kicked"``
  с таймаутом 60 с (не вернулась — дерево отменяется);
- опрос ``http://127.0.0.1:4096/`` через ``http.client`` (без системного
  прокси) с интервалом 0,25 с до кода 200, не дольше 180 с от старта кика;
- один запрос к маршруту API ``/config`` после ответа;
- снимок ``sbx policy log --json --limit 100`` после;
- очистка: ``sbx stop`` и ``sbx rm --force``.

Полный журнал — во временном каталоге, в репозиторий не входит. Песочницы
``dotnet10`` и ``sbx-kit-builder`` не трогаются.

Запуск из корня рабочего дерева:

    uv run --project core python -u tools/checks/ch16_env/run_server.py
"""

from __future__ import annotations

import http.client
import json
import shutil
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "core"))
sys.path.insert(0, str(REPO_ROOT / "tools" / "checks" / "ch03_pty"))

from pty_util import redact
from sbx_studio.platform.processes import ProcessHandle, ProcessRunner

PROBE_NAME = "sbxstudio-probe-ch16-srv"
NO_PROXY_VALUE = "localhost,127.0.0.1,::1,gateway.docker.internal,0.0.0.0"
RUNS = 3
KICK_TIMEOUT_S = 60.0
POLL_INTERVAL_S = 0.25
POLL_LIMIT_S = 180.0
SERVER_HOST = "127.0.0.1"
SERVER_PORT = 4096
API_PATH = "/config"
MIN_TEMPLATE_BYTES = 10_000_000


def sanitize(text: str) -> str:
    return redact(text)


class Journal:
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


def run_capture(
    runner: ProcessRunner,
    journal: Journal,
    label: str,
    args: list[str],
    timeout: float = 60.0,
) -> tuple[int | None, str, str, float]:
    started = time.monotonic()
    result = runner.run(args, timeout=timeout)
    elapsed = time.monotonic() - started
    journal.record(
        f"$ {label}: exit={result.exit_code} timed_out={result.timed_out} "
        f"за {elapsed:.2f} с"
    )
    if result.stdout.strip():
        journal.record("  stdout: " + sanitize(result.stdout.strip())[:500])
    if result.stderr.strip():
        journal.record("  stderr: " + sanitize(result.stderr.strip())[:500])
    return result.exit_code, result.stdout, result.stderr, elapsed


def list_sandboxes(
    runner: ProcessRunner, sbx_path: str, journal: Journal, label: str
) -> list[tuple[str, str]] | None:
    result = runner.run([sbx_path, "ls", "--format", "json"], timeout=60.0)
    if result.exit_code != 0:
        journal.record(
            f"{label}: sbx ls exit={result.exit_code} "
            f"{sanitize(result.stderr.strip())[:200]}"
        )
        return None
    try:
        items = json.loads(result.stdout)
    except ValueError as exc:
        journal.record(f"{label}: sbx ls JSON не разобран: {exc}")
        return None
    pairs = [
        (str(x.get("name", "")), str(x.get("status", "")))
        for x in items
        if isinstance(x, dict)
    ]
    journal.record(f"{label}: {pairs}")
    return pairs


def select_server_template(
    runner: ProcessRunner, sbx_path: str, journal: Journal
) -> dict[str, Any] | None:
    result = runner.run([sbx_path, "template", "ls", "--format", "json"], timeout=60.0)
    if result.exit_code != 0:
        journal.record(f"template ls: exit={result.exit_code}")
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
        if item.get("flavor") != "opencode":
            continue
        if not repo or not tag or size < MIN_TEMPLATE_BYTES:
            continue
        if repo.endswith("sbx-kit-src"):
            continue
        candidates.append(
            {
                "ref": f"{repo}:{tag}",
                "size": size,
                "digest": str(item.get("digest") or item.get("id") or ""),
                "local_registry": repo.startswith("127.0.0.1:8083/"),
            }
        )
    # Сначала шаблоны локального реестра стенда (пример из задания), затем прочие;
    # внутри группы — по размеру.
    local = [c for c in candidates if c["local_registry"]]
    pool = local or candidates
    pool.sort(key=lambda c: (c["size"], c["ref"]))
    if not pool:
        journal.record("шаблон с flavor=opencode не найден")
        return None
    journal.record(
        "кандидаты flavor=opencode (локальный реестр): "
        + ", ".join(f"{c['ref']} ({c['size'] / 1024 / 1024:.0f} МБ)" for c in local[:6])
    )
    chosen = pool[0]
    journal.record(
        f"выбран шаблон: {chosen['ref']} ({chosen['size'] / 1024 / 1024:.1f} МБ, "
        f"digest {chosen['digest'][:23]}…)"
    )
    return chosen


def template_refs(runner: ProcessRunner, sbx_path: str) -> list[str]:
    result = runner.run([sbx_path, "template", "ls", "--format", "json"], timeout=60.0)
    if result.exit_code != 0:
        return []
    try:
        items = json.loads(result.stdout)
    except ValueError:
        return []
    return sorted(
        {
            f"{item.get('repository')}:{item.get('tag')}"
            for item in items
            if isinstance(item, dict) and item.get("repository") and item.get("tag")
        }
    )


def policy_rule_ids(runner: ProcessRunner, sbx_path: str) -> list[str]:
    result = runner.run([sbx_path, "policy", "ls", "--json"], timeout=60.0)
    if result.exit_code != 0:
        return []
    try:
        data = json.loads(result.stdout)
    except ValueError:
        return []
    rules = data.get("rules", []) if isinstance(data, dict) else []
    return sorted(
        str(item.get("policy_id") or item.get("id") or "")
        for item in rules
        if isinstance(item, dict)
    )


def policy_snapshot(
    runner: ProcessRunner, sbx_path: str, journal: Journal, label: str
) -> dict[str, Any]:
    result = runner.run(
        [sbx_path, "policy", "log", "--json", "--limit", "100"], timeout=60.0
    )
    snapshot: dict[str, Any] = {"exit": result.exit_code, "entries": []}
    if result.exit_code != 0:
        snapshot["error"] = sanitize(result.stderr.strip())[:300]
        journal.record(
            f"{label}: policy log exit={result.exit_code}: {snapshot['error']}"
        )
        return snapshot
    try:
        data = json.loads(result.stdout)
    except ValueError as exc:
        snapshot["error"] = f"JSON: {exc}"
        journal.record(f"{label}: policy log JSON не разобран: {exc}")
        return snapshot
    entries: list[dict[str, Any]] = []
    for bucket in ("allowed", "blocked"):
        for item in data.get(bucket, []) if isinstance(data, dict) else []:
            if not isinstance(item, dict):
                continue
            entries.append(
                {
                    "bucket": bucket,
                    "sandbox_id": str(
                        item.get("sandbox_id") or item.get("sandboxId") or ""
                    ),
                    "host": str(item.get("host") or ""),
                    "count": int(item.get("count") or 0),
                    "proxy_type": str(
                        item.get("proxy_type") or item.get("proxyType") or ""
                    ),
                    "rule": str(item.get("rule") or ""),
                    "reason": str(item.get("reason") or ""),
                }
            )
    snapshot["entries"] = entries
    noise = [e for e in entries if "0.0.0.0" in e["host"]]
    snapshot["count"] = len(entries)
    snapshot["noise"] = noise
    journal.record(
        f"{label}: policy log: записей {len(entries)} (allowed/blocked вместе), "
        f"с хостом 0.0.0.0: {len(noise)}"
    )
    for entry in noise[:10]:
        journal.record(
            f"  {entry['bucket']} {entry['sandbox_id'][:8]} host={entry['host']} "
            f"count={entry['count']} reason={entry['reason'][:80]}"
        )
    return snapshot


def diff_policy(
    before: list[dict[str, Any]], after: list[dict[str, Any]]
) -> dict[str, Any]:
    def key(entry: dict[str, Any]) -> tuple[str, str, str]:
        return (entry["bucket"], entry["sandbox_id"], entry["host"])

    before_map: dict[tuple[str, str, str], int] = {}
    for entry in before:
        k = key(entry)
        before_map[k] = before_map.get(k, 0) + int(entry["count"])
    new_entries: list[dict[str, Any]] = []
    noise_new: list[dict[str, Any]] = []
    increased: list[dict[str, Any]] = []
    for entry in after:
        k = key(entry)
        if k not in before_map:
            new_entries.append(entry)
            if "0.0.0.0" in entry["host"]:
                noise_new.append(entry)
        else:
            # Записи агрегированы; если та же строка уже была, смотрим прирост счётчика.
            pass
    # Учитываем прирост счётчика по существующим строкам отдельно.
    after_map: dict[tuple[str, str, str], int] = {}
    for entry in after:
        k = key(entry)
        after_map[k] = after_map.get(k, 0) + int(entry["count"])
    for k, after_count in after_map.items():
        if k in before_map and after_count > before_map[k]:
            increased.append(
                {
                    "bucket": k[0],
                    "sandbox_id": k[1],
                    "host": k[2],
                    "delta": after_count - before_map[k],
                }
            )
    return {
        "new_entries": new_entries,
        "new_count_rows": len(new_entries),
        "new_count_sum": sum(int(e["count"]) for e in new_entries),
        "noise_new": noise_new,
        "noise_new_rows": len(noise_new),
        "noise_new_sum": sum(int(e["count"]) for e in noise_new),
        "increased": increased,
        "increased_rows": len(increased),
    }


def http_get(path: str, timeout: float) -> tuple[int | None, float, str | None]:
    started = time.monotonic()
    conn = http.client.HTTPConnection(SERVER_HOST, SERVER_PORT, timeout=timeout)
    try:
        conn.request("GET", path)
        response = conn.getresponse()
        response.read(2048)
        return response.status, time.monotonic() - started, None
    except Exception as exc:  # noqa: BLE001 — сеть/отказ соединения
        return None, time.monotonic() - started, f"{type(exc).__name__}: {exc}"
    finally:
        conn.close()


def run_one(
    index: int,
    runner: ProcessRunner,
    sbx_path: str,
    template_ref: str,
    journal: Journal,
) -> dict[str, Any]:
    label = f"R{index}"
    journal.record(f"=== Запуск {index} ({label}) ===")
    out: dict[str, Any] = {"run": index}
    # Остатки прошлого прогона не должны мешать.
    existing = list_sandboxes(runner, sbx_path, journal, f"{label}: ls до создания")
    if existing and any(name == PROBE_NAME for name, _ in existing):
        journal.record(f"{label}: найдена прежняя {PROBE_NAME} — удаляем")
        cleanup_sandbox(runner, sbx_path, journal, label)

    create_args = [
        sbx_path,
        "create",
        "--name",
        PROBE_NAME,
        "--template",
        template_ref,
        "--pull",
        "never",
        "shell",
    ]
    started = time.monotonic()
    create = runner.run(create_args, timeout=180.0)
    create_s = time.monotonic() - started
    journal.record(f"{label}: create exit={create.exit_code} за {create_s:.2f} с")
    if create.stdout.strip():
        journal.record("  stdout: " + sanitize(create.stdout.strip())[:400])
    if create.stderr.strip():
        journal.record("  stderr: " + sanitize(create.stderr.strip())[:400])
    out["create"] = {
        "exit": create.exit_code,
        "elapsed_s": create_s,
        "stdout": sanitize(create.stdout.strip()),
        "stderr": sanitize(create.stderr.strip()),
    }
    after_create = list_sandboxes(
        runner, sbx_path, journal, f"{label}: ls после создания"
    )
    out["create_present"] = bool(
        after_create and any(name == PROBE_NAME for name, _ in after_create)
    )
    if create.exit_code != 0 or not out["create_present"]:
        out["error"] = "песочница не создана"
        cleanup_sandbox(runner, sbx_path, journal, label)
        return out

    publish_args = [
        sbx_path,
        "port",
        "publish",
        PROBE_NAME,
        f"{SERVER_PORT}:{SERVER_PORT}",
    ]
    started = time.monotonic()
    publish = runner.run(publish_args, timeout=60.0)
    out["publish"] = {
        "exit": publish.exit_code,
        "elapsed_s": time.monotonic() - started,
        "stdout": sanitize(publish.stdout.strip()),
        "stderr": sanitize(publish.stderr.strip()),
    }
    journal.record(
        f"{label}: port publish exit={publish.exit_code} за {out['publish']['elapsed_s']:.2f} с; "
        f"{sanitize((publish.stdout + publish.stderr).strip())[:200]!r}"
    )
    port_ls = runner.run(
        [sbx_path, "port", "ls", PROBE_NAME, "--format", "json"], timeout=60.0
    )
    out["port_ls"] = {
        "exit": port_ls.exit_code,
        "stdout": port_ls.stdout.strip()[:600],
        "stderr": sanitize(port_ls.stderr.strip())[:200],
    }
    journal.record(
        f"{label}: port ls exit={port_ls.exit_code} {port_ls.stdout.strip()[:300]}"
    )

    before = policy_snapshot(runner, sbx_path, journal, f"{label}: policy log до кика")
    out["before"] = {
        "exit": before.get("exit"),
        "count": before.get("count", 0),
        "noise_count": len(before.get("noise", [])),
        "entries": before.get("entries", []),
        "error": before.get("error"),
    }

    kick_args = [
        sbx_path,
        "exec",
        "-e",
        f"NO_PROXY={NO_PROXY_VALUE}",
        "-e",
        f"no_proxy={NO_PROXY_VALUE}",
        PROBE_NAME,
        "--",
        "bash",
        "-lc",
        "echo kicked",
    ]
    journal.record(f"{label}: кик: {' '.join(kick_args)}")
    kick_start = time.monotonic()
    handle: ProcessHandle = runner.start(kick_args)
    kick_result = None
    kick_cancel_time: float | None = None
    kick_end_time: float | None = None

    def poll_kick(now: float) -> None:
        nonlocal kick_result, kick_cancel_time, kick_end_time
        if kick_result is not None:
            return
        try:
            kick_result = handle.wait(timeout=0)
            kick_end_time = kick_end_time or now - kick_start
            return
        except TimeoutError:
            pass
        if kick_cancel_time is None and now - kick_start >= KICK_TIMEOUT_S:
            journal.record(
                f"{label}: кик не вернулся за {KICK_TIMEOUT_S:.0f} с — отменяем дерево"
            )
            handle.cancel()
            kick_cancel_time = now - kick_start
            kick_result = handle.wait()
            kick_end_time = now - kick_start

    # Сразу начинаем опрос адреса; кик идёт в фоне и управляется общим таймаутом 60 с.
    poll_started = time.monotonic()
    attempt = 0
    first_response: dict[str, Any] | None = None
    status_200_at: float | None = None
    codes_seen: list[int] = []
    last_error: str | None = None
    poll_error_count = 0
    while True:
        now = time.monotonic()
        elapsed = now - kick_start
        poll_kick(now)
        if elapsed >= POLL_LIMIT_S:
            break
        attempt += 1
        status, _req_elapsed, error = http_get("/", timeout=0.5)
        now2 = time.monotonic()
        poll_kick(now2)
        if status is not None:
            if first_response is None:
                first_response = {
                    "code": status,
                    "elapsed_s": now2 - kick_start,
                }
            if status not in codes_seen:
                codes_seen.append(status)
            if status == 200:
                status_200_at = now2 - kick_start
                break
        else:
            poll_error_count += 1
            last_error = error
        # Интервал между попытками 0,25 с; таймаут кика проверяем и во сне.
        sleep_until = time.monotonic() + POLL_INTERVAL_S
        while time.monotonic() < sleep_until:
            poll_kick(time.monotonic())
            remaining = sleep_until - time.monotonic()
            if remaining > 0:
                time.sleep(min(0.05, remaining))
    poll_elapsed = time.monotonic() - poll_started
    journal.record(
        f"{label}: опрос /: попыток {attempt}, код 200={'да' if status_200_at is not None else 'нет'}, "
        f"время от старта кика {status_200_at if status_200_at is not None else -1:.2f} с; "
        f"коды={codes_seen}, ошибок соединения {poll_error_count}, последняя={last_error}"
    )
    if first_response:
        journal.record(
            f"{label}: первый HTTP-ответ: код {first_response['code']} через "
            f"{first_response['elapsed_s']:.2f} с"
        )

    # Дожидаемся/отменяем кик (не позже 60 с), чтобы зафиксировать его итог.
    while kick_result is None:
        now = time.monotonic()
        poll_kick(now)
        if kick_result is None:
            time.sleep(0.05)
    if kick_end_time is None:
        kick_end_time = time.monotonic() - kick_start
    kick_out: dict[str, Any] = {
        "exit_code": kick_result.exit_code,
        "cancelled": kick_result.cancelled,
        "timed_out": kick_result.timed_out,
        "duration_ms": kick_result.duration_ms,
        "stdout": sanitize(kick_result.stdout.strip())[:500],
        "stderr": sanitize(kick_result.stderr.strip())[:500],
        "cancelled_by_script": kick_cancel_time is not None,
        "cancel_at_s": kick_cancel_time,
        "end_wall_s": kick_end_time,
    }
    journal.record(
        f"{label}: кик итог: exit={kick_out['exit_code']} cancelled={kick_out['cancelled']} "
        f"timed_out={kick_out['timed_out']} duration_ms={kick_out['duration_ms']} "
        f"отменён скриптом={kick_out['cancelled_by_script']} wall={kick_end_time:.2f} с; "
        f"stdout={kick_out['stdout']!r}; stderr={kick_out['stderr']!r}"
    )

    api_out: dict[str, Any] = {}
    if status_200_at is not None:
        api_status, api_elapsed, api_error = http_get(API_PATH, timeout=5.0)
        api_out = {
            "path": API_PATH,
            "code": api_status,
            "elapsed_s": api_elapsed,
            "error": api_error,
        }
        journal.record(
            f"{label}: GET {API_PATH}: код={api_status} за {api_elapsed:.2f} с, ошибка={api_error}"
        )
    else:
        journal.record(
            f"{label}: ответ 200 не получен — запрос к {API_PATH} не выполнялся"
        )

    after = policy_snapshot(runner, sbx_path, journal, f"{label}: policy log после")
    diff = diff_policy(before.get("entries", []), after.get("entries", []))
    out.update(
        {
            "kick": kick_out,
            "poll": {
                "attempts": attempt,
                "elapsed_s": poll_elapsed,
                "status_200_at_s": status_200_at,
                "first_response": first_response,
                "codes_seen": codes_seen,
                "last_error": last_error,
                "limit_s": POLL_LIMIT_S,
                "interval_s": POLL_INTERVAL_S,
            },
            "api": api_out,
            "after": {
                "exit": after.get("exit"),
                "count": after.get("count", 0),
                "noise_count": len(after.get("noise", [])),
                "entries": after.get("entries", []),
                "error": after.get("error"),
            },
            "diff": diff,
        }
    )
    journal.record(
        f"{label}: новые записи policy log: строк {diff['new_count_rows']} "
        f"(суммарно обращений {diff['new_count_sum']}), из них с 0.0.0.0: "
        f"строк {diff['noise_new_rows']} (обращений {diff['noise_new_sum']}), "
        f"прирост существующих строк: {diff['increased_rows']}"
    )
    for entry in diff["new_entries"][:20]:
        journal.record(
            f"  новая: {entry['bucket']} host={entry['host']} count={entry['count']} "
            f"reason={entry['reason'][:80]}"
        )
    for entry in diff["increased"][:10]:
        journal.record(
            f"  прирост: {entry['bucket']} host={entry['host']} delta={entry['delta']}"
        )

    out["cleanup"] = cleanup_sandbox(runner, sbx_path, journal, label)
    return out


def cleanup_sandbox(
    runner: ProcessRunner, sbx_path: str, journal: Journal, label: str
) -> dict[str, Any]:
    pairs = list_sandboxes(runner, sbx_path, journal, f"{label}: ls перед очисткой")
    if not pairs or not any(name == PROBE_NAME for name, _ in pairs):
        journal.record(f"{label}: {PROBE_NAME} нет — очистка не требуется")
        return {"present": False}
    stop = runner.run([sbx_path, "stop", PROBE_NAME], timeout=60.0)
    rm = runner.run([sbx_path, "rm", "--force", PROBE_NAME], timeout=60.0)
    journal.record(
        f"{label}: очистка stop exit={stop.exit_code} "
        f"{sanitize((stop.stdout + stop.stderr).strip())[:150]!r}; "
        f"rm --force exit={rm.exit_code} "
        f"{sanitize((rm.stdout + rm.stderr).strip())[:150]!r}"
    )
    return {
        "present": True,
        "stop_exit": stop.exit_code,
        "stop_out": sanitize((stop.stdout + stop.stderr).strip()),
        "rm_exit": rm.exit_code,
        "rm_out": sanitize((rm.stdout + rm.stderr).strip()),
    }


def main() -> int:
    sbx_path = shutil.which("sbx")
    if not sbx_path:
        print("FAIL: sbx не найден в PATH")
        return 2
    log_dir = Path(tempfile.gettempdir()) / "sbxlab-ch16"
    log_path = log_dir / f"run_server_{datetime.now():%Y%m%d_%H%M%S}.log"
    journal = Journal(log_path)
    journal.record("=== CH-08 / CH-16 п.6: run_server.py ===")
    journal.record(f"журнал: {log_path}")
    runner = ProcessRunner()
    summary: dict[str, Any] = {"runs": []}
    baseline = list_sandboxes(runner, sbx_path, journal, "база: ls")
    summary["baseline"] = baseline
    templates_before = template_refs(runner, sbx_path)
    rules_before = policy_rule_ids(runner, sbx_path)
    journal.record(
        f"база: шаблонов {len(templates_before)}, правил политики {len(rules_before)}"
    )
    template = select_server_template(runner, sbx_path, journal)
    summary["template"] = template
    try:
        if template is None:
            raise RuntimeError("подходящий шаблон flavor=opencode не найден")
        for index in range(1, RUNS + 1):
            summary["runs"].append(
                run_one(index, runner, sbx_path, str(template["ref"]), journal)
            )
            # Дать демону завершить удаление перед следующим запуском.
            time.sleep(0.5)
    except Exception as exc:  # noqa: BLE001 — итог должен быть записан
        journal.record(f"ОШИБКА: {type(exc).__name__}: {exc}")
        summary["error"] = f"{type(exc).__name__}: {exc}"
    finally:
        cleanup_sandbox(runner, sbx_path, journal, "финальная")
        final_pairs = list_sandboxes(runner, sbx_path, journal, "после очистки: ls")
        summary["final"] = final_pairs
        summary["baseline_restored"] = final_pairs == baseline
        journal.record(
            f"сверка с базой: {'совпадает' if final_pairs == baseline else 'РАСХОЖДЕНИЕ'}"
        )
        templates_after = template_refs(runner, sbx_path)
        rules_after = policy_rule_ids(runner, sbx_path)
        added_templates = sorted(set(templates_after) - set(templates_before))
        removed_templates = sorted(set(templates_before) - set(templates_after))
        added_rules = sorted(set(rules_after) - set(rules_before))
        removed_rules = sorted(set(rules_before) - set(rules_after))
        summary["side_effects"] = {
            "templates_added": added_templates,
            "templates_removed": removed_templates,
            "rules_added": added_rules,
            "rules_removed": removed_rules,
        }
        journal.record(
            f"побочные эффекты: шаблоны +{added_templates} -{removed_templates}; "
            f"правила +{added_rules} -{removed_rules}"
        )

    summary_path = log_dir / f"run_server_{datetime.now():%Y%m%d_%H%M%S}.json"
    summary_path.write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    journal.record(f"итоговая сводка: {summary_path}")
    journal.close()
    runs_ok = len(summary.get("runs", [])) == RUNS and all(
        "error" not in run and run.get("api", {}).get("code") is not None
        for run in summary.get("runs", [])
    )
    print(
        "ИТОГ run_server:",
        "данные собраны" if runs_ok else "ЕСТЬ ОШИБКИ/НЕПОЛНЫЕ ДАННЫЕ",
    )
    return 0 if runs_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
