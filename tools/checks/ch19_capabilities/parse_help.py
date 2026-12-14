#!/usr/bin/env python3
"""Разбор и сравнение справки sbx между версиями (CH-19).

Стандартная библиотека, без зависимостей. Два режима:

    python parse_help.py parse captures/0.55.2 -o parsed/0.55.2.json
        Разбирает все <slug>.txt в структуру: секции, команды, флаги.
        В parsed/…/issues.json — места, где разбор не справился.

    python parse_help.py compare captures/0.55.2 captures/0.56.0 -o comparison.json
        Сравнивает разбор двух версий и пишет JSON + читаемый отчёт
        comparison.txt.

Формат справки этого CLI (нестандартный для cobra):
    Description: … / Usage: … / Available Commands: … / Flags: … /
    Global Flags: … / Examples: … / Aliases: …
Флаговая строка: отступ >= 2, длинный флаг --name, описание после двух и
более пробелов. Разбор фиксирует, где строки не укладываются в шаблон.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import OrderedDict
from pathlib import Path

SECTION_HEADERS = (
    "Description:",
    "Usage:",
    "Available Commands:",
    "Commands:",
    "Flags:",
    "Global Flags:",
    "Examples:",
    "Aliases:",
    "Options:",
    "Env:",
    # Группы команд верхнеуровневой справки — тоже списки команд
    "Sandbox Commands:",
    "Management Commands:",
    "Experimental Commands:",
    "Other Commands:",
)

COMMAND_LIST_HEADERS = (
    "Available Commands:",
    "Commands:",
    "Sandbox Commands:",
    "Management Commands:",
    "Experimental Commands:",
    "Other Commands:",
)

FLAG_LINE_RE = re.compile(
    r"^\s{2,}(?:(-[A-Za-z0-9]),\s+)?(--[A-Za-z0-9][A-Za-z0-9-]*)(?:\s+[\w<>\-.=|,]+)?\s{2,}(.*)$"
)
LONG_FLAG_RE = re.compile(r"--([A-Za-z0-9][A-Za-z0-9-]*)")


def _iter_lines(text: str):
    return text.replace("\r\n", "\n").split("\n")


def parse_help_text(text: str) -> dict:
    """Разбирает текст справки одной команды."""
    lines = _iter_lines(text)
    sections: "OrderedDict[str, list[str]]" = OrderedDict()
    current: str | None = None
    issues: list[str] = []

    banner: list[str] = []
    trailer: list[str] = []
    for line in lines:
        if line.startswith("Use ") and "--help" in line:
            trailer.append(line)
            current = "__trailer__"
            continue
        if current == "__trailer__":
            trailer.append(line)
            continue
        stripped = line.strip()
        if stripped in SECTION_HEADERS:
            current = stripped
            sections.setdefault(stripped, [])
            continue
        if current is None:
            if stripped:
                banner.append(stripped)
            continue
        sections[current].append(line)

    # Команды из списков команд (Available Commands / Commands / группы верхнего уровня)
    subcommands: "OrderedDict[str, str]" = OrderedDict()
    subcommand_groups: "OrderedDict[str, str]" = OrderedDict()
    for header in COMMAND_LIST_HEADERS:
        for line in sections.get(header, []):
            m = re.match(r"^\s{2}([A-Za-z0-9][\w.-]*)\s{2,}(.*)$", line)
            if m:
                subcommands[m.group(1)] = m.group(2).strip()
                subcommand_groups.setdefault(m.group(1), header)
            elif line.strip():
                issues.append(f"строка списка команд не разобрана: {line.rstrip()!r}")

    # Флаги из Flags / Options
    flags: "OrderedDict[str, str]" = OrderedDict()
    flag_issues: list[str] = []
    for header in ("Flags:", "Options:"):
        for line in sections.get(header, []):
            if not line.strip():
                continue
            m = FLAG_LINE_RE.match(line)
            if m:
                short, long_name, description = m.group(1), m.group(2), m.group(3)
                key = long_name
                flags[key] = {"short": short, "description": description.strip()}
            else:
                flag_issues.append(line.rstrip())

    # Глобальные флаги — той же схемой
    global_flags: "OrderedDict[str, str]" = OrderedDict()
    for line in sections.get("Global Flags:", []):
        if not line.strip():
            continue
        m = FLAG_LINE_RE.match(line)
        if m:
            short, long_name, description = m.group(1), m.group(2), m.group(3)
            global_flags[long_name] = {
                "short": short,
                "description": description.strip(),
            }
        else:
            flag_issues.append(f"[Global Flags] {line.rstrip()}")

    usage_lines = [
        line.rstrip() for line in sections.get("Usage:", []) if line.strip()
    ]
    description_lines = [
        line.strip() for line in sections.get("Description:", [])
    ]

    result = {
        "banner": banner,
        "description": description_lines,
        "usage": usage_lines,
        "subcommands": {k: v for k, v in subcommands.items()},
        "subcommand_groups": {k: v for k, v in subcommand_groups.items()},
        "flags": {k: v for k, v in flags.items()},
        "global_flags": {k: v for k, v in global_flags.items()},
        "sections": list(sections.keys()),
        "examples_present": "Examples:" in sections,
        "trailer": [t for t in trailer if t.strip()],
    }
    for i in flag_issues:
        issues.append(f"флаговая строка не разобрана: {i}")
    if not description_lines and not issues:
        issues.append("нет секции Description (или пустая)")
    result["issues"] = issues
    return result


def load_capture(capture_dir: Path) -> dict:
    """Разбирает все справки из captures/<версия>/."""
    index = json.loads((capture_dir / "index.json").read_text(encoding="utf-8"))
    parsed: dict[str, dict] = {}
    for entry in index:
        slug = entry["slug"]
        txt_file = capture_dir / entry["stdout_file"]
        text = txt_file.read_text(encoding="utf-8") if txt_file.exists() else ""
        help_struct = parse_help_text(text)
        help_struct["capture"] = {
            "argv": entry["argv"],
            "exit_code": entry["exit_code"],
            "method": entry.get("method", "direct"),
            "stderr_file": entry.get("stderr_file"),
            "stdout_file": entry.get("stdout_file"),
            "duration_ms": entry.get("duration_ms"),
        }
        parsed[slug] = help_struct
    return parsed


def compare_structures(a: dict, b: dict) -> dict:
    """Разница структур двух команд; пустой словарь = идентично по схеме."""
    diff: dict = {}
    if a.get("sections") != b.get("sections"):
        diff["sections"] = {"old": a.get("sections"), "new": b.get("sections")}
    fa, fb = a.get("flags", {}), b.get("flags", {})
    if set(fa) != set(fb):
        diff["flags"] = {
            "added": sorted(set(fb) - set(fa)),
            "removed": sorted(set(fa) - set(fb)),
        }
    ga, gb = a.get("global_flags", {}), b.get("global_flags", {})
    if set(ga) != set(gb):
        diff["global_flags"] = {
            "added": sorted(set(gb) - set(ga)),
            "removed": sorted(set(ga) - set(gb)),
        }
    sa, sb = a.get("subcommands", {}), b.get("subcommands", {})
    if set(sa) != set(sb):
        diff["subcommands"] = {
            "added": sorted(set(sb) - set(sa)),
            "removed": sorted(set(sa) - set(sb)),
        }
    sga, sgb = a.get("subcommand_groups", {}), b.get("subcommand_groups", {})
    if sga != sgb:
        diff["subcommand_groups"] = {"old": sga, "new": sgb}
    ua, ub = a.get("usage", []), b.get("usage", [])
    if ua != ub:
        diff["usage"] = {"old": ua, "new": ub}
    da, db = a.get("description", []), b.get("description", [])
    if da != db:
        diff["description_changed"] = True
    ba, bb = a.get("banner", []), b.get("banner", [])
    if ba != bb:
        diff["banner_changed"] = True
    return diff


def exact_text_equal(a: dict, b: dict) -> bool:
    """Совпадают ли все разобранные поля (игнорируя capture/служебные)."""
    keys = ("banner", "description", "usage", "subcommands",
            "subcommand_groups", "flags", "global_flags", "sections",
            "examples_present", "trailer")
    return all(a.get(k) == b.get(k) for k in keys)


def json_key_paths(obj, prefix: str = "") -> list[str]:
    """Рекурсивный набор путей ключей JSON-структуры."""
    if isinstance(obj, dict):
        paths = []
        for k, v in obj.items():
            paths.append(f"{prefix}.{k}" if prefix else k)
            paths.extend(json_key_paths(v, f"{prefix}.{k}" if prefix else k))
        return paths
    if isinstance(obj, list):
        return json_key_paths(obj[0], f"{prefix}[]") if obj else [f"{prefix}[]"]
    return []


def main() -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="mode", required=True)

    p_parse = sub.add_parser("parse")
    p_parse.add_argument("capture_dir")
    p_parse.add_argument("-o", "--out", required=True)

    p_compare = sub.add_parser("compare")
    p_compare.add_argument("old_dir")
    p_compare.add_argument("new_dir")
    p_compare.add_argument("-o", "--out", required=True)

    args = ap.parse_args()

    if args.mode == "parse":
        capture_dir = Path(args.capture_dir)
        parsed = load_capture(capture_dir)
        out = Path(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(
            json.dumps(parsed, ensure_ascii=False, indent=2),
            encoding="utf-8",
            newline="\n",
        )
        issues = {
            slug: st["issues"] for slug, st in parsed.items() if st["issues"]
        }
        issues_file = out.with_name(out.stem + ".issues.json")
        issues_file.write_text(
            json.dumps(issues, ensure_ascii=False, indent=2),
            encoding="utf-8",
            newline="\n",
        )
        total_flags = sum(len(st["flags"]) for st in parsed.values())
        print(
            f"parsed {len(parsed)} helps; {total_flags} флагов; "
            f"проблем разбора: {len(issues)} -> {issues_file}",
            file=sys.stderr,
        )
        return 0

    # compare
    old_dir, new_dir = Path(args.old_dir), Path(args.new_dir)
    old = load_capture(old_dir)
    new = load_capture(new_dir)

    per_command: dict = {}
    non_help: dict = {}
    for slug in sorted(set(old) | set(new)):
        rec: dict = {
            "in_old": slug in old,
            "in_new": slug in new,
            "old_exit_code": old[slug]["capture"]["exit_code"] if slug in old else None,
            "new_exit_code": new[slug]["capture"]["exit_code"] if slug in new else None,
            "old_method": old[slug]["capture"]["method"] if slug in old else None,
            "new_method": new[slug]["capture"]["method"] if slug in new else None,
            "old_argv": old[slug]["capture"]["argv"] if slug in old else None,
            "new_argv": new[slug]["capture"]["argv"] if slug in new else None,
        }
        if slug in old and slug in new:
            rec["diff"] = compare_structures(old[slug], new[slug])
            rec["text_identical"] = exact_text_equal(old[slug], new[slug])
            rec["old_json_flags"] = sorted(
                f for f in old[slug]["flags"] if f in ("--json", "--format")
            )
            rec["new_json_flags"] = sorted(
                f for f in new[slug]["flags"] if f in ("--json", "--format")
            )
        else:
            rec["text_identical"] = False
            rec["old_json_flags"] = sorted(
                f for f in old[slug]["flags"] if f in ("--json", "--format")
            ) if slug in old else []
            rec["new_json_flags"] = sorted(
                f for f in new[slug]["flags"] if f in ("--json", "--format")
            ) if slug in new else []

        # Снятия не-справки (version --json) проверяем иначе
        argv = rec["old_argv"] or rec["new_argv"]
        if argv and argv[-1] != "--help":
            non_help[slug] = rec
            continue
        per_command[slug] = rec

    only_old = sorted(set(old) - set(new))
    only_new = sorted(set(new) - set(old))

    changed = [s for s, r in per_command.items() if not r.get("text_identical", False)]
    structure_issues_old = sum(1 for s in old.values() if s["issues"])
    structure_issues_new = sum(1 for s in new.values() if s["issues"])

    # version --json: сравнение набора ключей
    version_json_check = None
    if "version--json" in old and "version--json" in new:
        try:
            old_json = json.loads(
                (old_dir / old["version--json"]["capture"]["stdout_file"]).read_text(
                    encoding="utf-8"
                )
            )
            new_json = json.loads(
                (new_dir / new["version--json"]["capture"]["stdout_file"]).read_text(
                    encoding="utf-8"
                )
            )
            old_keys = json_key_paths(old_json)
            new_keys = json_key_paths(new_json)
            version_json_check = {
                "old_key_paths": old_keys,
                "new_key_paths": new_keys,
                "structure_identical": old_keys == new_keys,
                "old": old_json,
                "new": new_json,
            }
        except (json.JSONDecodeError, KeyError) as exc:
            version_json_check = {"error": str(exc)}

    summary = {
        "only_old": only_old,
        "only_new": only_new,
        "changed_count": len(changed),
        "unchanged_count": len(per_command) - len(changed),
        "old_commands_with_issues": structure_issues_old,
        "new_commands_with_issues": structure_issues_new,
        "per_command": per_command,
        "non_help": non_help,
        "version_json_check": version_json_check,
    }
    out = Path(args.out)
    out.write_text(
        json.dumps(summary, ensure_ascii=False, indent=2),
        encoding="utf-8",
        newline="\n",
    )

    # Читаемый отчёт
    report: list[str] = []
    report.append("Сравнение справки sbx")
    report.append(f"старая: {old_dir}  новая: {new_dir}")
    report.append("")
    report.append(f"Команд только в старой: {only_old or 'нет'}")
    report.append(f"Команд только в новой: {only_new or 'нет'}")
    report.append(f"Справок без изменений (по разобранным полям): "
                  f"{summary['unchanged_count']}")
    report.append(f"Справок с изменениями: {len(changed)}")
    if version_json_check and "error" not in version_json_check:
        report.append(
            "version --json: набор ключей "
            + ("СОВПАДАЕТ" if version_json_check["structure_identical"] else "РАЗЛИЧЕН")
            + f" (old={version_json_check['old_key_paths']})"
        )
    elif version_json_check:
        report.append(f"version --json: ошибка разбора {version_json_check['error']}")
    report.append("")
    for slug in changed:
        rec = per_command[slug]
        report.append(f"== {slug}")
        if not rec["in_old"] or not rec["in_new"]:
            report.append(f"   присутствие: old={rec['in_old']} new={rec['in_new']}")
        d = rec.get("diff", {})
        if "sections" in d:
            report.append(f"   секции: old={d['sections']['old']} new={d['sections']['new']}")
        if "flags" in d:
            report.append(f"   флаги добавлены: {d['flags']['added']} удалены: {d['flags']['removed']}")
        if "global_flags" in d:
            report.append(f"   глобальные флаги добавлены: {d['global_flags']['added']} удалены: {d['global_flags']['removed']}")
        if "subcommands" in d:
            report.append(f"   подкоманды добавлены: {d['subcommands']['added']} удалены: {d['subcommands']['removed']}")
        if "subcommand_groups" in d:
            report.append(f"   группы подкоманд изменились: old={d['subcommand_groups']['old']} new={d['subcommand_groups']['new']}")
        if "usage" in d:
            report.append(f"   usage: old={d['usage']['old']} new={d['usage']['new']}")
        if d.get("description_changed"):
            report.append("   описание: изменилось")
        if d.get("banner_changed"):
            report.append("   шапка (banner): изменилась")
        if rec["old_json_flags"] != rec["new_json_flags"]:
            report.append(f"   машинные флаги: old={rec['old_json_flags']} new={rec['new_json_flags']}")
        report.append("")
    report_txt = out.with_name(out.stem + ".txt")
    report_txt.write_text("\n".join(report) + "\n", encoding="utf-8", newline="\n")
    print(f"comparison written: {out} (+ {report_txt})", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
