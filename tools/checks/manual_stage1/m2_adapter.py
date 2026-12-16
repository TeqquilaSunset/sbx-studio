# -*- coding: utf-8 -*-
"""M-2: вызовы адаптера против терминала (9.3.5).

Для каждой команды ранних экранов — ``version``, ``ls``, ``template ls``,
``policy ls``, ``policy log``, ``secret ls``, ``diagnose`` — одно и то же
выражение выполняется дважды:

1. через настоящий клиент ``SbxClient`` с настоящим ``ProcessRunner``;
2. напрямую ``sbx <cmd> --json`` тем же ``ProcessRunner`` (сырой JSON терминала).

Сравниваются существенные поля: число записей, имена/идентификаторы, версии,
состояния. Значения ключей не печатаются и не сравниваются — только имена и
количество (NFR-SEC-07).

Запуск из корня репозитория:

    uv run --project core python tools/checks/manual_stage1/m2_adapter.py

Вывод — сводка по каждой команде: «совпадает» или точное расхождение.
Код возврата 0 — все команды совпали.
"""

from __future__ import annotations

import json
import sys
from dataclasses import dataclass
from typing import Any

from sbx_studio.platform.processes import ProcessRunner
from sbx_studio.sbx.client import (
    SbxClient,
    diagnose_args as _diagnose_args,
    list_sandboxes_args,
    list_templates_args,
    policy_list_args,
    policy_log_args,
    version_args,
)
from sbx_studio.sbx.commands.secrets import list_secrets_args

COMMANDS = (
    "version",
    "ls",
    "template ls",
    "policy ls",
    "policy log",
    "secret ls",
    "diagnose",
)


@dataclass
class Outcome:
    command: str
    matched: bool
    client_summary: str
    terminal_summary: str
    mismatches: list[str]


def _summarize_list(items: list[dict[str, Any]], keys: tuple[str, ...]) -> str:
    return f"{len(items)} шт.: " + ", ".join(
        "/".join(str(item.get(key, "")) for key in keys) for item in items[:20]
    )


def _raw(runner: ProcessRunner, args: list[str]) -> Any:
    """Прямой вызов ``sbx …`` тем же раннером; возвращает разобранный JSON."""
    handle = runner.start(["sbx", *args], timeout=60.0)
    result = handle.wait()
    if result.exit_code != 0:
        raise RuntimeError(f"sbx {' '.join(args)} exited with {result.exit_code}")
    return json.loads(result.stdout)


def check_version(client: SbxClient, runner: ProcessRunner) -> Outcome:
    parsed = client.version()
    raw = _raw(runner, version_args())
    mismatches: list[str] = []
    for group, keys in (
        ("client", ("version", "revision", "buildId")),
        ("server", ("state", "version", "revision", "buildId", "apiVersion")),
    ):
        for key in keys:
            left = getattr(parsed, group, None)
            left_value = getattr(left, key, "") if left is not None else ""
            right_value = str(raw.get(group, {}).get(key, ""))
            if str(left_value) != right_value:
                mismatches.append(f"{group}.{key}: клиент={left_value!r} терминал={right_value!r}")
    summary = (
        f"client {parsed.client.version} (build {parsed.client.build_id}), "
        f"server {parsed.server.state} {parsed.server.version}"
    )
    return Outcome("version", not mismatches, summary, summary, mismatches)


def check_ls(client: SbxClient, runner: ProcessRunner) -> Outcome:
    parsed = client.list_sandboxes()
    raw = _raw(runner, list_sandboxes_args())
    raw_items = raw if isinstance(raw, list) else raw.get("sandboxes", raw.get("items", []))
    mismatches: list[str] = []
    if len(parsed) != len(raw_items):
        mismatches.append(f"число: клиент={len(parsed)} терминал={len(raw_items)}")
    client_pairs = sorted((s.name, s.id, s.status) for s in parsed)
    raw_pairs = sorted(
        (
            str(item.get("name", "")),
            str(item.get("id", "")),
            str(item.get("status", "") or item.get("state", "")),
        )
        for item in raw_items
    )
    if client_pairs != raw_pairs:
        mismatches.append(f"пары (имя/id/статус) различаются: {client_pairs} vs {raw_pairs}")
    summary = _summarize_list(raw_items, ("name", "status"))
    return Outcome("ls", not mismatches, summary, summary, mismatches)


def check_templates(client: SbxClient, runner: ProcessRunner) -> Outcome:
    parsed = client.list_templates()
    raw = _raw(runner, list_templates_args())
    raw_items = raw if isinstance(raw, list) else raw.get("templates", raw.get("images", []))
    # Тот же фильтр служебных образов, что применяет клиент, — на сырых записях.
    service_prefixes = ("sandbox-kit-assembled", "sbx-kit-src")
    filtered_raw = [
        item
        for item in raw_items
        if not any(
            str(item.get("repository", "")).endswith(prefix) for prefix in service_prefixes
        )
    ]
    mismatches: list[str] = []
    if len(parsed) != len(filtered_raw):
        mismatches.append(
            f"число после фильтра служебных: клиент={len(parsed)} терминал={len(filtered_raw)}"
        )
    client_ids = sorted(t.id for t in parsed)
    raw_ids = sorted(str(item.get("id", "")) for item in filtered_raw)
    if client_ids != raw_ids:
        mismatches.append(f"id различаются: клиент={client_ids} терминал={raw_ids}")
    summary = f"{len(raw_items)} шаблонов в терминале, {len(parsed)} после фильтра служебных"
    return Outcome("template ls", not mismatches, summary, summary, mismatches)


def check_policy_list(client: SbxClient, runner: ProcessRunner) -> Outcome:
    parsed = client.policy_list()
    raw = _raw(runner, policy_list_args())
    raw_rules = raw.get("rules", []) if isinstance(raw, dict) else raw
    mismatches: list[str] = []
    if len(parsed.rules) != len(raw_rules):
        mismatches.append(f"число правил: клиент={len(parsed.rules)} терминал={len(raw_rules)}")
    client_ids = sorted(r.policy_id or r.id for r in parsed.rules)
    raw_ids = sorted(
        str(item.get("policy_id", "") or item.get("id", "")) for item in raw_rules
    )
    if client_ids != raw_ids:
        mismatches.append("набор идентификаторов правил различается")
    summary = f"{len(raw_rules)} правил"
    return Outcome("policy ls", not mismatches, summary, summary, mismatches)


def check_policy_log(client: SbxClient, runner: ProcessRunner) -> Outcome:
    limit = 20
    parsed = client.policy_log(limit)
    raw = _raw(runner, policy_log_args(limit))
    mismatches: list[str] = []
    for bucket in ("allowed", "blocked"):
        left = getattr(parsed, bucket)
        right = raw.get(bucket, []) if isinstance(raw, dict) else []
        if len(left) != len(right):
            mismatches.append(f"{bucket}: клиент={len(left)} терминал={len(right)}")
            continue
        left_pairs = sorted((e.sandbox_id, e.host, e.count) for e in left)
        right_pairs = sorted(
            (
                str(item.get("sandboxId", "") or item.get("sandbox_id", "")),
                str(item.get("host", "")),
                int(item.get("count", 0) or 0),
            )
            for item in right
        )
        if left_pairs != right_pairs:
            mismatches.append(f"{bucket}: записи (песочница/хост/счёт) различаются")
    summary = (
        f"allowed {len(raw.get('allowed', []) if isinstance(raw, dict) else [])}, "
        f"blocked {len(raw.get('blocked', []) if isinstance(raw, dict) else [])}"
    )
    return Outcome("policy log", not mismatches, summary, summary, mismatches)


def check_secrets(client: SbxClient, runner: ProcessRunner) -> Outcome:
    """Сравнивает имена и количество; значения ключей не печатаются."""
    parsed = client.list_secrets()
    raw = _raw(runner, list_secrets_args(None))
    mismatches: list[str] = []
    raw_services = raw.get("secrets", []) if isinstance(raw, dict) else []
    raw_custom = raw.get("customSecrets", raw.get("custom_secrets", [])) if isinstance(raw, dict) else []
    if len(parsed.secrets) != len(raw_services):
        mismatches.append(f"служебные: клиент={len(parsed.secrets)} терминал={len(raw_services)}")
    if len(parsed.custom_secrets) != len(raw_custom):
        mismatches.append(
            f"пользовательские: клиент={len(parsed.custom_secrets)} терминал={len(raw_custom)}"
        )
    client_names = sorted(s.name for s in parsed.secrets)
    raw_names = sorted(str(item.get("name", "")) for item in raw_services)
    if client_names != raw_names:
        mismatches.append("имена служебных ключей различаются")
    client_envs = sorted(s.env for s in parsed.custom_secrets)
    raw_envs = sorted(
        str(item.get("env", "") or item.get("placeholder", "")) for item in raw_custom
    )
    if client_envs != raw_envs:
        mismatches.append("имена переменных пользовательских ключей различаются")
    # Число — единственное, что попадает в отчёт; имена не нужны в выводе.
    summary = (
        f"служебных {len(parsed.secrets)}, пользовательских {len(parsed.custom_secrets)}, "
        f"только в окружении {parsed.env_only_count}"
    )
    return Outcome("secret ls", not mismatches, summary, summary, mismatches)


def check_diagnose(client: SbxClient, runner: ProcessRunner) -> Outcome:
    parsed = client.diagnose()
    raw = _raw(runner, _diagnose_args())
    raw_checks = raw.get("checks", []) if isinstance(raw, dict) else []
    raw_summary = raw.get("summary", {}) if isinstance(raw, dict) else {}
    mismatches: list[str] = []
    if len(parsed.checks) != len(raw_checks):
        mismatches.append(f"число проверок: клиент={len(parsed.checks)} терминал={len(raw_checks)}")
    client_ids = sorted(c.id for c in parsed.checks)
    raw_ids = sorted(str(item.get("id", "")) for item in raw_checks)
    if client_ids != raw_ids:
        mismatches.append("набор идентификаторов проверок различается")
    raw_pass = int(raw_summary.get("pass", 0) or 0)
    raw_warn = int(raw_summary.get("warn", 0) or 0)
    raw_fail = int(raw_summary.get("fail", 0) or 0)
    if (parsed.summary.passed, parsed.summary.warn, parsed.summary.fail) != (
        raw_pass,
        raw_warn,
        raw_fail,
    ):
        mismatches.append(
            f"сводка: клиент=pass {parsed.summary.passed}/warn {parsed.summary.warn}/"
            f"fail {parsed.summary.fail}, терминал=pass {raw_pass}/warn {raw_warn}/fail {raw_fail}"
        )
    summary = (
        f"{len(parsed.checks)} проверок; pass {parsed.summary.passed}, "
        f"warn {parsed.summary.warn}, fail {parsed.summary.fail}"
    )
    return Outcome("diagnose", not mismatches, summary, summary, mismatches)


def main() -> int:
    runner = ProcessRunner()
    client = SbxClient(runner=runner, executable="sbx")
    checks = (
        check_version,
        check_ls,
        check_templates,
        check_policy_list,
        check_policy_log,
        check_secrets,
        check_diagnose,
    )
    failures = 0
    print(f"Команды: {', '.join(COMMANDS)}")
    for check in checks:
        try:
            outcome = check(client, runner)
        except Exception as exc:  # noqa: BLE001 — проверка должна продолжиться
            print(f"{check.__name__}: СБОЙ вызова: {type(exc).__name__}: {exc}")
            failures += 1
            continue
        verdict = "совпадает" if outcome.matched else "РАСХОЖДЕНИЕ"
        print(f"[{outcome.command}] {verdict}")
        print(f"  клиент:   {outcome.client_summary}")
        print(f"  терминал: {outcome.terminal_summary}")
        for mismatch in outcome.mismatches:
            print(f"  расхождение: {mismatch}")
        failures += 0 if outcome.matched else 1
    print(f"\nИтог: {len(checks) - failures}/{len(checks)} совпадают")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
