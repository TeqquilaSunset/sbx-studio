"""Сертификаты в работающей песочнице и перезапуск сервера агента — повтор (FR-CRT-06).

Первый прогон показал: оболочка bash от root (`sbx exec -u root … bash -c`) запускает
хук автостарта `/etc/sandbox-persistent.sh`, и его журнал
`/tmp/opencode-service.log` получает владельца root — после этого сервер агента
от пользователя не запускается («Permission denied»). Здесь команды от root
идут без оболочки, а завершение процесса — шаблоном, не совпадающим с собой.

Запуск из корня репозитория:

    uv run --project core python -u tools/checks/sandbox_certs/run_noshell.py <каталог кита>
"""

from __future__ import annotations

import datetime as dt
import http.client as http_client
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

BUILDER = "sbx-studio"
SANDBOX = "sbxstudio-probe-certs"
HOST_PORT = 14197
NO_PROXY = "localhost,127.0.0.1,::1,gateway.docker.internal,0.0.0.0"


def sbx(
    args: list[str], *, timeout: float = 120.0, stdin: bytes | None = None
) -> tuple[int | None, str, str, float]:
    started = time.monotonic()
    env = dict(os.environ)
    env["BUILDX_BUILDER"] = BUILDER
    try:
        done = subprocess.run(
            ["sbx", *args],
            capture_output=True,
            check=False,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            input=stdin.decode("utf-8") if stdin is not None else None,
            stdin=None if stdin is not None else subprocess.DEVNULL,
            env=env,
        )
        return done.returncode, done.stdout, done.stderr, time.monotonic() - started
    except subprocess.TimeoutExpired:
        return None, "", "TIMEOUT", time.monotonic() - started


def show(title: str, result: tuple[int | None, str, str, float], limit: int = 400) -> None:
    code, out, err, seconds = result
    print(f"--- {title}: exit={code} {seconds:.2f}s")
    for text in (out, err):
        text = text.strip()
        if text:
            print(text[:limit])


def probe_http(path: str = "/", timeout: float = 3.0) -> int | str:
    connection = http_client.HTTPConnection("127.0.0.1", HOST_PORT, timeout=timeout)
    try:
        connection.request("GET", path)
        response = connection.getresponse()
        response.read()
        return response.status
    except OSError as error:
        return type(error).__name__
    finally:
        connection.close()


def wait_ready(timeout: float = 60.0) -> float | None:
    started = time.monotonic()
    while time.monotonic() - started < timeout:
        if probe_http() == 200:
            return time.monotonic() - started
        time.sleep(0.25)
    return None


def wait_closed(timeout: float = 30.0) -> float | None:
    started = time.monotonic()
    while time.monotonic() - started < timeout:
        if probe_http() != 200:
            return time.monotonic() - started
        time.sleep(0.25)
    return None


def make_chain(folder: Path) -> tuple[bytes, bytes]:
    now = dt.datetime.now(dt.UTC)
    ca_key = ec.generate_private_key(ec.SECP256R1())
    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "sbx-studio Test Root CA")])
    ca = (
        x509.CertificateBuilder()
        .subject_name(ca_name)
        .issuer_name(ca_name)
        .public_key(ca_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=5))
        .not_valid_after(now + dt.timedelta(days=30))
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        .sign(ca_key, hashes.SHA256())
    )
    leaf_key = ec.generate_private_key(ec.SECP256R1())
    leaf = (
        x509.CertificateBuilder()
        .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "corp.test")]))
        .issuer_name(ca_name)
        .public_key(leaf_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=5))
        .not_valid_after(now + dt.timedelta(days=1))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName("corp.test")]), critical=False)
        .sign(ca_key, hashes.SHA256())
    )
    ca_pem = ca.public_bytes(serialization.Encoding.PEM)
    leaf_pem = leaf.public_bytes(serialization.Encoding.PEM)
    (folder / "test-ca.pem").write_bytes(ca_pem)
    (folder / "corp-test.pem").write_bytes(leaf_pem)
    return ca_pem, leaf_pem


def templates() -> set[str]:
    _, out, _, _ = sbx(["template", "ls", "--format", "json"])
    try:
        items = json.loads(out)
    except ValueError:
        return set()
    return {f"{item.get('repository')}:{item.get('tag')}" for item in items}


def main() -> int:
    if len(sys.argv) != 2:
        print("нужен каталог кита")
        return 2
    kit_dir = os.path.abspath(sys.argv[1])
    base = templates()
    with tempfile.TemporaryDirectory(prefix="sbx-certs-") as tmp:
        ca_pem, leaf_pem = make_chain(Path(tmp))
        try:
            show(
                "create",
                sbx(
                    [
                        "create",
                        "--name",
                        SANDBOX,
                        "-e",
                        f"NO_PROXY={NO_PROXY}",
                        "-e",
                        f"no_proxy={NO_PROXY}",
                        "-p",
                        f"127.0.0.1:{HOST_PORT}:4096",
                        kit_dir,
                    ],
                    timeout=300,
                ),
                limit=120,
            )
            print("== 1. первый запуск сервера")
            show("kick", sbx(["exec", SANDBOX, "--", "bash", "-lc", "true"]), limit=200)
            ready = wait_ready()
            print(f"сервер ответил через {ready:.2f} с" if ready else "сервер не ответил за 60 с")
            show("владелец журнала хука", sbx(["exec", "-u", "root", SANDBOX, "--", "stat", "-c", "%U:%G %a %n", "/tmp/opencode-service.log"]))

            print("== 2. центр — командами от root без оболочки")
            show("openssl verify до", sbx(["exec", SANDBOX, "--", "tee", "/tmp/sbx-test.pem"], stdin=leaf_pem), limit=60)
            show("", sbx(["exec", SANDBOX, "--", "openssl", "verify", "-CAfile", "/etc/ssl/certs/ca-certificates.crt", "/tmp/sbx-test.pem"]))
            show(
                "tee → /usr/local/share/ca-certificates (root)",
                sbx(["exec", "-u", "root", SANDBOX, "--", "tee", "/usr/local/share/ca-certificates/sbx-studio-test-ca.crt"], stdin=ca_pem),
                limit=60,
            )
            show("update-ca-certificates (root, без оболочки)", sbx(["exec", "-u", "root", SANDBOX, "--", "update-ca-certificates"]))
            show("openssl verify после", sbx(["exec", SANDBOX, "--", "openssl", "verify", "-CAfile", "/etc/ssl/certs/ca-certificates.crt", "/tmp/sbx-test.pem"]))
            print("сервер ещё работает после команд root:", probe_http())
            show("владелец журнала хука после root-команд", sbx(["exec", "-u", "root", SANDBOX, "--", "stat", "-c", "%U:%G %a %n", "/tmp/opencode-service.log"]))

            print("== 3. перезапуск сервера завершением процесса")
            show("процессы", sbx(["exec", SANDBOX, "--", "pgrep", "-a", "-u", "agent", "opencode"]))
            show("pkill (шаблон без самосовпадения)", sbx(["exec", SANDBOX, "--", "pkill", "-f", "[o]pencode serve"]))
            closed = wait_closed()
            print(f"порт закрылся через {closed:.2f} с" if closed else "порт не закрылся за 30 с")
            if closed is not None:
                show("kick снова", sbx(["exec", SANDBOX, "--", "bash", "-lc", "true"]), limit=200)
                ready = wait_ready()
                print(f"после повторного кика сервер ответил через {ready:.2f} с" if ready else "после повторного кика сервер не ответил за 60 с")
            show("journalctl хука / журнал сервиса", sbx(["exec", SANDBOX, "--", "tail", "-5", "/tmp/opencode-service.log"]), limit=400)
        finally:
            show(f"rm --force {SANDBOX}", sbx(["rm", "--force", SANDBOX]), limit=160)
            for reference in sorted(templates() - base):
                show(f"template rm {reference}", sbx(["template", "rm", "--force", reference]), limit=160)
            print("шаблонов после:", len(templates()), "| было:", len(base))
    return 0


if __name__ == "__main__":
    sys.exit(main())
