"""Сертификаты на настоящем sbx (пакет 2.7, FR-CRT-01…04, 06, 07, 09, 10).

Ядро запускается в настоящем режиме (без --demo) с отдельным каталогом данных
со стартовой библиотекой (даёт проба ``tools/checks/pipeline``). Тестовый
корневой центр, промежуточный центр и лист ``corp.test`` генерируются на хосте
``cryptography``; закрытый ключ и контейнер PKCS#12 — те же ключи. Далее через
API:

1. импорт в хранилище: PEM, DER в base64, файл с закрытым ключом, PKCS#12,
   мусор, повтор; список и карточка;
2. проверка библиотеки (операция ``library.check``) и «Доктор» при файле с
   закрытым ключом в ``certs/``;
3. запуск профиля — работающая песочница с сервером агента;
4. список сертификатов песочницы, установка (сначала один промежуточный
   центр, затем корневой, затем промежуточный снова), проверки изнутри
   песочницы, удаление;
5. очистка: профиль, песочница, добавленные шаблоны, ядро.

Запуск из корня репозитория:

    uv run --project core python -u tools/checks/certificates/run.py <каталог данных>

Значения ключей в вывод не попадают; ключи создаются во временном каталоге.
"""

from __future__ import annotations

import base64
import datetime as dt
import json
import sys
import tempfile
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import NameOID

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "tools" / "checks" / "launch"))

import run as launch_probe  # noqa: E402

pipeline_probe = launch_probe.pipeline_probe
api = pipeline_probe.api
inside = launch_probe.inside
show = launch_probe.show

PROFILE = "probe-certs"
SANDBOX = "sbxstudio-probe-certs"
#: Порт образа (4096) на машине разработки занимает другая песочница: проба
#: публикует сервер агента на свободный порт хоста.
HOST_PORT = 14198


def _name(common_name: str) -> x509.Name:
    return x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, common_name)])


def _ca(
    key: ec.EllipticCurvePrivateKey,
    subject: str,
    issuer_name: x509.Name,
    issuer_key: ec.EllipticCurvePrivateKey,
    days: int,
    path_length: int,
) -> x509.Certificate:
    now = dt.datetime.now(dt.UTC)
    return (
        x509.CertificateBuilder()
        .subject_name(_name(subject))
        .issuer_name(issuer_name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=5))
        .not_valid_after(now + dt.timedelta(days=days))
        .add_extension(x509.BasicConstraints(ca=True, path_length=path_length), critical=True)
        .add_extension(
            x509.KeyUsage(False, False, False, False, False, True, True, False, False),
            critical=True,
        )
        .sign(issuer_key, hashes.SHA256())
    )


def make_material() -> dict[str, bytes]:
    """Тестовая цепочка и запрещённые к импорту файлы (все ключи остаются в памяти)."""
    root_key = ec.generate_private_key(ec.SECP256R1())
    intermediate_key = ec.generate_private_key(ec.SECP256R1())
    leaf_key = ec.generate_private_key(ec.SECP256R1())
    root = _ca(
        root_key, "sbx-studio Probe Root CA", _name("sbx-studio Probe Root CA"), root_key, 365, 1
    )
    intermediate = _ca(
        intermediate_key,
        "sbx-studio Probe Intermediate CA",
        root.subject,
        root_key,
        300,
        0,
    )
    now = dt.datetime.now(dt.UTC)
    leaf = (
        x509.CertificateBuilder()
        .subject_name(_name("corp.test"))
        .issuer_name(intermediate.subject)
        .public_key(leaf_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=5))
        .not_valid_after(now + dt.timedelta(days=90))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.SubjectAlternativeName([x509.DNSName("corp.test")]), critical=False)
        .sign(intermediate_key, hashes.SHA256())
    )
    return {
        "root": root.public_bytes(serialization.Encoding.PEM),
        "intermediate": intermediate.public_bytes(serialization.Encoding.PEM),
        "leaf": leaf.public_bytes(serialization.Encoding.PEM),
        "root_der": root.public_bytes(serialization.Encoding.DER),
        "intermediate_der": intermediate.public_bytes(serialization.Encoding.DER),
        "private_key": leaf_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        ),
        "pkcs12": pkcs12.serialize_key_and_certificates(
            name=b"probe",
            key=leaf_key,
            cert=leaf,
            cas=[root],
            encryption_algorithm=serialization.BestAvailableEncryption(b"probe-pass"),
        ),
    }


def post_certificate(
    port: int, headers: dict[str, str], name: str, content: str
) -> tuple[int, object]:
    return api(
        port, headers, "/certificates", method="POST", body={"name": name, "content": content}
    )


def summarize(code: int, body: object) -> str:
    if not isinstance(body, dict):
        return f"{code} {json.dumps(body, ensure_ascii=False)[:200]}"
    if "error" in body:
        error = body["error"]
        return f"{code} {error.get('code')} {json.dumps(error.get('params'), ensure_ascii=False)}"
    chain = [
        (item.get("kind"), item.get("daysLeft"), item.get("expiresSoon"), item.get("expired"))
        for item in body.get("chain", [])
    ]
    return (
        f"{code} name={body.get('name')} chain={chain} daysLeft={body.get('daysLeft')} "
        f"pem={len(str(body.get('pem', '')))} problem={body.get('problem')}"
    )


def launch(port: int, headers: dict[str, str], title: str) -> dict | None:
    code, operation = api(port, headers, f"/profiles/{PROFILE}/launch", method="POST")
    print(f"=== {title}: POST launch -> {code}")
    if code != 202 or not isinstance(operation, dict):
        print("   ", json.dumps(operation, ensure_ascii=False)[:500])
        return None
    final, _lines, seconds = launch_probe.wait_operation(port, headers, str(operation.get("id")))
    print(f"   статус: {final.get('status')} за {seconds:.1f}s")
    if final.get("error"):
        print("   ошибка:", json.dumps(final.get("error"), ensure_ascii=False)[:600])
    for step in final.get("steps", []):
        detail = step.get("detail")
        print(
            f"     {step.get('id'):9} {step.get('status'):10} "
            f"{json.dumps(detail, ensure_ascii=False) if detail else ''}"
        )
    return final


def update_profile(port: int, headers: dict[str, str], **changes: object) -> int:
    """Правка профиля: читает текущий, меняет заданные поля корня, кладёт назад."""
    code, view = api(port, headers, f"/profiles/{PROFILE}")
    if code != 200 or not isinstance(view, dict):
        return code
    body = dict(view["profile"])
    for key in ("createdAt", "updatedAt"):
        body.pop(key, None)
    body.update(changes)
    code, _ = api(port, headers, f"/profiles/{PROFILE}", method="PUT", body=body)
    return code


def sandbox_certificates(port: int, headers: dict[str, str], title: str) -> dict | None:
    code, body = api(port, headers, f"/sandboxes/{SANDBOX}/certificates")
    print(f"-- {title}: GET /sandboxes/{SANDBOX}/certificates -> {code}")
    if isinstance(body, dict):
        print(
            "   builtin:",
            [(item.get("name"), item.get("inImage")) for item in body.get("builtin", [])],
        )
        print(
            "   manual:",
            [
                (item.get("name"), item.get("temporary"), item.get("inImage"))
                for item in body.get("manual", [])
            ],
        )
        print("   installedCount:", body.get("installedCount"))
    else:
        print("   ", json.dumps(body, ensure_ascii=False)[:300])
    return body if isinstance(body, dict) else None


def certificate_operation(
    port: int, headers: dict[str, str], title: str, method: str, path: str, body: object
) -> dict | None:
    code, operation = api(port, headers, path, method=method, body=body)
    print(f"=== {title}: {method} {path} -> {code}")
    if code != 202 or not isinstance(operation, dict):
        print("   ", json.dumps(operation, ensure_ascii=False)[:500])
        return None
    final, lines, seconds = launch_probe.wait_operation(port, headers, str(operation.get("id")))
    print(f"   статус: {final.get('status')} за {seconds:.1f}s")
    if final.get("error"):
        print("   ошибка:", json.dumps(final.get("error"), ensure_ascii=False)[:600])
    for step in final.get("steps", []):
        print(
            f"     {step.get('id'):9} {step.get('status'):10} {json.dumps(step.get('detail'), ensure_ascii=False) if step.get('detail') else ''}"
        )
    launch_probe.print_log(lines, limit=14)
    return final


def trust_checks(stage: str) -> None:
    """Что видит openssl в песочнице: файлы центра и доверие листу corp.test."""
    show(f"[{stage}] файлы центра", inside(SANDBOX, "ls", "/usr/local/share/ca-certificates"))
    show(
        f"[{stage}] ссылки хранилища",
        inside(SANDBOX, "find", "/etc/ssl/certs", "-maxdepth", "1", "-name", "sbx-studio*"),
    )
    verification = inside(
        SANDBOX,
        "env",
        "-u",
        "BASH_ENV",
        "bash",
        "-c",
        "cat > /tmp/sbx-probe-leaf.pem; openssl verify -CAfile /etc/ssl/certs/ca-certificates.crt /tmp/sbx-probe-leaf.pem 2>&1",
        stdin=MATERIAL["leaf"].decode("utf-8"),
    )
    show(f"[{stage}] openssl verify corp.test (хранилище системы)", verification, limit=300)
    print(f"   сервер агента: {launch_probe.http_status(HOST_PORT)}")


def main() -> int:
    global MATERIAL
    if len(sys.argv) != 2:
        print("нужен каталог данных с библиотекой (даёт tools/checks/pipeline)")
        return 2
    data_dir = Path(sys.argv[1]).resolve()
    MATERIAL = make_material()
    templates_before = set(pipeline_probe.template_tags())
    print("шаблонов до:", len(templates_before), "| песочницы до:", pipeline_probe.sandbox_names())

    proc, port, headers = pipeline_probe.start_core(data_dir)
    print(f"ядро запущено на порту {port}")
    created_profile = False
    certs_dir = data_dir / "library" / "certs"
    try:
        # 1. Хранилище.
        print("=== 1. импорт в хранилище")
        cases: list[tuple[str, str, str]] = [
            ("corp-root", "PEM корневого центра", MATERIAL["root"].decode("utf-8")),
            (
                "corp-intermediate",
                "DER промежуточного центра в base64",
                base64.b64encode(MATERIAL["intermediate_der"]).decode(),
            ),
            ("leak-key", "PEM с закрытым ключом", MATERIAL["private_key"].decode("utf-8")),
            ("leak-p12", "PKCS#12 в base64", base64.b64encode(MATERIAL["pkcs12"]).decode()),
            ("garbage", "мусор", "это не сертификат\n"),
            ("Bad_Name", "недопустимое имя", MATERIAL["root"].decode("utf-8")),
        ]
        for name, title, content in cases:
            code, body = post_certificate(port, headers, name, content)
            print(f"--- {title}: {summarize(code, body)}")
        code, body = post_certificate(port, headers, "corp-root", MATERIAL["root"].decode("utf-8"))
        print(f"--- повтор: {summarize(code, body)}")
        leaked = MATERIAL["private_key"].decode().splitlines()[1][:24]
        code, body = api(port, headers, "/certificates")
        print(
            f"--- список: {code}",
            [(item.get("name"), item.get("usedBy")) for item in body]
            if isinstance(body, list)
            else body,
        )
        files = sorted(path.name for path in certs_dir.iterdir()) if certs_dir.is_dir() else []
        print("   файлы certs/:", files)
        for path in certs_dir.iterdir() if certs_dir.is_dir() else []:
            if leaked.encode() in path.read_bytes():
                print("   ЗАКРЫТЫЙ КЛЮЧ НАЙДЕН В ФАЙЛЕ:", path.name)
        code, body = api(port, headers, "/certificates/corp-intermediate")
        print("--- карточка:", summarize(code, body))

        # 2. Проверка библиотеки и «Доктор».
        print("=== 2. закрытый ключ в certs/ и проверки")
        leak_path = certs_dir / "leak-on-disk.pem"
        leak_path.write_bytes(MATERIAL["private_key"])
        final = certificate_operation(
            port, headers, "проверка библиотеки (ключ на месте)", "POST", "/library/check", None
        )
        if final:
            print(
                "   статус проверки:",
                final.get("status"),
                "| ошибка:",
                json.dumps(final.get("error"), ensure_ascii=False)[:300],
            )
        code, body = api(port, headers, "/system/health/refresh", method="POST")
        if isinstance(body, dict):
            for check in body.get("checks", []):
                if check.get("id") in ("certificates", "sandbox-certificates") or "cert" in str(
                    check.get("id")
                ):
                    print(
                        f"   «Доктор» {check.get('id')}: {check.get('status')} {json.dumps(check.get('problem') or check.get('detail'), ensure_ascii=False)[:200]}"
                    )
        leak_path.unlink()
        final = certificate_operation(
            port, headers, "проверка библиотеки (ключ убран)", "POST", "/library/check", None
        )
        if final:
            print("   статус проверки:", final.get("status"))

        # 3. Песочница через запуск профиля.
        code, view = api(
            port,
            headers,
            "/profiles",
            method="POST",
            body={
                "id": PROFILE,
                "title": "Проба сертификатов",
                "image": launch_probe.IMAGE,
                "sandbox": {"name": SANDBOX, "mode": "server"},
                "launch": {"openClient": "none", "workspaceLink": False},
            },
        )
        print(f"--- профиль: POST /profiles -> {code}")
        if code != 201:
            print("   ", json.dumps(view, ensure_ascii=False)[:400])
            return 1
        created_profile = True
        if not launch_probe.build_image(port, headers):
            return 1
        final = launch(port, headers, "3a. запуск с портом образа (4096)")
        if final is not None and final.get("status") != "succeeded":
            # Порт хоста занят (на машине разработки - другой песочницей): проба
            # публикует сервер на свободный порт и повторяет запуск.
            code = update_profile(
                port,
                headers,
                sandbox={
                    "name": SANDBOX,
                    "mode": "server",
                    "ports": [{"sandbox": 4096, "host": HOST_PORT}],
                },
            )
            print(f"--- правка профиля (порт хоста {HOST_PORT}): PUT -> {code}")
            final = launch(port, headers, "3b. запуск со свободным портом хоста")
        if final is None or final.get("status") != "succeeded":
            return 1

        # 4. Сертификаты песочницы.
        print("=== 4. сертификаты песочницы")
        sandbox_certificates(port, headers, "до установки")
        trust_checks("до установки")
        certificate_operation(
            port,
            headers,
            "4a. промежуточный центр без корневого",
            "POST",
            f"/sandboxes/{SANDBOX}/certificates",
            {"name": "corp-intermediate"},
        )
        sandbox_certificates(port, headers, "после промежуточного")
        certificate_operation(
            port,
            headers,
            "4b. корневой центр",
            "POST",
            f"/sandboxes/{SANDBOX}/certificates",
            {"name": "corp-root"},
        )
        trust_checks("после корневого")
        certificate_operation(
            port,
            headers,
            "4c. промежуточный центр снова",
            "POST",
            f"/sandboxes/{SANDBOX}/certificates",
            {"name": "corp-intermediate"},
        )
        trust_checks("после обоих")
        sandbox_certificates(port, headers, "после обоих")
        show(
            "владелец журнала хука",
            inside(SANDBOX, "stat", "-c", "%U:%G %a %n", "/tmp/opencode-service.log"),
        )
        certificate_operation(
            port,
            headers,
            "4d. удаление промежуточного",
            "DELETE",
            f"/sandboxes/{SANDBOX}/certificates/corp-intermediate",
            None,
        )
        trust_checks("после удаления")
        sandbox_certificates(port, headers, "после удаления")
        certificate_operation(
            port,
            headers,
            "4e. удаление отсутствующего",
            "DELETE",
            f"/sandboxes/{SANDBOX}/certificates/corp-intermediate",
            None,
        )
        code, body = api(port, headers, "/certificates/leak-p12", method="DELETE")
        print(
            f"--- удаление несуществующего в хранилище: {code}",
            json.dumps(body, ensure_ascii=False)[:200],
        )
    finally:
        if created_profile:
            code, _ = api(port, headers, f"/profiles/{PROFILE}", method="DELETE")
            print(f"--- удаление профиля: {code}")
        show(f"rm --force {SANDBOX}", launch_probe.sbx(["rm", "--force", SANDBOX]))
        for name in ("corp-root", "corp-intermediate"):
            if (certs_dir / f"{name}.pem").is_file():
                code, _ = api(port, headers, f"/certificates/{name}", method="DELETE")
                print(f"--- удаление сертификата {name}: {code}")
        for reference in sorted(set(pipeline_probe.template_tags()) - templates_before):
            show(
                f"template rm {reference}",
                launch_probe.sbx(["template", "rm", "--force", reference]),
            )
        pipeline_probe.stop_core(proc, data_dir)
        print("ядро остановлено")
        print(
            "шаблонов после:", len(pipeline_probe.template_tags()), "| было:", len(templates_before)
        )
        print("песочницы после:", pipeline_probe.sandbox_names())
        print(
            "файлы certs/ после:",
            sorted(path.name for path in certs_dir.iterdir()) if certs_dir.is_dir() else [],
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
