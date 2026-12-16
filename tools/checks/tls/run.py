"""Проверка TLS по шагам на локальном стенде (FR-CRT-08, FR-CRT-11; T-2.7.18, CH-15).

Стенд: на хосте поднимаются HTTP-служба (порт 18080) и HTTPS-служба (порт
18443), подписанная тестовым центром «Probe TLS CA» (сертификат для
`host.docker.internal`, `localhost`, `127.0.0.1`); корпоративного центра на
машине нет. Ядро запускается в настоящем режиме с отдельным каталогом данных
(библиотека даёт проба ``tools/checks/pipeline``); запуском профиля поднимается
песочница с сервером агента. Вопросы:

1. как из песочницы достигается служба хоста: правило ``localhost:<порт>`` или
   ``host.docker.internal:<порт>``, через прокси ``sbx`` и напрямую;
2. где проверяется цепочка TLS: что видит клиент в песочнице через прокси
   (подмена сертификата прокси-центром или исходная цепочка) и напрямую;
3. доверие с хоста (системное хранилище) и с файлом тестового центра;
4. помогает ли установка тестового центра в песочницу (операция ``cert.install``)
   запросам ``curl``, Node и агенту; что меняет перезапуск сервера агента.

Запуск из корня репозитория:

    uv run --project core python -u tools/checks/tls/run.py <каталог данных>

Очистка: песочница, профиль, тестовый сертификат хранилища, добавленные шаблоны,
служба хоста, ядро. Ключ тестового центра живёт только в памяти процесса.
"""

from __future__ import annotations

import base64
import datetime as dt
import http.client as http_client
import http.server
import ipaddress
import json
import socket
import ssl
import sys
import threading
from pathlib import Path

import truststore
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "tools" / "checks" / "launch"))

import run as launch_probe  # noqa: E402

pipeline_probe = launch_probe.pipeline_probe
api = pipeline_probe.api
inside = launch_probe.inside
show = launch_probe.show
sbx = launch_probe.sbx

PROFILE = "probe-tls"
SANDBOX = "sbxstudio-probe-tls"
HOST_PORT = 14203
HTTP_PORT = 18080
HTTPS_PORT = 18443
CERT_NAME = "probe-tls-ca"
HOST_NAME = "host.docker.internal"
GATEWAY = "gateway.docker.internal"


def _name(common_name: str) -> x509.Name:
    return x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, common_name)])


def make_certificates() -> tuple[
    x509.Certificate, ec.EllipticCurvePrivateKey, x509.Certificate, ec.EllipticCurvePrivateKey
]:
    now = dt.datetime.now(dt.UTC)
    ca_key = ec.generate_private_key(ec.SECP256R1())
    ca = (
        x509.CertificateBuilder()
        .subject_name(_name("sbx-studio Probe TLS CA"))
        .issuer_name(_name("sbx-studio Probe TLS CA"))
        .public_key(ca_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=5))
        .not_valid_after(now + dt.timedelta(days=30))
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        .add_extension(
            x509.KeyUsage(False, False, False, False, False, True, True, False, False),
            critical=True,
        )
        .sign(ca_key, hashes.SHA256())
    )
    server_key = ec.generate_private_key(ec.SECP256R1())
    server = (
        x509.CertificateBuilder()
        .subject_name(_name(HOST_NAME))
        .issuer_name(ca.subject)
        .public_key(server_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=5))
        .not_valid_after(now + dt.timedelta(days=30))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(
            x509.SubjectAlternativeName(
                [
                    x509.DNSName(HOST_NAME),
                    x509.DNSName("localhost"),
                    x509.DNSName(GATEWAY),
                    x509.IPAddress(ipaddress.ip_address("127.0.0.1")),
                ]
            ),
            critical=False,
        )
        .sign(ca_key, hashes.SHA256())
    )
    return ca, ca_key, server, server_key


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self) -> None:  # noqa: N802 — имя метода задаёт http.server
        if self.path.startswith("/v1/models"):
            body = json.dumps({"object": "list", "data": [{"id": "probe-model"}]}).encode()
            content_type = "application/json"
        else:
            body = b"tls stand\n"
            content_type = "text/plain"
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002 — сигнатура базового класса
        del format, args


def start_servers(
    ca: x509.Certificate,
    server: x509.Certificate,
    server_key: ec.EllipticCurvePrivateKey,
    tmp: Path,
):
    plain = http.server.ThreadingHTTPServer(("0.0.0.0", HTTP_PORT), Handler)
    secure = http.server.ThreadingHTTPServer(("0.0.0.0", HTTPS_PORT), Handler)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tmp_cert = tmp / "server.pem"
    tmp_key = tmp / "server.key"
    ca_file = tmp / "ca.pem"
    ca_file.write_bytes(ca.public_bytes(serialization.Encoding.PEM))
    tmp_cert.write_bytes(server.public_bytes(serialization.Encoding.PEM))
    tmp_key.write_bytes(
        server_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    context.load_cert_chain(str(tmp_cert), str(tmp_key))
    secure.socket = context.wrap_socket(secure.socket, server_side=True)
    for server_instance in (plain, secure):
        threading.Thread(target=server_instance.serve_forever, daemon=True).start()
    return plain, secure, ca_file


def host_check(label: str, host: str, cafile: str | None) -> None:
    try:
        if cafile:
            context = ssl.create_default_context(cafile=cafile)
        else:
            context = truststore.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        with socket.create_connection((host, HTTPS_PORT), timeout=5) as sock:
            with context.wrap_socket(sock, server_hostname=host) as tls:
                tls.sendall(b"GET /v1/models HTTP/1.0\r\nHost: %s\r\n\r\n" % host.encode())
                data = tls.recv(200)
                print(f"   {label}: OK, ответ {data.split(b'\r\n', 1)[0].decode(errors='replace')}")
    except Exception as error:  # noqa: BLE001 — любая ошибка TLS интересна как результат
        print(f"   {label}: {type(error).__name__}: {str(error)[:160]}")


def sandbox_curl(label: str, url: str, *extra: str) -> None:
    command = f"curl -sS -o /dev/null -w '%{{http_code}}' --max-time 8 {' '.join(extra)} {url} 2>&1 | head -3"
    show(label, inside(SANDBOX, "env", "-u", "BASH_ENV", "bash", "-c", command), limit=300)


def chain_as_seen(label: str, *, via_proxy: bool) -> None:
    proxy = f"-proxy {GATEWAY}:3128 " if via_proxy else ""
    command = (
        f"echo | openssl s_client {proxy}-connect {HOST_NAME}:{HTTPS_PORT} -servername {HOST_NAME} 2>&1 "
        "| grep -E 'Verify return code|^subject=|^issuer=|depth=|s:|i:' | head -12"
    )
    show(label, inside(SANDBOX, "env", "-u", "BASH_ENV", "bash", "-c", command), limit=600)


def node_fetch(label: str) -> None:
    script = (
        "fetch('https://%s:%d/v1/models').then((r) => console.log('NODE', r.status)).catch("
        "(e) => console.log('NODE ERR', e.cause && e.cause.code, e.cause && e.cause.message))"
    ) % (HOST_NAME, HTTPS_PORT)
    show(
        label,
        inside(SANDBOX, "env", "-u", "BASH_ENV", "bash", "-c", f'node -e "{script}"'),
        limit=300,
    )


def agent_password(port: int, headers: dict[str, str]) -> str:
    code, stored = api(port, headers, f"/profiles/{PROFILE}/password")
    return str(stored.get("value")) if code == 200 and isinstance(stored, dict) else ""


def agent_models_via_api(password: str) -> None:
    """Запрос к провайдеру через агент: список моделей провайдера из его API."""
    token = base64.b64encode(f"opencode:{password}".encode()).decode()
    connection = http_client.HTTPConnection("127.0.0.1", HOST_PORT, timeout=20)
    try:
        connection.request(
            "GET", "/api/provider/probe-tls/model", headers={"Authorization": f"Basic {token}"}
        )
        response = connection.getresponse()
        body = response.read().decode("utf-8", errors="replace")
        print(
            f"   агент: GET /api/provider/probe-tls/model с паролем -> {response.status} {body[:300]}"
        )
    except OSError as error:
        print(f"   агент: {type(error).__name__}")
    finally:
        connection.close()


def main() -> int:
    import tempfile

    if len(sys.argv) != 2:
        print("нужен каталог данных с библиотекой (даёт tools/checks/pipeline)")
        return 2
    data_dir = Path(sys.argv[1]).resolve()
    ca, _ca_key, server, server_key = make_certificates()
    ca_pem = ca.public_bytes(serialization.Encoding.PEM).decode("ascii")
    with tempfile.TemporaryDirectory(prefix="sbx-tls-") as tmp_name:
        tmp = Path(tmp_name)
        plain, secure, ca_file = start_servers(ca, server, server_key, tmp)
        print(
            f"стенд: http://127.0.0.1:{HTTP_PORT} и https://127.0.0.1:{HTTPS_PORT} (тестовый центр)"
        )
        templates_before = set(pipeline_probe.template_tags())
        proc, port, headers = pipeline_probe.start_core(data_dir)
        print(f"ядро запущено на порту {port}")
        created_profile = False
        imported_cert = False
        try:
            print("=== 1. доверие с хоста")
            host_check("системное хранилище, host.docker.internal", "127.0.0.1", None)
            host_check("файл тестового центра, 127.0.0.1", "127.0.0.1", str(ca_file))
            host_check("системное хранилище, localhost", "localhost", None)

            print("=== 2. песочница и доступ к службе хоста")
            if not launch_probe.build_image(port, headers):
                return 1
            code, view = api(
                port,
                headers,
                "/profiles",
                method="POST",
                body={
                    "id": PROFILE,
                    "title": "Проба TLS",
                    "image": launch_probe.IMAGE,
                    "sandbox": {
                        "name": SANDBOX,
                        "mode": "server",
                        "ports": [{"sandbox": 4096, "host": HOST_PORT}],
                    },
                    "launch": {"openClient": "none", "workspaceLink": False},
                },
            )
            if code != 201:
                print(
                    f"--- профиль: POST /profiles -> {code}",
                    json.dumps(view, ensure_ascii=False)[:300],
                )
                return 1
            created_profile = True
            code, payload = api(port, headers, f"/profiles/{PROFILE}/launch", method="POST")
            final, _lines, seconds = launch_probe.wait_operation(
                port, headers, str(payload.get("id"))
            )
            print(f"--- запуск профиля: {final.get('status')} за {seconds:.1f}s")
            if final.get("status") != "succeeded":
                return 1
            for host in (HOST_NAME, "localhost", GATEWAY):
                sandbox_curl(
                    f"http://{host}:{HTTP_PORT}/ через прокси (правил нет)",
                    f"http://{host}:{HTTP_PORT}/",
                )
            sandbox_curl(
                "http напрямую (--noproxy), правил нет",
                f"http://{HOST_NAME}:{HTTP_PORT}/",
                "--noproxy",
                "*",
            )
            show(
                "резолвинг host.docker.internal",
                inside(SANDBOX, "getent", "hosts", HOST_NAME),
                limit=200,
            )

            print("=== 3. правила сети на службу хоста")
            # Какая запись правила открывает службу хоста: сначала только localhost.
            for rule in (f"localhost:{HTTP_PORT}", f"localhost:{HTTPS_PORT}"):
                show(
                    f"policy allow {rule}",
                    sbx(["policy", "allow", "network", "--sandbox", SANDBOX, rule]),
                    limit=200,
                )
            sandbox_curl(
                "только localhost:18080 — http://host.docker.internal через прокси",
                f"http://{HOST_NAME}:{HTTP_PORT}/",
            )
            sandbox_curl(
                "только localhost:18080 — напрямую",
                f"http://{HOST_NAME}:{HTTP_PORT}/",
                "--noproxy",
                "*",
            )
            for rule in (f"{HOST_NAME}:{HTTP_PORT}", f"{HOST_NAME}:{HTTPS_PORT}"):
                show(
                    f"policy allow {rule}",
                    sbx(["policy", "allow", "network", "--sandbox", SANDBOX, rule]),
                    limit=200,
                )
            sandbox_curl(
                "плюс host.docker.internal:18080 — через прокси", f"http://{HOST_NAME}:{HTTP_PORT}/"
            )
            sandbox_curl(
                "плюс host.docker.internal:18080 — напрямую",
                f"http://{HOST_NAME}:{HTTP_PORT}/",
                "--noproxy",
                "*",
            )
            sandbox_curl(
                "http://localhost:18080 в песочнице (её собственная петля)",
                "http://localhost:18080/",
            )
            _, out, _, _ = sbx(["policy", "ls", "--json"])
            try:
                for rule in json.loads(out).get("rules", []):
                    if rule.get("sandbox_id") == SANDBOX:
                        print("     ", rule.get("decision"), rule.get("resources"))
            except ValueError:
                pass

            print("=== 4. цепочка TLS из песочницы")
            chain_as_seen("openssl s_client напрямую", via_proxy=False)
            chain_as_seen("openssl s_client через прокси sbx", via_proxy=True)
            sandbox_curl(
                "https через прокси, без доверия", f"https://{HOST_NAME}:{HTTPS_PORT}/v1/models"
            )
            sandbox_curl(
                "https напрямую (--noproxy), без доверия",
                f"https://{HOST_NAME}:{HTTPS_PORT}/v1/models",
                "--noproxy",
                "*",
            )
            node_fetch("Node fetch, без доверия")
            password = agent_password(port, headers)
            agent_models_via_api(password)

            print("=== 5. установка тестового центра в песочницу")
            code, body = api(
                port,
                headers,
                "/certificates",
                method="POST",
                body={"name": CERT_NAME, "content": ca_pem},
            )
            print(f"--- импорт центра в хранилище: POST /certificates -> {code}")
            imported_cert = code == 201
            if not imported_cert:
                print("   ", json.dumps(body, ensure_ascii=False)[:300])
                return 1
            code, payload = api(
                port,
                headers,
                f"/sandboxes/{SANDBOX}/certificates",
                method="POST",
                body={"name": CERT_NAME},
            )
            final, _lines, seconds = launch_probe.wait_operation(
                port, headers, str(payload.get("id"))
            )
            print(f"--- cert.install: {code} {final.get('status')} за {seconds:.1f}s")
            for step in final.get("steps", []):
                detail = step.get("detail")
                print(
                    f"     {step.get('id'):9} {step.get('status'):10} {json.dumps(detail, ensure_ascii=False) if detail else ''}"
                )
            chain_as_seen("openssl s_client через прокси, после установки", via_proxy=True)
            sandbox_curl(
                "https через прокси, центр установлен",
                f"https://{HOST_NAME}:{HTTPS_PORT}/v1/models",
            )
            sandbox_curl(
                "https напрямую (--noproxy), центр установлен",
                f"https://{HOST_NAME}:{HTTPS_PORT}/v1/models",
                "--noproxy",
                "*",
            )
            node_fetch("Node fetch, центр установлен")
            show(
                "переменные доверия в песочнице",
                inside(SANDBOX, "printenv", "NODE_EXTRA_CA_CERTS"),
                limit=100,
            )
            agent_models_via_api(agent_password(port, headers))
        finally:
            if imported_cert:
                code, _ = api(port, headers, f"/certificates/{CERT_NAME}", method="DELETE")
                print(f"--- удаление центра из хранилища: {code}")
            if created_profile:
                code, _ = api(port, headers, f"/profiles/{PROFILE}", method="DELETE")
                print(f"--- удаление профиля: {code}")
            show(f"rm --force {SANDBOX}", sbx(["rm", "--force", SANDBOX]))
            for reference in sorted(set(pipeline_probe.template_tags()) - templates_before):
                show(f"template rm {reference}", sbx(["template", "rm", "--force", reference]))
            pipeline_probe.stop_core(proc, data_dir)
            plain.shutdown()
            secure.shutdown()
            print("ядро и стенд остановлены")
            print(
                "шаблонов после:",
                len(pipeline_probe.template_tags()),
                "| было:",
                len(templates_before),
            )
            print("песочницы после:", pipeline_probe.sandbox_names())
    return 0


if __name__ == "__main__":
    sys.exit(main())
