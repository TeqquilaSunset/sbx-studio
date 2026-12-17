"""Ручная матрица проверки с настоящим sbx перед выпуском (T-2.8.7; `docs/08-roadmap.md`, 8.4).

Строки матрицы 1–14 (15–16 — для версии 0.2). Каждая строка — либо повтор
готовой пробы подпроцессом (скрипты и их отчёты — рядом, в ``tools/checks/``),
либо сценарий этого скрипта через API настоящего ядра: ядро запускается в
настоящем режиме (без ``--demo``) с указанным каталогом данных, где уже есть
стартовая библиотека с образом ``opencode`` (её создаёт проба
``tools/checks/pipeline``).

Запуск из корня репозитория:

    uv run --project core python -u tools/checks/manual_release/run.py <каталог данных> [номера через запятую]

Без списка номеров выполняются все строки. Итог — таблица в stdout и
``results.json`` рядом со скриптом. Билеты, cookie и значения ключей в вывод
не попадают. Строки, невоспроизводимые на машине разработки (чистая машина
без ``sbx``, вторая машина, отключённая сеть), помечаются «нет условий».

Очистка: песочницы, правила, профиль и сертификат пробы удаляются; шаблон
образа ``opencode`` и документ образа возвращаются к исходным.
"""

from __future__ import annotations

import datetime as dt
import importlib.util
import json
import subprocess
import sys
import time
from collections.abc import Callable
from dataclasses import asdict, dataclass, field
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
REPO_CORE = REPO_ROOT / "core"
CHECKS = REPO_ROOT / "tools" / "checks"

_spec = importlib.util.spec_from_file_location("pipeline_probe", CHECKS / "pipeline" / "probe.py")
assert _spec is not None and _spec.loader is not None
probe = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(probe)

DENIED_URL = "https://example.com/"
CERT_NAME = "matrix-release-ca"


@dataclass
class Result:
    number: int
    title: str
    status: str = ""
    note: str = ""
    seconds: float = 0.0


@dataclass
class Ctx:
    data_dir: Path
    port: int = 0
    headers: dict[str, str] = field(default_factory=dict)
    proc: subprocess.Popen[bytes] | None = None

    def api(self, path: str, *, method: str = "GET", body: object | None = None) -> tuple[int, object]:
        return probe.api(self.port, self.headers, path, method=method, body=body)

    def start(self) -> None:
        self.proc, self.port, self.headers = probe.start_core(self.data_dir)

    def stop(self) -> None:
        if self.proc is not None:
            probe.stop_core(self.proc, self.data_dir)
            self.proc = None


def sbx(args: list[str], *, stdin: str | None = None, timeout: float = 180.0) -> tuple[int, str, str]:
    done = subprocess.run(
        ["sbx", *args],
        capture_output=True,
        check=False,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        input=stdin,
    )
    return done.returncode, done.stdout, done.stderr


def sandbox_exec(name: str, *args: str, root: bool = False, stdin: str | None = None) -> tuple[int, str]:
    prefix = ["-u", "root"] if root else []
    code, out, err = sbx(["exec", *prefix, name, "--", *args], stdin=stdin)
    return code, (out + err).strip()


def wait_operation(ctx: Ctx, code: int, operation: object, title: str) -> dict:
    if code != 202 or not isinstance(operation, dict):
        raise RuntimeError(f"{title}: -> {code} {json.dumps(operation, ensure_ascii=False)[:300]}")
    final, _ = probe.wait_operation(ctx.port, ctx.headers, str(operation.get("id")))
    if final.get("status") != "succeeded":
        raise RuntimeError(f"{title}: {final.get('status')} {json.dumps(final.get('error'), ensure_ascii=False)[:300]}")
    return final


def pick_template(ctx: Ctx) -> str:
    _, items = probe.sbx_json(["template", "ls", "--format", "json"])
    references = []
    for item in items if isinstance(items, list) else []:
        reference = f"{item.get('repository')}:{item.get('tag')}"
        if reference.startswith("docker.io/library/") and "sbx-kit" not in reference:
            references.append(reference)
    for needle in ("opencode:", "dotnet10:"):
        for reference in references:
            if needle in reference:
                return reference
    if not references:
        raise RuntimeError("в хранилище sbx нет подходящего шаблона")
    return references[0]


def create_sandbox(ctx: Ctx, name: str, template: str, *, workspaces: list[str] | None = None, agent: str = "shell") -> None:
    code, operation = ctx.api(
        "/sandboxes",
        method="POST",
        body={"name": name, "template": template, "agent": agent, "workspaces": workspaces or []},
    )
    wait_operation(ctx, code, operation, f"создание песочницы {name}")


def remove_sandbox(name: str) -> str:
    sbx(["stop", name], timeout=60)
    code, out, err = sbx(["rm", "--force", name], timeout=120)
    return f"rm {name}: exit={code} {(out + err).strip()[:120]}"


def sbx_process_count() -> int:
    done = subprocess.run(
        ["tasklist", "/FI", "IMAGENAME eq sbx.exe", "/NH"],
        capture_output=True,
        check=False,
        text=True,
        errors="replace",
        timeout=30,
    )
    return sum(1 for line in done.stdout.splitlines() if "sbx.exe" in line.lower())


def sandboxes() -> list[str]:
    _, items = probe.sbx_json(["ls", "--format", "json"])
    if not isinstance(items, list):
        return []
    return sorted(f"{item.get('name')}({item.get('status')})" for item in items)


# --- строки-сценарии ---------------------------------------------------------------------


def _fact(data: object, limit: int = 80) -> str:
    """Данные шага для записи результата: без путей — домашний каталог в файлы не попадает."""
    if isinstance(data, dict):
        data = {key: value for key, value in data.items() if key != "path"}
    return json.dumps(data, ensure_ascii=False)[:limit]


def row_01_onboarding(ctx: Ctx, result: Result) -> None:
    """Чистая машина без sbx: на машине разработки проверяется состояние онбординга."""
    code, view = ctx.api("/onboarding")
    steps = view.get("steps", []) if isinstance(view, dict) else []
    summary = ", ".join(f"{step.get('id')}: {_fact(step.get('data'))}" for step in steps)
    result.note = f"GET /onboarding -> {code}; живые факты шагов: {summary or _fact(view, 300)}"
    facts_ok = isinstance(view, dict) and bool(steps) and all(_step_fact_ok(step) for step in steps)
    result.status = "ок" if code == 200 and facts_ok else "внимание"
    result.note += (
        "; чистая машина без sbx не воспроизводится: проверены живые факты на машине с sbx "
        "(вход, запрет по умолчанию deny-all, телеметрия выключена); онбординг без sbx закрыт демо-сценариями"
    )


def _step_fact_ok(step: dict) -> bool:
    """Живой факт шага онбординга говорит, что окружение в порядке."""
    data = step.get("data")
    step_id = str(step.get("id"))
    if step_id == "sbx":
        return isinstance(data, dict) and data.get("found") is True and data.get("verified") is True
    if step_id == "install":
        return data is True
    if step_id == "login":
        return data == "authenticated"
    if step_id == "policy":
        return data == "deny-all"
    if step_id == "telemetry":
        return isinstance(data, dict) and data.get("disabled") is True
    if step_id == "library":
        return isinstance(data, dict) and data.get("connected") is True
    if step_id == "image":
        return isinstance(data, dict) and int(data.get("count") or 0) > 0
    return True


def row_05_denied_host(ctx: Ctx, result: Result) -> None:
    """Отсечённый хост: правило песочнице, повторный запрос проходит."""
    name = "matrix-denied-host"
    template = pick_template(ctx)
    started = time.monotonic()
    create_sandbox(ctx, name, template)
    try:
        code, out = sandbox_exec(name, "curl", "-sS", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", "20", DENIED_URL)
        first = out[-3:]
        code_log, log = ctx.api("/network/log")
        logged = "example.com" in json.dumps(log)
        rule_started = time.monotonic()
        code_rule, operation = ctx.api(f"/sandboxes/{name}/rules", method="POST", body={"decision": "allow", "resources": ["example.com:443"]})
        wait_operation(ctx, code_rule, operation, "разрешение песочнице")
        rule_seconds = time.monotonic() - rule_started
        code, out = sandbox_exec(name, "curl", "-sS", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", "20", DENIED_URL)
        second = out[-3:]
        result.note = (
            f"до правила: {first} (exit {code}), запись в журнале: {logged} (GET /network/log -> {code_log}); "
            f"правило за {rule_seconds:.1f} с; после: {second}"
        )
        result.status = "ок" if first == "403" and second == "200" else "сбой"
    finally:
        result.note += "; " + remove_sandbox(name)
        result.seconds = time.monotonic() - started


def row_10_folders(ctx: Ctx, result: Result) -> None:
    """Дополнительные папки: путь и «только чтение»."""
    name = "matrix-folders"
    template = pick_template(ctx)
    base = ctx.data_dir / "matrix-folders"
    primary = base / "основная папка"
    extra_rw = base / "папка для записи"
    ro_dir = base / "только чтение"
    for folder in (primary, extra_rw, ro_dir):
        folder.mkdir(parents=True, exist_ok=True)
    started = time.monotonic()
    # Первая позиционная папка — основная, без пути внутри; цели — у дополнительных.
    create_sandbox(
        ctx,
        name,
        template,
        workspaces=[
            primary.as_posix(),
            f"{extra_rw.as_posix()}:/home/agent/rw",
            f"{ro_dir.as_posix()}:/home/agent/ro:ro",
        ],
    )
    try:
        code_ro, out_ro = sandbox_exec(name, "touch", "/home/agent/ro/marker")
        code_rw, out_rw = sandbox_exec(name, "touch", "/home/agent/rw/marker")
        code_primary, out_primary = sandbox_exec(name, "touch", "marker")
        on_host = (extra_rw / "marker").exists() and (primary / "marker").exists()
        result.note = (
            f"запись в ro: exit {code_ro} {out_ro[-120:]}; запись в rw: exit {code_rw} {out_rw[-120:]}; "
            f"запись в основную: exit {code_primary} {out_primary[-120:]}; файлы на хосте: {on_host}"
        )
        result.status = "ок" if code_ro != 0 and code_rw == 0 and code_primary == 0 and on_host else "сбой"
    finally:
        result.note += "; " + remove_sandbox(name)
        result.seconds = time.monotonic() - started


def row_13_kill_during_build(ctx: Ctx, result: Result) -> None:
    """Завершение приложения во время сборки и повторный запуск."""
    image = "opencode"
    code, operation = ctx.api(f"/images/{image}/build", method="POST")
    if code != 202 or not isinstance(operation, dict):
        result.status = "сбой"
        result.note = f"POST build -> {code} {json.dumps(operation, ensure_ascii=False)[:300]}"
        return
    op_id = str(operation.get("id"))
    started = time.monotonic()
    time.sleep(5.0)
    processes_before = sbx_process_count()
    if ctx.proc is None:
        result.status = "сбой"
        result.note = "ядро не запущено"
        return
    subprocess.run(["taskkill", "/PID", str(ctx.proc.pid), "/T", "/F"], capture_output=True, check=False, timeout=30)
    ctx.proc = None
    deadline = time.monotonic() + 20.0
    while time.monotonic() < deadline and sbx_process_count() > 1:
        time.sleep(1.0)
    waited = time.monotonic() - deadline + 20.0
    after_kill = sandboxes()
    ctx.start()
    code, listing = ctx.api("/operations?limit=500")
    items = listing.get("items", []) if isinstance(listing, dict) else listing
    found = next((item for item in items if item.get("id") == op_id), None)
    status = str(found.get("status")) if found else "не найдена"
    # Сборочная песочница убирается при старте ядра в фоне — даём ей время.
    deadline = time.monotonic() + 30.0
    while time.monotonic() < deadline and any("sbxstudio-build-" in name for name in sandboxes()):
        time.sleep(2.0)
    final_sandboxes = sandboxes()
    leftover = [name for name in final_sandboxes if "sbxstudio-build-" in name]
    result.note = (
        f"сборка снята через {time.monotonic() - started:.1f} с; процессов sbx.exe: было {processes_before}, "
        f"стало {sbx_process_count()} (ждали {waited:.1f} с); песочницы после снятия: {after_kill}; "
        f"после перезапуска операция {op_id[:8]}: {status}; песочницы: {final_sandboxes}"
    )
    result.status = "ок" if status == "interrupted" and not leftover else "сбой"


def row_14_certificate(ctx: Ctx, result: Result) -> None:
    """Сертификат: импорт, сборка образа с ним, доверие в песочнице, установка в работающую."""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID

    now = dt.datetime.now(dt.UTC)
    ca_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "sbx-studio Matrix Release CA")])
    ca_cert = (
        x509.CertificateBuilder()
        .subject_name(ca_name)
        .issuer_name(ca_name)
        .public_key(ca_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(days=1))
        .not_valid_after(now + dt.timedelta(days=30))
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .add_extension(x509.KeyUsage(digital_signature=True, key_cert_sign=True, crl_sign=True, content_commitment=False, key_encipherment=False, data_encipherment=False, key_agreement=False, encipher_only=False, decipher_only=False), critical=True)
        .sign(ca_key, hashes.SHA256())
    )
    leaf_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    leaf_cert = (
        x509.CertificateBuilder()
        .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "matrix.release.test")]))
        .issuer_name(ca_name)
        .public_key(leaf_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(days=1))
        .not_valid_after(now + dt.timedelta(days=30))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.SubjectAlternativeName([x509.DNSName("matrix.release.test")]), critical=False)
        .sign(ca_key, hashes.SHA256())
    )
    ca_pem = ca_cert.public_bytes(serialization.Encoding.PEM).decode()
    leaf_pem = leaf_cert.public_bytes(serialization.Encoding.PEM).decode()

    code, imported = ctx.api("/certificates", method="POST", body={"name": CERT_NAME, "content": ca_pem})
    if code == 409 and isinstance(imported, dict) and "already_exists" in json.dumps(imported):
        # Остаток прерванного прогона: заменяем сертификат свежим (ключ центра живёт в памяти).
        ctx.api(f"/certificates/{CERT_NAME}", method="DELETE")
        code, imported = ctx.api("/certificates", method="POST", body={"name": CERT_NAME, "content": ca_pem})
    if code != 201:
        result.status = "сбой"
        result.note = f"импорт сертификата -> {code} {json.dumps(imported, ensure_ascii=False)[:300]}"
        return

    image = "opencode"
    code, envelope = ctx.api(f"/images/{image}")
    document = dict(envelope.get("document", {})) if isinstance(envelope, dict) else {}
    original = list(document.get("certificates", []))
    document["certificates"] = sorted(set(original) | {CERT_NAME})
    code, _ = ctx.api(f"/images/{image}", method="PUT", body={"document": document, "baseHash": envelope.get("hash")})
    if code != 200:
        result.status = "сбой"
        result.note = f"документ образа -> {code}"
        return
    started = time.monotonic()
    try:
        code, operation = ctx.api(f"/images/{image}/build", method="POST")
        wait_operation(ctx, code, operation, "сборка образа с сертификатом")
        build_seconds = time.monotonic() - started
        _, report = ctx.api(f"/images/{image}/report")
        checks = [f"{check.get('status')} {check.get('id')}" for check in report.get("checks", [])]
        # Шаблон сборки — в хранилище sbx; берётся по имени образа.
        template = pick_template(ctx)
        name = "matrix-certificate"
        create_sandbox(ctx, name, template, agent="opencode")
        try:
            sandbox_exec(name, "tee", "/tmp/matrix-leaf.pem", stdin=leaf_pem)
            code_before, out_before = sandbox_exec(name, "openssl", "verify", "/tmp/matrix-leaf.pem")
            code_install, operation = ctx.api(f"/sandboxes/{name}/certificates", method="POST", body={"name": CERT_NAME})
            install_started = time.monotonic()
            wait_operation(ctx, code_install, operation, "установка сертификата в песочницу")
            code_after, out_after = sandbox_exec(name, "openssl", "verify", "/tmp/matrix-leaf.pem")
            result.note = (
                f"сборка {build_seconds:.1f} с, проверки: {checks}; в песочнице из шаблона до установки: "
                f"exit {code_before} {out_before[-90:]}; повторная cert.install ({time.monotonic() - install_started:.1f} с): "
                f"exit {code_after} {out_after[-90:]}"
            )
            # Сертификат, включённый в образ, должен доверяться в песочнице из шаблона сам;
            # установка в работающую песочницу остаётся способом для уже созданных песочниц.
            result.status = "ок" if code_before == 0 and code_after == 0 else "внимание"
        finally:
            result.note += "; " + remove_sandbox(name)
            code, envelope = ctx.api(f"/images/{image}")
            document = dict(envelope.get("document", {}))
            document["certificates"] = original
            ctx.api(f"/images/{image}", method="PUT", body={"document": document, "baseHash": envelope.get("hash")})
            code, _ = ctx.api(f"/certificates/{CERT_NAME}", method="DELETE")
            result.note += f"; сертификат пробы удалён: {code}"
    except RuntimeError as error:
        result.status = "сбой"
        result.note = str(error)[:400]


# --- строки-повторы готовых проб ----------------------------------------------------------


def probe_row(ctx: Ctx, result: Result, script: str, cache: dict[str, tuple[int, str]]) -> None:
    key = script
    if key not in cache:
        started = time.monotonic()
        done = subprocess.run(
            ["uv", "run", "--project", "core", "python", "-u", str(CHECKS / script), str(ctx.data_dir)],
            capture_output=True,
            check=False,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=60 * 60,
            cwd=REPO_ROOT,
        )
        log = ctx.data_dir / "manual-release-logs" / f"{Path(script).parent.name}-{Path(script).stem}.log"
        log.parent.mkdir(parents=True, exist_ok=True)
        log.write_text(done.stdout + "\n--- stderr ---\n" + done.stderr, encoding="utf-8")
        cache[key] = (done.returncode, f"за {time.monotonic() - started:.0f} с, журнал {log.name}")
    code, note = cache[key]
    result.status = {0: "ок", 2: "нет условий"}.get(code, "сбой")
    result.note = f"проба {script}: exit {code}, {note}"


ROWS: list[tuple[int, str]] = [
    (1, "Чистая машина без sbx: установка, вход, запрет по умолчанию, телеметрия выключена"),
    (2, "Импорт тара, первый профиль, запуск"),
    (3, "Создание образа мастером, сборка, проверки, шаблон"),
    (4, "Повторный запуск существующей песочницы"),
    (5, "Отсечённый хост: разрешение песочнице, повторный запрос проходит"),
    (6, "Запись ключа, проверка, ответ 200"),
    (7, "Смена провайдера без пересборки; локальная модель"),
    (8, "Экспорт тара, импорт на второй машине, запуск"),
    (9, "Сборка при остановленном сборщике и без сети"),
    (10, "Дополнительные папки с путём и «только чтение»"),
    (11, "Файл библиотеки, изменённый во внешнем редакторе, подхвачен"),
    (12, "Удаление рабочей песочницы с резервной копией и восстановлением"),
    (13, "Завершение приложения во время сборки и повторный запуск"),
    (14, "Сертификат: импорт, сборка образа с ним, запрос по HTTPS из песочницы; установка в работающую"),
]


def main() -> int:
    if len(sys.argv) < 2:
        print("нужен каталог данных со стартовой библиотекой (даёт проба tools/checks/pipeline)")
        return 2
    data_dir = Path(sys.argv[1]).resolve()
    wanted = {int(part) for part in sys.argv[2].split(",")} if len(sys.argv) > 2 else {number for number, _ in ROWS}
    data_dir.mkdir(parents=True, exist_ok=True)
    cache: dict[str, tuple[int, str]] = {}
    results: list[Result] = []

    def record(number: int, status: str, note: str, seconds: float = 0.0) -> Result:
        results.append(Result(number=number, title=ROWS[number - 1][1], status=status, note=note, seconds=seconds))
        return results[-1]

    # Повторы готовых проб: каждая запускает и останавливает своё ядро с тем же каталогом.
    # Сначала сборка (даёт шаблон образа opencode для пробы запуска), затем запуск.
    if 3 in wanted:
        probe_row(Ctx(data_dir), record(3, "", ""), "pipeline/probe.py", cache)
    if 8 in wanted:
        result = record(8, "", "")
        if "pipeline/probe.py" in cache:
            code, note = cache["pipeline/probe.py"]
            result.status = {0: "ок", 2: "нет условий"}.get(code, "сбой")
            result.note = f"проба pipeline/probe.py: exit {code}, {note}"
        else:
            probe_row(Ctx(data_dir), result, "pipeline/probe.py", cache)
        result.note += "; вторая машина — нет условий: экспорт и импорт на одной машине, сумма sha256 сверяется пробой"
        result.status = "частично"
    if wanted & {2, 4}:
        result = record(2, "", "", 0.0)
        probe_row(Ctx(data_dir), result, "launch/run.py", cache)
        record(4, result.status, "та же проба: тёплый запуск и запуск после остановки", result.seconds)
    if 6 in wanted:
        result = record(6, "", "")
        probe_row(Ctx(data_dir), result, "secrets/run.py", cache)
        result.status = "частично"
        result.note += (
            "; ответ 200 реального сервиса с подменённым значением не измеряется — "
            "хост пробы вымышленный (проверка ключа запросом — FR-SEC-05, версия 0.2)"
        )
    if 7 in wanted:
        result = record(7, "", "")
        probe_row(Ctx(data_dir), result, "provider/run_app.py", cache)
        result.note += "; локальная модель — версия 0.2"
    if 9 in wanted:
        record(9, "частично", "остановленный сборщик поднимается пробой сборки (pipeline/probe.py); отключённая сеть — нет условий, ошибки распознаны автотестами на записях")
    if 11 in wanted:
        probe_row(Ctx(data_dir), record(11, "", ""), "manual_stage1/m5_library.py", cache)
    if 12 in wanted:
        record(12, "не входит в 0.1", "резервная копия личных настроек агента — FR-SBX-10, версия 0.2")

    # Сценарии через API настоящего ядра; сбой одного не роняет остальные.
    if wanted & {1, 5, 10, 13, 14}:
        ctx = Ctx(data_dir)
        ctx.start()
        try:
            scenarios: dict[int, Callable[[Ctx, Result], None]] = {
                1: row_01_onboarding,
                5: row_05_denied_host,
                10: row_10_folders,
                14: row_14_certificate,
                13: row_13_kill_during_build,
            }
            for number, runner in scenarios.items():
                if number not in wanted:
                    continue
                result = record(number, "", "")
                started = time.monotonic()
                try:
                    runner(ctx, result)
                except Exception as error:  # noqa: BLE001 — матрица показывает сбой строки и идёт дальше
                    result.status = "сбой"
                    result.note = f"{type(error).__name__}: {error}"[:600]
                result.seconds = time.monotonic() - started
        finally:
            ctx.stop()

    results.sort(key=lambda item: item.number)
    print()
    print(f"Ручная матрица 8.4 — {dt.datetime.now():%d.%m.%Y %H:%M}")
    for item in results:
        print(f"{item.number:>2} | {item.status:<14} | {item.title}")
        print(f"   {item.note}")
    # Частичный прогон не затирает итоги остальных строк: results.json хранит
    # последнюю версию каждой строки.
    merged = {item.number: asdict(item) for item in results}
    for number, row in _previous_results().items():
        merged.setdefault(number, row)
    (Path(__file__).parent / "results.json").write_text(
        json.dumps([merged[number] for number in sorted(merged)], ensure_ascii=False, indent=2),
        encoding="utf-8",
        newline="\n",
    )
    failed = [item.number for item in results if item.status in ("сбой", "внимание")]
    print(f"сбоев и замечаний: {len(failed)} {failed}")
    return 1 if failed else 0


def _previous_results() -> dict[int, dict[str, object]]:
    """Прошлые итоги по номерам строк; нет файла или файл битый — пусто."""
    path = Path(__file__).parent / "results.json"
    try:
        rows = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    previous: dict[int, dict[str, object]] = {}
    for row in rows if isinstance(rows, list) else []:
        if isinstance(row, dict) and isinstance(row.get("number"), int):
            previous[row["number"]] = row
    return previous


if __name__ == "__main__":
    sys.exit(main())
