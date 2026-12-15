# Запись ответов CLI sbx в fixtures/sbx/ (T-1.0.6).
# Только стандартная библиотека. Запуск:
#   uv run --no-project --python 3.12 python tools/record_sbx.py \
#       --out fixtures/sbx --name ls.json -- ls --format json
# Записывает один JSON-файл на вызов и очищает личные данные (NFR-SEC-07).
# Значения заменённых секретов нигде не выводятся - ни в файлы, ни в сообщения.

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

TIMEOUT_SECONDS = 60


# --- Очистка личных данных -------------------------------------------------
# Виды замен: home (домашний каталог), user (имя пользователя Windows),
# host (имя компьютера), key (ключи и токены), email, mac, ip.
# Ключевые поля JSON (revision, build_id, digest) и форма "vX.Y.Z <hex> (build ...)"
# сохраняются: это идентификаторы сборки и хеш-суммы образов, а не секреты.


def _build_key_pattern() -> re.Pattern[str]:
    # Порядок альтернатив важен: сначала то, что сохраняем, потом то, что скрываем.
    alternatives = [
        # Хеш-суммы образов (sha256:...) - оставляем как есть.
        r"(?P<digest>\bsha(?:256|384|512|1):[0-9a-fA-F]{16,})",
        # Идентификаторы сборки в JSON и в строке версии - оставляем как есть.
        r"(?P<build_field>\"(?:revision|build_id)\"\s*:\s*\"[^\"]*\")",
        r"(?P<version_line>\bv\d+\.\d+\.\d+\s+[0-9a-f]{16,}\b(?:\s+\(build [^)]*\))?)",
        # Токены с характерными префиксами.
        r"(?P<key>\b(?:sk-(?:proj-|svcacct-|ant-)?[A-Za-z0-9_-]{8,}"
        r"|gh[pousr]_[A-Za-z0-9]{16,}"
        r"|github_pat_[A-Za-z0-9_]{16,}"
        r"|dckr_pat_[A-Za-z0-9_-]{8,}"
        r"|xox[bpars]-[A-Za-z0-9-]{10,}"
        r"|AKIA[0-9A-Z]{16}"
        r"|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}))",
        # Длинный hex или base64 - похоже на ключ или токен.
        r"(?P<key_blob>\b[0-9a-fA-F]{20,}\b|\b[A-Za-z0-9+/]{40,}={0,3})",
    ]
    return re.compile("|".join(alternatives))


def _make_scrubber():
    # Имя пользователя, домашний каталог и имя компьютера - из окружения, без хардкода.
    username = os.environ.get("USERNAME") or os.environ.get("USER") or ""
    home = os.environ.get("USERPROFILE") or os.path.expanduser("~")
    computer = os.environ.get("COMPUTERNAME") or os.environ.get("USERDOMAIN") or ""
    home_norm = home.replace("\\", "/") if home else ""
    home_back = home_norm.replace("/", "\\")

    home_rules: list[tuple[re.Pattern[str], str]] = []
    if home and len(home) > 3:
        home_single = "C:\\Users\\User"
        home_double = "C:\\\\Users\\\\User"
        # Пары: как путь выглядит в тексте -> чем заменить (та же форма слэшей).
        variants: list[tuple[str, str]] = [
            (home, home_single),
            (home_norm, "C:/Users/User"),
            (home_back, home_single),
            # В JSON-выводе обратные слэши удвоены (C:\\Users\\<имя>) - тот же каталог.
            (home.replace("\\", "\\\\"), home_double),
        ]
        for variant, replacement in variants:
            home_rules.append((re.compile(re.escape(variant), re.IGNORECASE), replacement))
        # Git Bash/WSL форма того же каталога: /c/Users/<имя> и /mnt/c/Users/<имя>.
        match = re.match(r"^([A-Za-z]):[/\\](?:Users|Documents and Settings)[/\\](.+)$", home)
        if match:
            drive = match.group(1).lower()
            tail = match.group(2).replace("\\", "/")
            for prefix in (f"/{drive}/Users/{tail}", f"/mnt/{drive}/Users/{tail}"):
                home_rules.append(
                    (re.compile(re.escape(prefix), re.IGNORECASE), f"/{drive}/Users/User")
                )

    user_rules: list[tuple[re.Pattern[str], str]] = []
    if username and len(username) >= 2:
        user_rules.append((re.compile(r"\b" + re.escape(username) + r"\b", re.IGNORECASE), "User"))

    host_rules: list[tuple[re.Pattern[str], str]] = []
    if computer and len(computer) >= 4:
        host_rules.append(
            (re.compile(r"\b" + re.escape(computer) + r"\b", re.IGNORECASE), "[REDACTED:host]")
        )

    key_pattern = _build_key_pattern()
    email_pattern = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
    mac_pattern = re.compile(r"\b[0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5}\b")
    ip_pattern = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b")
    # Петлевые и служебные адреса не скрываем: они несут смысл записей.
    ip_keep = {"127.0.0.1", "0.0.0.0", "255.255.255.255"}

    def replace_literal(value: str):
        # Замена как литерал: обратные слэши в путях не должны читаться как escape.
        return lambda _match: value

    def scrub(text: str, kinds: set[str]) -> str:
        for pattern, replacement in home_rules:
            text, changed = pattern.subn(replace_literal(replacement), text)
            if changed:
                kinds.add("home")
        for pattern, replacement in user_rules:
            text, changed = pattern.subn(replace_literal(replacement), text)
            if changed:
                kinds.add("user")
        for pattern, replacement in host_rules:
            text, changed = pattern.subn(replace_literal(replacement), text)
            if changed:
                kinds.add("host")

        def replace_key(match: re.Match[str]) -> str:
            if match.group("digest") or match.group("build_field") or match.group("version_line"):
                return match.group(0)
            kinds.add("key")
            return "[REDACTED:key]"

        text = key_pattern.sub(replace_key, text)

        text, changed = email_pattern.subn("[REDACTED:email]", text)
        if changed:
            kinds.add("email")
        text, changed = mac_pattern.subn("[REDACTED:mac]", text)
        if changed:
            kinds.add("mac")

        def replace_ip(match: re.Match[str]) -> str:
            if match.group(0) in ip_keep:
                return match.group(0)
            kinds.add("ip")
            return "[REDACTED:ip]"

        text = ip_pattern.sub(replace_ip, text)
        return text

    return scrub


def scrub_text(text: str) -> tuple[str, list[str]]:
    scrub = _make_scrubber()
    kinds: set[str] = set()
    result = scrub(text, kinds)
    order = ["home", "user", "host", "key", "email", "mac", "ip"]
    return result, [kind for kind in order if kind in kinds]


# --- Запуск sbx ------------------------------------------------------------


def run_sbx(sbx_path: str, args: list[str]) -> tuple[int | None, float, str, str]:
    # Окружение: наследование + отключение телеметрии и цвета.
    env = dict(os.environ)
    env["SBX_NO_TELEMETRY"] = "1"
    env["NO_COLOR"] = "1"

    started = time.monotonic()
    proc = subprocess.Popen(
        [sbx_path, *args],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        stdin=subprocess.DEVNULL,
        env=env,
    )
    timed_out = False
    try:
        stdout_raw, stderr_raw = proc.communicate(timeout=TIMEOUT_SECONDS)
    except subprocess.TimeoutExpired:
        timed_out = True
        proc.kill()
        stdout_raw, stderr_raw = proc.communicate()
    duration_ms = round((time.monotonic() - started) * 1000)

    # CLI пишет UTF-8; нечитаемые байты заменяем, порядок строк конца - в \n.
    stdout = stdout_raw.decode("utf-8", errors="replace").replace("\r\n", "\n").replace("\r", "\n")
    stderr = stderr_raw.decode("utf-8", errors="replace").replace("\r\n", "\n").replace("\r", "\n")
    exit_code: int | None = proc.returncode
    if timed_out:
        exit_code = None
    return exit_code, duration_ms, stdout, stderr


def fetch_client_version(sbx_path: str) -> str:
    exit_code, _duration, stdout, stderr = run_sbx(sbx_path, ["version", "--json"])
    if exit_code != 0:
        raise SystemExit(
            f"record_sbx: sbx version --json failed with exit code {exit_code}: {stderr.strip()}"
        )
    try:
        payload = json.loads(stdout)
        version = payload["client"]["version"]
    except (json.JSONDecodeError, KeyError, TypeError):
        raise SystemExit(
            "record_sbx: cannot parse client version from sbx version --json"
        ) from None
    if not isinstance(version, str) or not version:
        raise SystemExit("record_sbx: client version is missing in sbx version --json output")
    return version


def main() -> int:
    parser = argparse.ArgumentParser(description="Record one sbx CLI response into fixtures/sbx/")
    parser.add_argument(
        "--out", default="fixtures/sbx", help="output directory (default: fixtures/sbx)"
    )
    parser.add_argument("--name", required=True, help="output file name, e.g. ls.json")
    parser.add_argument(
        "--sbx", default="sbx", help="path to the sbx executable (default: sbx on PATH)"
    )
    parser.add_argument("args", nargs=argparse.REMAINDER, help="sbx arguments after --")
    ns = parser.parse_args()

    # После -- argparse может оставить разделитель первым элементом.
    args = ns.args[1:] if ns.args[:1] == ["--"] else ns.args
    if not args:
        parser.error("no sbx arguments given after --")
    if os.path.basename(ns.name) != ns.name:
        parser.error("--name must be a plain file name")

    sbx_path = shutil.which(ns.sbx) or (ns.sbx if os.path.isfile(ns.sbx) else None)
    if not sbx_path:
        raise SystemExit(f"record_sbx: sbx executable not found: {ns.sbx}")

    version = fetch_client_version(sbx_path)
    exit_code, duration_ms, stdout, stderr = run_sbx(sbx_path, args)

    scrubbed_stdout, kinds_out = scrub_text(stdout)
    scrubbed_stderr, kinds_err = scrub_text(stderr)
    args_out = []
    kinds_args: set[str] = set()
    for arg in args:
        scrubbed_arg, arg_kinds = scrub_text(arg)
        args_out.append(scrubbed_arg)
        kinds_args.update(arg_kinds)
    redactions = sorted(set(kinds_out) | set(kinds_err) | kinds_args)

    recorded_at = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    record = {
        "tool": "sbx",
        "version": version,
        "args": args_out,
        "exitCode": exit_code,
        "durationMs": duration_ms,
        "stdout": scrubbed_stdout,
        "stderr": scrubbed_stderr,
        "recordedAt": recorded_at,
        "redactions": redactions,
    }

    out_dir = Path(ns.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / ns.name
    with out_path.open("w", encoding="utf-8", newline="\n") as handle:
        json.dump(record, handle, ensure_ascii=False, indent=2)
        handle.write("\n")

    kinds = ", ".join(redactions) if redactions else "none"
    print(f"wrote {out_path}: exit={exit_code} durationMs={duration_ms} redactions: {kinds}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
