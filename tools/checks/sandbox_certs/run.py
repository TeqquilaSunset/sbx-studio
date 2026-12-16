"""Сертификаты в работающей песочнице и перезапуск сервера агента (T-2.7.17, FR-CRT-06).

Вопросы (настоящий sbx, кит образа `opencode`):
1. можно ли выполнять команды от root (`sbx exec -u root`) и есть ли в образе
   `update-ca-certificates`, `openssl`, `curl`;
2. устанавливается ли удостоверяющий центр в системное хранилище доверия
   работающей песочницы без пересборки (файл через стандартный ввод);
3. доверяет ли openssl в песочнице цепочке с этим центром после установки;
4. перезапускается ли сервер агента, поднятый хуком, через завершение процесса
   (`pkill`) и повторный вызов оболочки.

Запуск из корня репозитория (меняет состояние sbx: создаёт и удаляет пробную
песочницу и шаблоны):

    uv run --project core python -u tools/checks/sandbox_certs/run.py <каталог кита>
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
SHELL = ["exec", SANDBOX, "--", "env", "-u", "BASH_ENV", "bash"]
ROOT_SHELL = ["exec", "-u", "root", SANDBOX, "--", "env", "-u", "BASH_ENV", "bash"]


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


def show(title: str, result: tuple[int | None, str, str, float], limit: int = 500) -> None:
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
    """Тестовый центр и лист для `corp.test` (валиден сутки)."""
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
        .add_extension(x509.KeyUsage(False, False, False, False, False, True, True, False, False), critical=True)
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
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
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
                "create (NO_PROXY, опубликованный порт)",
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
                limit=200,
            )
            print("== 1. root и инструменты")
            show("id (agent)", sbx(["exec", SANDBOX, "--", "id"]))
            show("id -u root", sbx(["exec", "-u", "root", SANDBOX, "--", "id"]))
            show(
                "инструменты",
                sbx([*ROOT_SHELL, "-c", "for t in update-ca-certificates openssl curl; do printf '%s: ' $t; command -v $t || echo нет; done; . /etc/os-release; echo $PRETTY_NAME"]),
            )

            print("== 2. установка центра в работающую песочницу")
            show("до установки: openssl verify", sbx([*SHELL, "-c", "cat > /tmp/sbx-test.pem; openssl verify -CAfile /etc/ssl/certs/ca-certificates.crt /tmp/sbx-test.pem"], stdin=leaf_pem))
            show(
                "cat > /usr/local/share/ca-certificates/… && update-ca-certificates (root, stdin)",
                sbx(
                    [
                        *ROOT_SHELL,
                        "-c",
                        "cat > /usr/local/share/ca-certificates/sbx-studio-test-ca.crt "
                        "&& update-ca-certificates 2>&1 | tail -5; "
                        "ls -l /etc/ssl/certs/sbx-studio-test-ca.crt 2>&1",
                    ],
                    stdin=ca_pem,
                ),
            )
            show("после установки: openssl verify", sbx([*SHELL, "-c", "openssl verify -CAfile /etc/ssl/certs/ca-certificates.crt /tmp/sbx-test.pem"]))
            show("openssl s_client к себе (доверие через хранилище)", sbx([*SHELL, "-c", "echo | openssl s_client -connect 127.0.0.1:4096 -servername localhost 2>&1 | grep -E 'Verify return code|subject=' | head -3"]))

            print("== 3. перезапуск сервера агента через завершение процесса")
            show("kick", sbx(["exec", SANDBOX, "--", "bash", "-lc", "true"]), limit=200)
            ready = wait_ready()
            print(f"сервер ответил через {ready:.2f} с" if ready else "сервер не ответил за 60 с")
            show("процессы opencode", sbx([*SHELL, "-c", "ps -eo pid,user,args | grep -i [o]pencode | cut -c1-150"]))
            show("pkill -f 'opencode serve'", sbx([*SHELL, "-c", "pkill -f 'opencode serve'; sleep 1; pgrep -af opencode || echo 'процессов нет'"]))
            closed = wait_closed()
            print(f"порт закрылся через {closed:.2f} с" if closed else "порт не закрылся за 30 с")
            if closed is not None:
                show("kick снова", sbx(["exec", SANDBOX, "--", "bash", "-lc", "true"]), limit=200)
                ready = wait_ready()
                print(f"после повторного кика сервер ответил через {ready:.2f} с" if ready else "после повторного кика сервер не ответил за 60 с")
        finally:
            show(f"rm --force {SANDBOX}", sbx(["rm", "--force", SANDBOX]), limit=160)
            for reference in sorted(templates() - base):
                show(f"template rm {reference}", sbx(["template", "rm", "--force", reference]), limit=160)
            print("шаблонов после:", len(templates()), "| было:", len(base))
    return 0


if __name__ == "__main__":
    sys.exit(main())
