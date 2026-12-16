"""Проверка TLS по шагам через приложение на настоящем sbx (T-2.7.18; FR-CRT-08, FR-CRT-11).

Стенд тот же, что в ``run.py`` (HTTPS-служба на хосте, подписанная тестовым
центром), но шаги выполняет операция приложения ``cert.tls_check``
(``POST /sandboxes/{имя}/tls-check``). Два провайдера библиотеки:

- ``probe-public`` — публичный адрес: центру доверяют и хост, и песочница,
  вопрос только в правиле сети;
- ``probe-tls-local`` — служба стенда (``host.docker.internal:18443``): хост
  тестовому центру не доверяет (хранилище ОС не трогаем), поэтому вердикт —
  ``fix_host``, а шаги песочницы показывают путь: 403 без правила → ошибка
  проверки цепочки без доверия → 200 после ``cert.install``.

Запуск из корня репозитория:

    uv run --project core python -u tools/checks/tls/run_app.py <каталог данных>

Очистка: сертификат и документы провайдеров пробы, песочница, службы стенда,
ядро. Ключ тестового центра живёт только в памяти процесса.
"""

from __future__ import annotations

import importlib.util
import json
import sys
import tempfile
import time
from pathlib import Path

from cryptography.hazmat.primitives import serialization

REPO_ROOT = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parent


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


stand = _load("tls_stand", HERE / "run.py")
probe = _load("pipeline_probe", REPO_ROOT / "tools" / "checks" / "pipeline" / "probe.py")

SANDBOX = "sbxstudio-probe-tls-app"
PUBLIC_PROVIDER = "probe-public"
LOCAL_PROVIDER = "probe-tls-local"
PUBLIC_ENDPOINT = "https://example.com/"
LOCAL_ENDPOINT = f"https://{stand.HOST_NAME}:{stand.HTTPS_PORT}/v1"
CERT_NAME = "probe-tls-app-ca"


def _api(port: int, headers: dict[str, str], path: str, *, method: str = "GET", body: object | None = None):
    return probe.api(port, headers, path, method=method, body=body)


def _wait(port: int, headers: dict[str, str], title: str, code: int, operation: object) -> dict:
    if code != 202 or not isinstance(operation, dict):
        raise RuntimeError(f"{title}: -> {code} {json.dumps(operation, ensure_ascii=False)[:300]}")
    final, _ = probe.wait_operation(port, headers, str(operation.get("id")))
    if final.get("status") != "succeeded":
        raise RuntimeError(f"{title}: {final.get('status')} {json.dumps(final.get('error'), ensure_ascii=False)[:300]}")
    return final


def run_check(port: int, headers: dict[str, str], provider: str) -> dict:
    """Подаёт cert.tls_check и печатает шаги с подробностями; возвращает операцию."""
    started = time.monotonic()
    code, operation = _api(port, headers, f"/sandboxes/{SANDBOX}/tls-check", method="POST", body={"provider": provider})
    if code != 202 or not isinstance(operation, dict):
        print(f"--- проверка {provider}: POST tls-check -> {code}", json.dumps(operation, ensure_ascii=False)[:300])
        return {}
    final, _ = probe.wait_operation(port, headers, str(operation.get("id")))
    print(f"--- проверка {provider}: {final.get('status')} за {time.monotonic() - started:.1f} с")
    for step in final.get("steps", []):
        detail = step.get("detail")
        text = json.dumps(detail, ensure_ascii=False) if detail else ""
        print(f"     {step.get('id'):9} {step.get('status'):10} {text[:260]}")
    if final.get("error"):
        print("     ошибка:", json.dumps(final.get("error"), ensure_ascii=False)[:300])
    return final


def step_detail(final: dict, step_id: str) -> dict:
    for step in final.get("steps", []):
        if step.get("id") == step_id:
            detail = step.get("detail")
            return detail if isinstance(detail, dict) else {}
    return {}


def main() -> int:
    if len(sys.argv) != 2:
        print("нужен каталог данных с библиотекой (даёт tools/checks/pipeline)")
        return 2
    data_dir = Path(sys.argv[1]).resolve()
    ca, _ca_key, server, server_key = stand.make_certificates()
    ca_pem = ca.public_bytes(serialization.Encoding.PEM).decode("ascii")
    with tempfile.TemporaryDirectory(prefix="sbx-tls-app-") as tmp_name:
        plain, secure, _ = stand.start_servers(ca, server, server_key, Path(tmp_name))
        templates_before = set(probe.template_tags())
        proc, port, headers = probe.start_core(data_dir)
        print(f"ядро запущено на порту {port}; стенд: {LOCAL_ENDPOINT}")
        imported_cert = False
        attached = False
        try:
            reference = next((item for item in probe.template_tags() if "opencode:" in item), None)
            if reference is None:
                print("нет шаблона образа opencode — сначала tools/checks/pipeline")
                return 2
            code, operation = _api(
                port,
                headers,
                "/sandboxes",
                method="POST",
                body={"name": SANDBOX, "template": reference, "agent": "opencode", "workspaces": []},
            )
            _wait(port, headers, f"создание песочницы из {reference}", code, operation)
            for name, endpoint in ((PUBLIC_PROVIDER, PUBLIC_ENDPOINT), (LOCAL_PROVIDER, LOCAL_ENDPOINT)):
                code, body = _api(
                    port,
                    headers,
                    f"/providers/{name}",
                    method="PUT",
                    body={"document": {"schema": 1, "title": name, "endpoint": endpoint}},
                )
                print(f"--- провайдер {name}: PUT -> {code}")

            print("=== 1. публичный адрес, правила нет")
            public_no_rule = run_check(port, headers, PUBLIC_PROVIDER)
            code, operation = _api(
                port, headers, f"/sandboxes/{SANDBOX}/rules", method="POST",
                body={"decision": "allow", "resources": ["example.com:443"]},
            )
            _wait(port, headers, "разрешение example.com:443", code, operation)
            print("=== 2. публичный адрес, правило выдано")
            public_rule = run_check(port, headers, PUBLIC_PROVIDER)

            print("=== 3. служба стенда, правила нет")
            local_no_rule = run_check(port, headers, LOCAL_PROVIDER)
            code, operation = _api(
                port, headers, f"/sandboxes/{SANDBOX}/rules", method="POST",
                body={"decision": "allow", "resources": [f"localhost:{stand.HTTPS_PORT}"]},
            )
            _wait(port, headers, f"разрешение localhost:{stand.HTTPS_PORT}", code, operation)
            print("=== 4. служба стенда, правило localhost выдано, доверия нет")
            local_no_trust = run_check(port, headers, LOCAL_PROVIDER)

            print("=== 5. установка центра в песочницу и повторная проверка")
            code, body = _api(port, headers, "/certificates", method="POST", body={"name": CERT_NAME, "content": ca_pem})
            imported_cert = code == 201
            print(f"--- импорт центра в хранилище: {code}")
            code, envelope = _api(port, headers, f"/providers/{LOCAL_PROVIDER}")
            document = dict(envelope.get("document", {}))
            document["certificates"] = [CERT_NAME]
            code, _ = _api(
                port, headers, f"/providers/{LOCAL_PROVIDER}", method="PUT",
                body={"document": document, "baseHash": envelope.get("hash")},
            )
            attached = code == 200
            print(f"--- центр привязан к провайдеру: {code}")
            with_cert = run_check(port, headers, LOCAL_PROVIDER)
            code, operation = _api(
                port, headers, f"/sandboxes/{SANDBOX}/certificates", method="POST", body={"name": CERT_NAME}
            )
            install = _wait(port, headers, "cert.install", code, operation)
            print(f"--- cert.install: {install.get('status')}")
            local_installed = run_check(port, headers, LOCAL_PROVIDER)

            print()
            print("Итог (вердикт → подробности шагов rule / host / sandbox / agent)")
            for label, final in (
                ("1. публичный, без правила", public_no_rule),
                ("2. публичный, с правилом", public_rule),
                ("3. стенд, без правила", local_no_rule),
                ("4. стенд, правило, без доверия", local_no_trust),
                ("5. стенд после cert.install", local_installed),
            ):
                verdict = step_detail(final, "verdict")
                print(f"{label}: {verdict.get('verdict')} (chainVerifiedAt={verdict.get('chainVerifiedAt')})")
                for step_id in ("rule", "host", "sandbox", "agent", "chain"):
                    print(f"     {step_id}: {json.dumps(step_detail(final, step_id), ensure_ascii=False)[:200]}")
            print("с сертификатом провайдера в документе, вердикт 4:", json.dumps(step_detail(with_cert, "verdict"), ensure_ascii=False)[:300])
        finally:
            if attached:
                code, envelope = _api(port, headers, f"/providers/{LOCAL_PROVIDER}")
                if code == 200 and isinstance(envelope, dict):
                    document = dict(envelope.get("document", {}))
                    document["certificates"] = []
                    _api(port, headers, f"/providers/{LOCAL_PROVIDER}", method="PUT", body={"document": document, "baseHash": envelope.get("hash")})
            if imported_cert:
                code, _ = _api(port, headers, f"/certificates/{CERT_NAME}", method="DELETE")
                print(f"--- удаление центра из хранилища: {code}")
            probe.stop_core(proc, data_dir)
            for name in (PUBLIC_PROVIDER, LOCAL_PROVIDER):
                for path in (data_dir / "library" / "providers").glob(f"{name}.yaml"):
                    path.unlink()
                    print(f"--- удалён документ {path.name}")
            print(f"rm --force {SANDBOX}:", probe.sbx_json(["rm", "--force", SANDBOX])[0])
            plain.shutdown()
            secure.shutdown()
            print("шаблонов после:", len(probe.template_tags()), "| было:", len(templates_before))
            print("песочницы после:", probe.sandbox_names())
    return 0


if __name__ == "__main__":
    sys.exit(main())
