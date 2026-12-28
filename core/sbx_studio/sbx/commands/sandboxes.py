"""Команды песочниц: ``create``, ``run --detach``, ``port publish/unpublish``.

Примесь настоящего клиента (``SandboxesCommands``) работает через ``_run`` и
``_runner`` хоста (``SbxClient``), примесь подделки (``SandboxesFake``) честно
отвечает ``sbx.demo_no_record``: записей для этих команд нет. Модели и разбор
берутся из общих ``models.py`` и ``parsers.py``.

Проверка имени повторяет правила CLI (FR-SBX-02): 2-63 символа, ASCII-буквы,
цифры, дефисы и точки; каждая часть между точками начинается и кончается
буквой или цифрой; ``default`` и имена устройств Windows зарезервированы.
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from functools import lru_cache
from typing import TYPE_CHECKING, Any, Literal, Protocol, cast

from pydantic import JsonValue

from sbx_studio.platform.processes import TIMEOUT_FAST_S, TIMEOUT_NORMAL_S, OutputCallback
from sbx_studio.sbx.commands._results import ensure_ok, stderr_only
from sbx_studio.sbx.commands.build import CREATE_TIMEOUT_S, TemplatePullPolicy
from sbx_studio.sbx.models import PortMapping, SandboxInfo
from sbx_studio.sbx.parsers import SbxError, parse_ports

if TYPE_CHECKING:
    import threading

    from sbx_studio.platform.processes import (
        CommandScope,
        ProcessHandle,
        ProcessResult,
        ProcessRunner,
    )

#: Минимально и максимально допустимая длина имени песочницы.
SANDBOX_NAME_MIN = 2
SANDBOX_NAME_MAX = 63

_ASCII_NAME_RE = re.compile(r"^[A-Za-z0-9.-]+$")
_ASCII_ALNUM = frozenset("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")

#: Имена устройств Windows, зарезервированные CLI (и с суффиксом после точки).
_WINDOWS_DEVICE_NAMES = frozenset(
    {"con", "prn", "aux", "nul"}
    | {f"com{index}" for index in range(1, 10)}
    | {f"lpt{index}" for index in range(1, 10)}
)

#: Каталог системного хранилища доверия песочницы и его бандл (FR-CRT-06).
CA_CERTIFICATES_DIR = "/usr/local/share/ca-certificates"
CA_BUNDLE_PATH = "/etc/ssl/certs/ca-certificates.crt"
#: Временный файл проверки доверия; перезаписывается при следующей проверке.
VERIFY_CERT_PATH = "/tmp/sbx-studio-verify.pem"
#: Префикс и расширение файлов, которые ставит приложение (отличают ручные).
CERT_FILE_PREFIX = "sbx-studio-"
CERT_FILE_SUFFIX = ".crt"
#: Конфигурация агента OpenCode внутри песочницы (тот же путь, что в рендере).
AGENT_CONFIG_PATH = "/home/agent/.config/opencode/opencode.json"
#: Шаблон процесса сервера агента для pkill (скобки не совпадают с самой командой).
AGENT_SERVER_PATTERN = "[o]pencode serve"
#: Таймаут команд проверки TLS в песочнице (curl --max-time 15, node 15 с).
TLS_PROBE_TIMEOUT_S = 25.0


@dataclass(frozen=True, slots=True)
class SandboxCommandResult:
    """Исход команды в песочнице: код, stdout и stderr без разбора ошибки вызова."""

    exit_code: int | None
    stdout: str
    stderr: str


def certificate_file_name(name: str) -> str:
    """Имя файла ручного сертификата в песочнице: ``sbx-studio-<имя>.crt``."""
    return f"{CERT_FILE_PREFIX}{name}{CERT_FILE_SUFFIX}"


def certificate_store_link(file_name: str) -> str:
    """Ссылка на файл центра в хранилище доверия: ``update-ca-certificates`` даёт ``<имя>.pem``."""
    return f"/etc/ssl/certs/{file_name.removesuffix(CERT_FILE_SUFFIX)}.pem"


def sandbox_name_problem(name: str) -> str | None:
    """Проверка имени песочницы по правилам ``sbx``; ``None`` — имя допустимо.

    Коды причины: ``length`` (длина вне 2-63), ``characters`` (запрещённые
    символы), ``part`` (часть между точками начинается или кончается не буквой
    и не цифрой), ``reserved`` (``default`` или имя устройства Windows).
    """
    if not SANDBOX_NAME_MIN <= len(name) <= SANDBOX_NAME_MAX:
        return "length"
    if _ASCII_NAME_RE.fullmatch(name) is None:
        return "characters"
    parts = name.split(".")
    for part in parts:
        if not part or part[0] not in _ASCII_ALNUM or part[-1] not in _ASCII_ALNUM:
            return "part"
    lowered = name.lower()
    if lowered == "default":
        return "reserved"
    # Имя устройства Windows зарезервировано и с расширением после точки.
    if parts[0].lower() in _WINDOWS_DEVICE_NAMES:
        return "reserved"
    return None


# --- сборка аргументов (общая для клиента и подделки) -----------------------


def create_sandbox_args(
    name: str,
    *,
    template: str | None = None,
    template_pull: TemplatePullPolicy = "never",
    agent: str = "shell",
    workspaces: Sequence[str] = (),
    env: Mapping[str, str] | None = None,
    cpus: int | None = None,
    memory: str | None = None,
    publish: Sequence[str] = (),
    skills: Literal["off", "readonly", "readwrite"] | None = None,
) -> list[str]:
    """Аргументы ``sbx create``: флаги в фиксированном порядке, затем агент и папки."""
    args = ["create", "--name", name]
    if template is not None:
        args += ["--template", template, "--pull", template_pull]
    if env:
        for key in sorted(env):
            args += ["-e", f"{key}={env[key]}"]
    if cpus is not None:
        args += ["--cpus", str(cpus)]
    if memory is not None:
        args += ["-m", memory]
    for spec in publish:
        args += ["-p", spec]
    if skills is not None:
        args += ["--skills", skills]
    args.append(agent)
    args.extend(workspaces)
    return args


def split_workspace_spec(spec: str) -> tuple[str, str | None, bool]:
    """Спецификация папки ``sbx create``: ``хост[:путь-внутри[:ro]]``.

    Возвращает путь на хосте, путь внутри песочницы (``None`` — по умолчанию) и
    признак «только чтение». Разделитель — двоеточие, за которым идёт ``/``;
    двоеточие буквы диска Windows (``C:/…``) разделителем не считается. Суффикс
    ``:ro`` без пути внутри тоже означает «только чтение».
    """
    host = spec.strip()
    target: str | None = None
    read_only = False
    for index in range(2, len(host) - 1):
        if host[index] == ":" and host[index + 1] == "/":
            host, target = host[:index], host[index + 1 :]
            break
    if target is not None and target.endswith(":ro"):
        target, read_only = target[:-3], True
    elif target is None and host.endswith(":ro") and len(host) > 3:
        host, read_only = host[:-3], True
    return host, target, read_only


def start_sandbox_args(name: str) -> list[str]:
    """Запуск остановленной песочницы без интерактивного сеанса."""
    return ["run", "--name", name, "--detach"]


def sandbox_env_args(name: str) -> list[str]:
    """Фактические переменные песочницы: ``sbx exec ИМЯ -- printenv``."""
    return ["exec", name, "--", "printenv"]


def parse_env_lines(text: str) -> list[tuple[str, str]]:
    """Разбор вывода ``printenv``: строки NAME=VALUE, значение может содержать ``=``."""
    entries: list[tuple[str, str]] = []
    for raw in text.splitlines():
        line = raw.rstrip("\r")
        if not line:
            continue
        name, separator, value = line.partition("=")
        if not separator or not name:
            continue
        entries.append((name, value))
    return entries


def publish_port_args(name: str, spec: str) -> list[str]:
    return ["port", "publish", name, spec, "--json"]


def unpublish_port_args(name: str, spec: str) -> list[str]:
    return ["port", "unpublish", name, spec, "--json"]


#: Команда-читатель пароля: `opencode service set` принимает значение только
#: аргументом, поэтому значение подаётся стандартным вводом (F-01, проба 16.12.2026).
AGENT_PASSWORD_READER = 'IFS= read -r SBX_PW; opencode service set password "$SBX_PW"; unset SBX_PW'
#: Путь связи рабочей папки внутри песочницы.
WORKSPACE_LINK_TARGET = "/home/agent/ws"


def wake_agent_args(sandbox: str) -> list[str]:
    """Первый вызов оболочки входа: хук образа поднимает сервер агента."""
    return ["exec", sandbox, "--", "bash", "-lc", "true"]


def set_agent_password_args(sandbox: str) -> list[str]:
    """Аргументы задания пароля сервера: значения в аргументах нет (только stdin)."""
    return ["exec", sandbox, "--", "env", "-u", "BASH_ENV", "bash", "-c", AGENT_PASSWORD_READER]


def set_agent_server_port_args(sandbox: str, port: int) -> list[str]:
    """Аргументы порта сервера агента (задаётся до первого запуска сервера)."""
    command = f"opencode service set port {int(port)}"
    return ["exec", sandbox, "--", "env", "-u", "BASH_ENV", "bash", "-c", command]


def agent_server_port_args(sandbox: str) -> list[str]:
    """Аргументы чтения порта сервера агента (без оболочки - хук не запускается)."""
    return ["exec", sandbox, "--", "opencode", "service", "get", "port"]


def link_workspace_args(sandbox: str, target: str) -> list[str]:
    """Связь `/home/agent/ws` с папкой внутри песочницы (без оболочки)."""
    args = ["exec", sandbox, "--", "ln", "-sfn"]
    if target.startswith("-"):
        args.append("--")
    args += [target, WORKSPACE_LINK_TARGET]
    return args


def parse_port_mappings(payload: Any, *, raw: str = "") -> list[PortMapping]:
    """Разбор ответа ``port publish/unpublish`` — та же форма, что у ``port ls``."""
    return parse_ports(payload, raw=raw)


# --- конфигурация и сервер агента OpenCode (без оболочки) -------------------


def write_agent_config_args(sandbox: str) -> list[str]:
    """Запись конфигурации агента от пользователя: ``exec -- tee путь`` (stdin)."""
    return ["exec", sandbox, "--", "tee", AGENT_CONFIG_PATH]


def remove_agent_config_args(sandbox: str) -> list[str]:
    """Удаление конфигурации агента от пользователя без оболочки."""
    return ["exec", sandbox, "--", "rm", "-f", AGENT_CONFIG_PATH]


def read_agent_config_args(sandbox: str) -> list[str]:
    """Чтение конфигурации агента от пользователя без оболочки."""
    return ["exec", sandbox, "--", "cat", AGENT_CONFIG_PATH]


def stop_agent_server_args(sandbox: str) -> list[str]:
    """Остановка сервера агента завершением его процесса от пользователя."""
    return ["exec", sandbox, "--", "pkill", "-u", "agent", "-f", AGENT_SERVER_PATTERN]


def agent_models_args(sandbox: str) -> list[str]:
    """Список моделей агента по текущей конфигурации песочницы."""
    return ["exec", sandbox, "--", "opencode", "models"]


def printenv_var_args(sandbox: str, env: str) -> list[str]:
    """Наличие одной переменной в песочнице: ``exec ИМЯ -- printenv ИМЯ``."""
    return ["exec", sandbox, "--", "printenv", env]


def list_dir_args(sandbox: str, path: str) -> list[str]:
    """Содержимое папки в песочнице: ``find -H`` с одной строкой на запись; первая — сам путь."""
    return [
        "exec",
        sandbox,
        "--",
        "find",
        "-H",
        path,
        "-maxdepth",
        "1",
        "-printf",
        "%y\t%s\t%T@\t%l\t%f\n",
    ]


def agent_log_tail_args(sandbox: str, path: str, limit: int) -> list[str]:
    """Хвост файла в песочнице: ``tail -n ПРЕДЕЛ ПУТЬ``."""
    return ["exec", sandbox, "--", "tail", "-n", str(limit), path]


# --- сертификаты песочницы (команды от root без оболочки, файл — stdin) -----


def install_certificate_file_args(sandbox: str, file_name: str) -> list[str]:
    """Запись файла центра в хранилище песочницы: ``sbx exec -u root -- tee …``."""
    return [
        "exec",
        "-u",
        "root",
        sandbox,
        "--",
        "tee",
        f"{CA_CERTIFICATES_DIR}/{file_name}",
    ]


def update_ca_certificates_args(sandbox: str) -> list[str]:
    """Пересборка хранилища доверия после установки или удаления центра."""
    return ["exec", "-u", "root", sandbox, "--", "update-ca-certificates"]


def remove_certificate_file_args(sandbox: str, file_name: str) -> list[str]:
    """Удаление файла центра из хранилища песочницы."""
    return [
        "exec",
        "-u",
        "root",
        sandbox,
        "--",
        "rm",
        "-f",
        f"{CA_CERTIFICATES_DIR}/{file_name}",
    ]


def list_certificate_files_args(sandbox: str) -> list[str]:
    """Список файлов хранилища песочницы; команда от пользователя, не root."""
    return ["exec", sandbox, "--", "ls", CA_CERTIFICATES_DIR]


def certificate_in_store_args(sandbox: str, file_name: str) -> list[str]:
    """Проверка ссылки хранилища доверия; команда от пользователя, без оболочки."""
    return ["exec", sandbox, "--", "test", "-e", certificate_store_link(file_name)]


def write_verify_certificate_args(sandbox: str) -> list[str]:
    """Запись проверяемого сертификата во временный файл от пользователя."""
    return ["exec", sandbox, "--", "tee", VERIFY_CERT_PATH]


def verify_certificate_args(sandbox: str) -> list[str]:
    """Проверка доверия сертификату по системному бандлу песочницы."""
    return [
        "exec",
        sandbox,
        "--",
        "openssl",
        "verify",
        "-CAfile",
        CA_BUNDLE_PATH,
        VERIFY_CERT_PATH,
    ]


# --- разовая переменная для одной команды и проверка ключа (T-3.8.8, T-3.8.1/6) ---


def sandbox_exec_env_args(
    sandbox: str, env: Mapping[str, str], command: Sequence[str]
) -> list[str]:
    """Разовые переменные одной команды (FR-ENV-06): ``exec ИМЯ -- env K=V … команда``.

    Префикс ``env`` действует только на эту команду: переменные не сохраняются
    в песочнице и в следующих вызовах ``exec`` не видны. Значения — не секреты
    (адрес проверки, схема заголовка, имя переменной ключа); флаги у ``exec``
    собираются до имени песочницы (камень 5).
    """
    args = ["exec", sandbox, "--", "env"]
    args += [f"{key}={env[key]}" for key in sorted(env)]
    args.extend(command)
    return args


#: Коды выхода сценария проверки: нет переменной ключа в песочнице, нет curl.
PROBE_EXIT_NO_ENV = 3
PROBE_EXIT_NO_CURL = 4

#: Имена разовых переменных команды проверки (значения — не секреты).
PROBE_URL_VAR = "SBX_STUDIO_URL"
PROBE_HEADER_VAR = "SBX_STUDIO_HEADER"
PROBE_ENV_VAR = "SBX_STUDIO_ENV"


@dataclass(frozen=True, slots=True)
class SandboxProbeResult:
    """Исход запроса с ключом из песочницы: код выхода, HTTP-статус и тело.

    ``http_code`` — число из последней строки стандартного вывода (``000`` при
    сетевом сбое curl превращается в ``0``); ``body`` — вывод без последней
    строки при ``with_body=True``. Коды выхода 3 и 4 — запрос не выполнялся.
    """

    exit_code: int | None
    http_code: int | None
    body: str | None


def key_probe_script(*, header: str | None, env: str | None, with_body: bool) -> str:
    """Сценарий ``sh -c`` запроса с ключом внутри песочницы (FR-SEC-05, FR-PRV-03).

    Значение ключа в аргументах процесса нет: внутри песочницы его подставляет
    сам ``sh`` из окружения (``$(printenv …)``). Код 4 — в песочнице нет curl,
    код 3 — переменная ключа не попала в песочницу (она создана до записи
    ключа). При ``with_body=True`` тело идёт на стандартный вывод, последняя
    строка — статус.
    """
    lines = ["command -v curl >/dev/null 2>&1 || exit 4"]
    if env:
        lines.append(f'[ -n "$(printenv "${PROBE_ENV_VAR}")" ] || exit 3')
    if with_body:
        curl = 'curl -sS -w "\\n%{http_code}" --max-time 15'
    else:
        curl = 'curl -sS -o /dev/null -w "%{http_code}" --max-time 15'
    if header and env:
        curl += f' -H "${PROBE_HEADER_VAR} $(printenv "${PROBE_ENV_VAR}")"'
    curl += f' "${PROBE_URL_VAR}"'
    lines.append(curl)
    return "; ".join(lines)


def key_probe_args(
    sandbox: str,
    *,
    url: str,
    header: str | None,
    env: str | None,
    with_body: bool,
) -> list[str]:
    """Аргументы ``sbx exec`` проверки ключа: разовые переменные и сценарий."""
    one_off = {PROBE_URL_VAR: url}
    if header:
        one_off[PROBE_HEADER_VAR] = header
    if env:
        one_off[PROBE_ENV_VAR] = env
    script = key_probe_script(header=header, env=env, with_body=with_body)
    return sandbox_exec_env_args(sandbox, one_off, ["sh", "-c", script])


def parse_key_probe(result: SandboxCommandResult, *, with_body: bool) -> SandboxProbeResult:
    """Разбор вывода команды проверки: последняя строка вывода — HTTP-статус."""
    if result.exit_code in (PROBE_EXIT_NO_ENV, PROBE_EXIT_NO_CURL):
        return SandboxProbeResult(exit_code=result.exit_code, http_code=None, body=None)
    lines = [line for line in result.stdout.splitlines() if line.strip()]
    http_code: int | None = None
    if lines:
        try:
            http_code = int(lines[-1].strip())
        except ValueError:
            http_code = None
    body = "\n".join(lines[:-1]) if with_body else None
    return SandboxProbeResult(exit_code=result.exit_code, http_code=http_code, body=body)


# --- проверка TLS провайдера из песочницы (T-2.7.18) ------------------------


def curl_tls_check_args(sandbox: str, url: str) -> list[str]:
    """Запрос из песочницы через прокси: HTTP-код или код ошибки curl."""
    return [
        "exec",
        sandbox,
        "--",
        "curl",
        "-sS",
        "-o",
        "/dev/null",
        "-w",
        "%{http_code}",
        "--max-time",
        "15",
        url,
    ]


def openssl_probe_args(
    sandbox: str, host: str, port: int, *, proxy: str | None = None
) -> list[str]:
    """Сертификат сервера через ``openssl s_client`` (напрямую или через прокси)."""
    args = [
        "exec",
        sandbox,
        "--",
        "openssl",
        "s_client",
        "-connect",
        f"{host}:{port}",
        "-servername",
        host,
    ]
    if proxy is not None:
        args += ["-proxy", proxy]
    return args


def node_tls_check_script(url: str) -> str:
    """Скрипт Node для ``-e``: один запрос ``fetch`` и одна строка результата.

    В аргументе — только двойные кавычки: в скрипте нет ни одной одинарной.
    """
    target = json.dumps(url)
    return (
        f"fetch({target}, {{ signal: AbortSignal.timeout(15000) }})"
        '.then(function(r) { console.log("HTTP " + r.status); })'
        ".catch(function(e) { var c = e && e.cause && e.cause.code ? e.cause.code : "
        '(e && e.code ? e.code : (e && e.name ? e.name : "UNKNOWN")); '
        "var m = e && e.message ? e.message : String(e); "
        'console.log("ERR " + c + " " + String(m).split("\\n").join(" ")); });'
    )


def node_tls_check_args(sandbox: str, url: str) -> list[str]:
    """Запрос из песочницы стеком Node (тот же ``fetch``, что у агента)."""
    return ["exec", sandbox, "--", "node", "-e", node_tls_check_script(url)]


@lru_cache(maxsize=1)
def _fake_openssl_output() -> str:
    """Тестовый PEM для подделки ``openssl s_client`` (только открытая часть)."""
    from datetime import UTC, datetime, timedelta

    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import NameOID

    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "sbx-studio test server")])
    moment = datetime.now(UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(moment - timedelta(days=1))
        .not_valid_after(moment + timedelta(days=365))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .sign(key, hashes.SHA256())
    )
    pem = certificate.public_bytes(serialization.Encoding.PEM).decode("ascii")
    return f"CONNECTED(00000003)\nverify return code: 0 (ok)\n{pem}\n"


# --- общий протокол и примеси ------------------------------------------------


class SandboxesApi(Protocol):
    """Команды песочниц: их реализуют ``SbxClient`` и ``FakeSbx``."""

    def create_sandbox(
        self,
        name: str,
        *,
        template: str | None,
        template_pull: TemplatePullPolicy = "never",
        agent: str = "shell",
        workspaces: Sequence[str] = (),
        env: Mapping[str, str] | None = None,
        cpus: int | None = None,
        memory: str | None = None,
        publish: Sequence[str] = (),
        skills: Literal["off", "readonly", "readwrite"] | None = None,
        on_output: OutputCallback | None = None,
    ) -> SandboxInfo: ...

    def start_sandbox(self, name: str, *, on_output: OutputCallback | None = None) -> None: ...

    def publish_port(
        self, name: str, spec: str, *, on_output: OutputCallback | None = None
    ) -> list[PortMapping]: ...

    def unpublish_port(
        self, name: str, spec: str, *, on_output: OutputCallback | None = None
    ) -> list[PortMapping]: ...

    def wake_agent(self, sandbox: str, *, on_output: OutputCallback | None = None) -> None: ...

    def set_agent_password(
        self, sandbox: str, value: str, *, on_output: OutputCallback | None = None
    ) -> None: ...

    def set_agent_server_port(
        self, sandbox: str, port: int, *, on_output: OutputCallback | None = None
    ) -> None: ...

    def agent_server_port(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> str: ...

    def link_workspace(
        self, sandbox: str, target: str, *, on_output: OutputCallback | None = None
    ) -> None: ...

    def install_certificate_file(
        self,
        sandbox: str,
        file_name: str,
        pem: bytes,
        *,
        on_output: OutputCallback | None = None,
    ) -> None: ...

    def update_ca_certificates(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> None: ...

    def remove_certificate_file(
        self,
        sandbox: str,
        file_name: str,
        *,
        on_output: OutputCallback | None = None,
    ) -> None: ...

    def list_certificate_files(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> list[str]: ...

    def verify_certificate(
        self, sandbox: str, cert_pem: bytes, *, on_output: OutputCallback | None = None
    ) -> str: ...

    def certificate_in_store(
        self, sandbox: str, file_name: str, *, on_output: OutputCallback | None = None
    ) -> bool: ...

    def sandbox_curl(
        self, sandbox: str, url: str, *, on_output: OutputCallback | None = None
    ) -> SandboxCommandResult: ...

    def sandbox_key_probe(
        self,
        sandbox: str,
        *,
        url: str,
        header: str | None,
        env: str | None,
        with_body: bool,
        on_output: OutputCallback | None = None,
    ) -> SandboxProbeResult: ...

    def sandbox_openssl(
        self,
        sandbox: str,
        host: str,
        port: int,
        *,
        proxy: str | None = None,
        on_output: OutputCallback | None = None,
    ) -> SandboxCommandResult: ...

    def sandbox_node(
        self, sandbox: str, url: str, *, on_output: OutputCallback | None = None
    ) -> SandboxCommandResult: ...

    def sandbox_env_value(
        self, sandbox: str, env: str, *, on_output: OutputCallback | None = None
    ) -> str | None: ...

    def write_agent_config(
        self, sandbox: str, content: bytes, *, on_output: OutputCallback | None = None
    ) -> None: ...
    def remove_agent_config(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> None: ...
    def read_agent_config(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> str | None: ...
    def stop_agent_server(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> None: ...
    def agent_models(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> list[str]: ...
    def sandbox_has_env(
        self, sandbox: str, env: str, *, on_output: OutputCallback | None = None
    ) -> bool: ...
    def sandbox_env(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> list[tuple[str, str]]: ...
    def list_dir(
        self, sandbox: str, path: str, *, on_output: OutputCallback | None = None
    ) -> SandboxCommandResult: ...
    def read_file_tail(
        self, sandbox: str, path: str, limit: int, *, on_output: OutputCallback | None = None
    ) -> SandboxCommandResult: ...


class SandboxesCommands:
    """Примесь настоящего клиента: команды песочниц на ``_run``/``_runner`` хоста."""

    if TYPE_CHECKING:
        # Атрибуты хоста (SbxClient): объявлены только для проверки типов.
        _executable: Sequence[str]

        _env_extra: dict[str, str] | None

        _active: dict[ProcessHandle, CommandScope | None]

        _runner: ProcessRunner

        _active_lock: threading.Lock

        def _run(
            self,
            args: Sequence[str],
            *,
            stdin: bytes | None = None,
            timeout: float | None = TIMEOUT_NORMAL_S,
            on_output: OutputCallback | None = None,
        ) -> ProcessResult: ...

        def inspect(self, name: str, *, on_output: OutputCallback | None = None) -> SandboxInfo: ...

        def _run_and_parse_json(
            self,
            args: Sequence[str],
            *,
            what: str,
            stdin: bytes | None = None,
            timeout: float | None = TIMEOUT_NORMAL_S,
            on_output: OutputCallback | None = None,
        ) -> Any: ...

    def create_sandbox(
        self,
        name: str,
        *,
        template: str | None,
        template_pull: TemplatePullPolicy = "never",
        agent: str = "shell",
        workspaces: Sequence[str] = (),
        env: Mapping[str, str] | None = None,
        cpus: int | None = None,
        memory: str | None = None,
        publish: Sequence[str] = (),
        skills: Literal["off", "readonly", "readwrite"] | None = None,
        on_output: OutputCallback | None = None,
    ) -> SandboxInfo:
        """Создаёт песочницу (таймаут ``CREATE_TIMEOUT_S``) и возвращает ``inspect``."""
        args = create_sandbox_args(
            name,
            template=template,
            template_pull=template_pull,
            agent=agent,
            workspaces=workspaces,
            env=env,
            cpus=cpus,
            memory=memory,
            publish=publish,
            skills=skills,
        )
        result = self._run(args, timeout=CREATE_TIMEOUT_S, on_output=on_output)
        ensure_ok(result, args, "create sandbox")
        return self.inspect(name)

    def start_sandbox(self, name: str, *, on_output: OutputCallback | None = None) -> None:
        args = start_sandbox_args(name)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "start sandbox")

    def publish_port(
        self, name: str, spec: str, *, on_output: OutputCallback | None = None
    ) -> list[PortMapping]:
        args = publish_port_args(name, spec)
        payload = self._run_and_parse_json(args, what="port publish", on_output=on_output)
        return parse_port_mappings(payload, raw="")

    def unpublish_port(
        self, name: str, spec: str, *, on_output: OutputCallback | None = None
    ) -> list[PortMapping]:
        args = unpublish_port_args(name, spec)
        payload = self._run_and_parse_json(args, what="port unpublish", on_output=on_output)
        return parse_port_mappings(payload, raw="")

    def wake_agent(self, sandbox: str, *, on_output: OutputCallback | None = None) -> None:
        args = wake_agent_args(sandbox)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "wake agent")

    def set_agent_password(
        self, sandbox: str, value: str, *, on_output: OutputCallback | None = None
    ) -> None:
        args = set_agent_password_args(sandbox)
        # Значение пароля идёт только стандартным вводом (NFR-SEC-07).
        result = self._run(
            args,
            stdin=(value + "\n").encode("utf-8"),
            timeout=TIMEOUT_NORMAL_S,
            on_output=on_output,
        )
        ensure_ok(result, args, "set agent password")

    def set_agent_server_port(
        self, sandbox: str, port: int, *, on_output: OutputCallback | None = None
    ) -> None:
        args = set_agent_server_port_args(sandbox, port)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "set agent server port")

    def agent_server_port(self, sandbox: str, *, on_output: OutputCallback | None = None) -> str:
        """Порт сервера агента из конфигурации службы (вывод команды)."""
        args = agent_server_port_args(sandbox)
        result = self._run(args, timeout=TIMEOUT_FAST_S, on_output=on_output)
        ensure_ok(result, args, "read agent server port")
        return result.stdout.strip()

    def link_workspace(
        self, sandbox: str, target: str, *, on_output: OutputCallback | None = None
    ) -> None:
        args = link_workspace_args(sandbox, target)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "link workspace")

    def install_certificate_file(
        self,
        sandbox: str,
        file_name: str,
        pem: bytes,
        *,
        on_output: OutputCallback | None = None,
    ) -> None:
        """Кладёт файл центра от root без оболочки; содержимое — стандартным вводом."""
        args = install_certificate_file_args(sandbox, file_name)
        # tee повторяет PEM стандартного ввода - в журнал он не идёт
        result = self._run(
            args, stdin=pem, timeout=TIMEOUT_NORMAL_S, on_output=stderr_only(on_output)
        )
        ensure_ok(result, args, "install certificate")

    def update_ca_certificates(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> None:
        args = update_ca_certificates_args(sandbox)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "update CA certificates")

    def remove_certificate_file(
        self,
        sandbox: str,
        file_name: str,
        *,
        on_output: OutputCallback | None = None,
    ) -> None:
        args = remove_certificate_file_args(sandbox, file_name)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "remove certificate")

    def list_certificate_files(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> list[str]:
        args = list_certificate_files_args(sandbox)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "list certificate files")
        return [line.strip() for line in result.stdout.splitlines() if line.strip()]

    def verify_certificate(
        self, sandbox: str, cert_pem: bytes, *, on_output: OutputCallback | None = None
    ) -> str:
        """Проверяет доверие ``openssl verify``; текст ответа возвращается как есть."""
        write_args = write_verify_certificate_args(sandbox)
        written = self._run(
            write_args, stdin=cert_pem, timeout=TIMEOUT_NORMAL_S, on_output=on_output
        )
        ensure_ok(written, write_args, "write certificate for verification")
        args = verify_certificate_args(sandbox)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        if result.cancelled:
            raise SbxError(
                "sbx.cancelled", {"args": list(args)}, "verify certificate: command was cancelled"
            )
        if result.timed_out:
            raise SbxError("sbx.timeout", {"args": list(args)}, "verify certificate: timed out")
        parts = (result.stdout.strip(), result.stderr.strip())
        return "\n".join(part for part in parts if part)

    def certificate_in_store(
        self, sandbox: str, file_name: str, *, on_output: OutputCallback | None = None
    ) -> bool:
        """Есть ли ссылка на файл центра в хранилище доверия; код 1 - ссылки нет."""
        args = certificate_in_store_args(sandbox, file_name)
        result = self._run(args, timeout=TIMEOUT_FAST_S, on_output=on_output)
        if result.exit_code == 1:
            return False
        ensure_ok(result, args, "check certificate in store")
        return True

    def _run_probe(
        self, args: Sequence[str], *, on_output: OutputCallback | None = None
    ) -> SandboxCommandResult:
        """Команда проверки TLS: ненулевой код — результат, отмена и таймаут — ошибка."""
        result = self._run(args, timeout=TLS_PROBE_TIMEOUT_S, on_output=stderr_only(on_output))
        if result.cancelled:
            raise SbxError(
                "sbx.cancelled", {"args": list(args)}, "tls probe: command was cancelled"
            )
        if result.timed_out:
            raise SbxError("sbx.timeout", {"args": list(args)}, "tls probe: command timed out")
        return SandboxCommandResult(
            exit_code=result.exit_code, stdout=result.stdout, stderr=result.stderr
        )

    def sandbox_curl(
        self, sandbox: str, url: str, *, on_output: OutputCallback | None = None
    ) -> SandboxCommandResult:
        args = curl_tls_check_args(sandbox, url)
        return self._run_probe(args, on_output=on_output)

    def sandbox_key_probe(
        self,
        sandbox: str,
        *,
        url: str,
        header: str | None,
        env: str | None,
        with_body: bool,
        on_output: OutputCallback | None = None,
    ) -> SandboxProbeResult:
        """Запрос с ключом из песочницы; ненулевой код разбирает служба.

        Значение ключа в аргументах процесса нет: разовые переменные несут
        только адрес, схему заголовка и имя переменной (FR-ENV-06), само
        значение подставляет внутри песочницы ``sh`` из её окружения.
        """
        args = key_probe_args(sandbox, url=url, header=header, env=env, with_body=with_body)
        result = self._run_probe(args, on_output=on_output)
        return parse_key_probe(result, with_body=with_body)

    def sandbox_openssl(
        self,
        sandbox: str,
        host: str,
        port: int,
        *,
        proxy: str | None = None,
        on_output: OutputCallback | None = None,
    ) -> SandboxCommandResult:
        args = openssl_probe_args(sandbox, host, port, proxy=proxy)
        return self._run_probe(args, on_output=on_output)

    def sandbox_node(
        self, sandbox: str, url: str, *, on_output: OutputCallback | None = None
    ) -> SandboxCommandResult:
        args = node_tls_check_args(sandbox, url)
        return self._run_probe(args, on_output=on_output)

    def sandbox_env_value(
        self, sandbox: str, env: str, *, on_output: OutputCallback | None = None
    ) -> str | None:
        """Значение переменной песочницы; переменной нет — ``None``.

        Вывод в журнал и ошибку не пишется: значение переменной не наружу.
        """
        args = printenv_var_args(sandbox, env)
        result = self._run(args, timeout=TIMEOUT_FAST_S, on_output=stderr_only(on_output))
        if result.cancelled or result.timed_out:
            raise SbxError(
                "sbx.cancelled" if result.cancelled else "sbx.timeout",
                {"args": cast(JsonValue, list(args))},
                "read sandbox variable: command did not finish",
            )
        if result.exit_code == 0:
            return result.stdout.strip()
        if result.exit_code == 1:
            return None
        raise SbxError(
            "sbx.command_failed",
            {"args": cast(JsonValue, list(args)), "exitCode": result.exit_code},
            f"read sandbox variable: sbx exited with code {result.exit_code}",
            exit_code=result.exit_code,
        )

    def write_agent_config(
        self,
        sandbox: str,
        content: bytes,
        *,
        on_output: OutputCallback | None = None,
    ) -> None:
        """Пишет конфигурацию агента от пользователя; содержимое - только stdin."""
        args = write_agent_config_args(sandbox)
        # tee повторяет содержимое стандартного ввода - в журнал оно не идёт
        result = self._run(
            args, stdin=content, timeout=TIMEOUT_NORMAL_S, on_output=stderr_only(on_output)
        )
        ensure_ok(result, args, "write agent config")

    def remove_agent_config(self, sandbox: str, *, on_output: OutputCallback | None = None) -> None:
        args = remove_agent_config_args(sandbox)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "remove agent config")

    def read_agent_config(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> str | None:
        """Содержимое конфигурации агента; файла нет - ``None``."""
        args = read_agent_config_args(sandbox)
        result = self._run(args, timeout=TIMEOUT_FAST_S, on_output=stderr_only(on_output))
        if not result.cancelled and not result.timed_out and result.exit_code == 0:
            return result.stdout
        missing = "no such file" in (result.stderr + result.stdout).lower()
        if not result.cancelled and not result.timed_out and result.exit_code == 1 and missing:
            return None
        ensure_ok(result, args, "read agent config")
        return result.stdout

    def stop_agent_server(self, sandbox: str, *, on_output: OutputCallback | None = None) -> None:
        """Завершает процесс сервера агента; код 1 pkill (нет процесса) - не сбой."""
        args = stop_agent_server_args(sandbox)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        if not result.cancelled and not result.timed_out and result.exit_code == 1:
            return
        ensure_ok(result, args, "stop agent server")

    def agent_models(self, sandbox: str, *, on_output: OutputCallback | None = None) -> list[str]:
        """Строки ``<провайдер>/<модель>`` по текущей конфигурации песочницы."""
        args = agent_models_args(sandbox)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=stderr_only(on_output))
        ensure_ok(result, args, "list agent models")
        return [line.strip() for line in result.stdout.splitlines() if line.strip()]

    def sandbox_has_env(
        self, sandbox: str, env: str, *, on_output: OutputCallback | None = None
    ) -> bool:
        """Есть ли переменная в окружении песочницы; значение не читается наружу."""
        args = printenv_var_args(sandbox, env)
        # Значение переменной (заглушка ключа) в журнал операции не пишется
        result = self._run(args, timeout=TIMEOUT_FAST_S, on_output=stderr_only(on_output))
        if result.cancelled or result.timed_out:
            raise SbxError(
                "sbx.cancelled" if result.cancelled else "sbx.timeout",
                {"args": cast(JsonValue, list(args))},
                "check sandbox environment: command did not finish",
            )
        if result.exit_code == 0:
            return True
        if result.exit_code == 1:
            return False
        raise SbxError(
            "sbx.command_failed",
            {"args": cast(JsonValue, list(args)), "exitCode": result.exit_code},
            f"check sandbox environment: sbx exited with code {result.exit_code}",
            exit_code=result.exit_code,
        )

    def sandbox_env(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> list[tuple[str, str]]:
        """Читает фактические переменные песочницы; вывод в ошибку не попадает."""
        args = sandbox_env_args(sandbox)
        result = self._run(args, timeout=TIMEOUT_FAST_S, on_output=on_output)
        try:
            ensure_ok(result, args, "read sandbox environment")
        except SbxError as error:
            # Вывод printenv может содержать значения переменных: в тело ошибки
            # (параметры и карточку) его не переносим (NFR-SEC-07); причина и
            # действие из справочника остаются.
            sanitized = SbxError(
                error.body.code,
                dict(error.body.params),
                error.body.technical,
                exit_code=error.exit_code,
            )
            sanitized.body = error.body.model_copy(update={"output": ""})
            raise sanitized from error
        return parse_env_lines(result.stdout)

    def _run_unparsed(
        self, args: Sequence[str], what: str, on_output: OutputCallback | None
    ) -> SandboxCommandResult:
        """Команда, чей ненулевой код разбирает служба; отмена и таймаут — ошибка."""
        result = self._run(args, timeout=TIMEOUT_FAST_S, on_output=stderr_only(on_output))
        if result.cancelled or result.timed_out:
            raise SbxError(
                "sbx.cancelled" if result.cancelled else "sbx.timeout",
                {"args": cast(JsonValue, list(args))},
                f"{what}: command did not finish",
            )
        return SandboxCommandResult(
            exit_code=result.exit_code, stdout=result.stdout, stderr=result.stderr
        )

    def list_dir(
        self, sandbox: str, path: str, *, on_output: OutputCallback | None = None
    ) -> SandboxCommandResult:
        """Вывод ``find`` без разбора: ненулевой код — результат для службы."""
        args = list_dir_args(sandbox, path)
        return self._run_unparsed(args, "list sandbox directory", on_output)

    def read_file_tail(
        self, sandbox: str, path: str, limit: int, *, on_output: OutputCallback | None = None
    ) -> SandboxCommandResult:
        """Хвост файла без разбора: ненулевой код — результат для службы."""
        args = agent_log_tail_args(sandbox, path, limit)
        return self._run_unparsed(args, "read agent log", on_output)


#: Встроенное дерево демо для ``list_dir``: пути, которых нет, — «не найдено».
_DEMO_DIRS: dict[str, str] = {
    "/": (
        "d\t4096\t1797477065.0000000000\t\t\n"
        "d\t4096\t1797477065.0000000000\t\thome\n"
        "d\t4096\t1797477065.0000000000\t\tusr\n"
    ),
    "/home/agent": (
        "d\t4096\t1797477065.0000000000\t\t\n"
        "d\t4096\t1797477065.0000000000\t\t.local\n"
        "d\t4096\t1797477065.0000000000\t\tworkspace\n"
        "f\t1150\t1797477065.0000000000\t\tAGENTS.md\n"
        "l\t13\t1797477066.0000000000\t/etc/hostname\tссылка\n"
        "f\t42\t1797477070.0000000000\t\tплан работы.txt\n"
    ),
    "/home/agent/workspace": (
        "d\t4096\t1797477065.0000000000\t\t\n"
        "d\t4096\t1797477065.0000000000\t\tsrc\n"
        "f\t512\t1797477068.0000000000\t\tREADME.md\n"
        "f\t64\t1797477069.0000000000\t\tзаметка.txt\n"
    ),
    # Путь — файл: первая строка с типом ``f`` (служба ответит ``not_dir``).
    "/home/agent/AGENTS.md": "f\t1150\t1797477065.0000000000\t\tAGENTS.md\n",
}
#: Журнал агента в демо (тот же путь, что ``AGENT_LOG_PATH`` в ``sandboxes.files``).
_DEMO_AGENT_LOG_PATH = "/home/agent/.local/share/opencode/log/opencode.log"
_DEMO_LOG_LINES = (
    "2026-12-17 10:12:01 INFO service listening on http://0.0.0.0:4096",
    "2026-12-17 10:12:02 INFO session created id=ses_demo",
    "2026-12-17 10:12:03 INFO agent started model=corp/model-1",
)


class SandboxesFake:
    """Примесь подделки: записей для меняющих команд песочниц нет."""

    def create_sandbox(
        self,
        name: str,
        *,
        template: str | None,
        template_pull: TemplatePullPolicy = "never",
        agent: str = "shell",
        workspaces: Sequence[str] = (),
        env: Mapping[str, str] | None = None,
        cpus: int | None = None,
        memory: str | None = None,
        publish: Sequence[str] = (),
        skills: Literal["off", "readonly", "readwrite"] | None = None,
        on_output: OutputCallback | None = None,
    ) -> SandboxInfo:
        del on_output
        raise self._sandbox_no_record(
            create_sandbox_args(
                name,
                template=template,
                template_pull=template_pull,
                agent=agent,
                workspaces=workspaces,
                env=env,
                cpus=cpus,
                memory=memory,
                publish=publish,
                skills=skills,
            ),
            "creating sandbox",
        )

    def start_sandbox(self, name: str, *, on_output: OutputCallback | None = None) -> None:
        del on_output
        raise self._sandbox_no_record(start_sandbox_args(name), "starting sandbox")

    def publish_port(
        self, name: str, spec: str, *, on_output: OutputCallback | None = None
    ) -> list[PortMapping]:
        del on_output
        raise self._sandbox_no_record(publish_port_args(name, spec), "publishing port")

    def unpublish_port(
        self, name: str, spec: str, *, on_output: OutputCallback | None = None
    ) -> list[PortMapping]:
        del on_output
        raise self._sandbox_no_record(unpublish_port_args(name, spec), "unpublishing port")

    def wake_agent(self, sandbox: str, *, on_output: OutputCallback | None = None) -> None:
        del on_output
        raise self._sandbox_no_record(wake_agent_args(sandbox), "waking agent")

    def set_agent_password(
        self, sandbox: str, value: str, *, on_output: OutputCallback | None = None
    ) -> None:
        del value, on_output
        raise self._sandbox_no_record(set_agent_password_args(sandbox), "setting agent password")

    def set_agent_server_port(
        self, sandbox: str, port: int, *, on_output: OutputCallback | None = None
    ) -> None:
        del on_output
        raise self._sandbox_no_record(
            set_agent_server_port_args(sandbox, port), "setting agent server port"
        )

    def agent_server_port(self, sandbox: str, *, on_output: OutputCallback | None = None) -> str:
        del on_output
        raise self._sandbox_no_record(agent_server_port_args(sandbox), "reading agent server port")

    def link_workspace(
        self, sandbox: str, target: str, *, on_output: OutputCallback | None = None
    ) -> None:
        del on_output
        raise self._sandbox_no_record(link_workspace_args(sandbox, target), "linking workspace")

    def install_certificate_file(
        self,
        sandbox: str,
        file_name: str,
        pem: bytes,
        *,
        on_output: OutputCallback | None = None,
    ) -> None:
        del pem, on_output
        raise self._sandbox_no_record(
            install_certificate_file_args(sandbox, file_name), "installing certificate"
        )

    def update_ca_certificates(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> None:
        del on_output
        raise self._sandbox_no_record(
            update_ca_certificates_args(sandbox), "updating CA certificates"
        )

    def remove_certificate_file(
        self,
        sandbox: str,
        file_name: str,
        *,
        on_output: OutputCallback | None = None,
    ) -> None:
        del on_output
        raise self._sandbox_no_record(
            remove_certificate_file_args(sandbox, file_name), "removing certificate"
        )

    def list_certificate_files(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> list[str]:
        del on_output
        raise self._sandbox_no_record(list_certificate_files_args(sandbox), "listing certificates")

    def verify_certificate(
        self, sandbox: str, cert_pem: bytes, *, on_output: OutputCallback | None = None
    ) -> str:
        del cert_pem, on_output
        raise self._sandbox_no_record(verify_certificate_args(sandbox), "verifying certificate")

    def certificate_in_store(
        self, sandbox: str, file_name: str, *, on_output: OutputCallback | None = None
    ) -> bool:
        del on_output
        raise self._sandbox_no_record(
            certificate_in_store_args(sandbox, file_name), "checking certificate in store"
        )

    def sandbox_curl(
        self, sandbox: str, url: str, *, on_output: OutputCallback | None = None
    ) -> SandboxCommandResult:
        del sandbox, url, on_output
        return SandboxCommandResult(exit_code=0, stdout="200", stderr="")

    def sandbox_key_probe(
        self,
        sandbox: str,
        *,
        url: str,
        header: str | None,
        env: str | None,
        with_body: bool,
        on_output: OutputCallback | None = None,
    ) -> SandboxProbeResult:
        """Демо: синтетический вердикт по имени песочницы, без CLI.

        ``badkey`` — ключ неверен (401), ``closednet`` — сеть закрыта (403),
        ``nodns`` — имя не разрешается (000), остальные — 200. Тело — короткий
        OpenAI-подобный перечень демо-моделей.
        """
        del url, header, env, on_output
        lowered = sandbox.lower()
        if "badkey" in lowered:
            code = 401
        elif "closednet" in lowered:
            code = 403
        elif "nodns" in lowered:
            code = 0
        else:
            code = 200
        if not with_body:
            return SandboxProbeResult(exit_code=0, http_code=code, body=None)
        body = json.dumps(
            {
                "data": [
                    {"id": "demo-model-a", "owned_by": "demo"},
                    {"id": "demo-model-b", "owned_by": "demo"},
                ]
            }
        )
        return SandboxProbeResult(exit_code=0, http_code=code, body=body)

    def sandbox_openssl(
        self,
        sandbox: str,
        host: str,
        port: int,
        *,
        proxy: str | None = None,
        on_output: OutputCallback | None = None,
    ) -> SandboxCommandResult:
        del sandbox, host, port, proxy, on_output
        return SandboxCommandResult(exit_code=0, stdout=_fake_openssl_output(), stderr="")

    def sandbox_node(
        self, sandbox: str, url: str, *, on_output: OutputCallback | None = None
    ) -> SandboxCommandResult:
        del sandbox, url, on_output
        return SandboxCommandResult(exit_code=0, stdout="HTTP 200\n", stderr="")

    def sandbox_env_value(
        self, sandbox: str, env: str, *, on_output: OutputCallback | None = None
    ) -> str | None:
        del sandbox, on_output
        if env == "HTTPS_PROXY":
            return "http://gateway.docker.internal:3128"
        return None

    def write_agent_config(
        self,
        sandbox: str,
        content: bytes,
        *,
        on_output: OutputCallback | None = None,
    ) -> None:
        del content, on_output
        raise self._sandbox_no_record(write_agent_config_args(sandbox), "writing agent config")

    def remove_agent_config(self, sandbox: str, *, on_output: OutputCallback | None = None) -> None:
        del on_output
        raise self._sandbox_no_record(remove_agent_config_args(sandbox), "removing agent config")

    def read_agent_config(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> str | None:
        del on_output
        raise self._sandbox_no_record(read_agent_config_args(sandbox), "reading agent config")

    def stop_agent_server(self, sandbox: str, *, on_output: OutputCallback | None = None) -> None:
        del on_output
        raise self._sandbox_no_record(stop_agent_server_args(sandbox), "stopping agent server")

    def agent_models(self, sandbox: str, *, on_output: OutputCallback | None = None) -> list[str]:
        del on_output
        raise self._sandbox_no_record(agent_models_args(sandbox), "listing agent models")

    def sandbox_has_env(
        self, sandbox: str, env: str, *, on_output: OutputCallback | None = None
    ) -> bool:
        del on_output
        raise self._sandbox_no_record(
            printenv_var_args(sandbox, env), "checking sandbox environment"
        )

    def sandbox_env(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> list[tuple[str, str]]:
        del on_output
        raise self._sandbox_no_record(sandbox_env_args(sandbox), "reading sandbox environment")

    def list_dir(
        self, sandbox: str, path: str, *, on_output: OutputCallback | None = None
    ) -> SandboxCommandResult:
        del sandbox, on_output
        output = _DEMO_DIRS.get(path)
        if output is not None:
            return SandboxCommandResult(exit_code=0, stdout=output, stderr="")
        return SandboxCommandResult(
            exit_code=1,
            stdout="",
            stderr=f"find: '{path}': No such file or directory\n",
        )

    def read_file_tail(
        self, sandbox: str, path: str, limit: int, *, on_output: OutputCallback | None = None
    ) -> SandboxCommandResult:
        del sandbox, on_output
        if path == _DEMO_AGENT_LOG_PATH:
            lines = _DEMO_LOG_LINES[: max(limit, 0)]
            stdout = "".join(f"{line}\n" for line in lines)
            return SandboxCommandResult(exit_code=0, stdout=stdout, stderr="")
        return SandboxCommandResult(
            exit_code=1,
            stdout="",
            stderr=f"tail: cannot open '{path}' for reading: No such file or directory\n",
        )

    def _sandbox_no_record(self, args: list[str], what: str) -> SbxError:
        return SbxError(
            "sbx.demo_no_record",
            {"args": cast(JsonValue, list(args))},
            f"fake sbx: {what} is unavailable in demo: {list(args)}",
        )


__all__ = [
    "AGENT_CONFIG_PATH",
    "AGENT_PASSWORD_READER",
    "AGENT_SERVER_PATTERN",
    "CA_BUNDLE_PATH",
    "CA_CERTIFICATES_DIR",
    "CERT_FILE_PREFIX",
    "CERT_FILE_SUFFIX",
    "CREATE_TIMEOUT_S",
    "PROBE_ENV_VAR",
    "PROBE_EXIT_NO_CURL",
    "PROBE_EXIT_NO_ENV",
    "PROBE_HEADER_VAR",
    "PROBE_URL_VAR",
    "SANDBOX_NAME_MAX",
    "SANDBOX_NAME_MIN",
    "TLS_PROBE_TIMEOUT_S",
    "VERIFY_CERT_PATH",
    "WORKSPACE_LINK_TARGET",
    "SandboxCommandResult",
    "SandboxProbeResult",
    "SandboxesApi",
    "SandboxesCommands",
    "SandboxesFake",
    "agent_log_tail_args",
    "agent_models_args",
    "agent_server_port_args",
    "certificate_file_name",
    "certificate_in_store_args",
    "certificate_store_link",
    "create_sandbox_args",
    "curl_tls_check_args",
    "install_certificate_file_args",
    "key_probe_args",
    "key_probe_script",
    "link_workspace_args",
    "list_certificate_files_args",
    "list_dir_args",
    "node_tls_check_args",
    "node_tls_check_script",
    "openssl_probe_args",
    "parse_env_lines",
    "parse_key_probe",
    "parse_port_mappings",
    "printenv_var_args",
    "publish_port_args",
    "read_agent_config_args",
    "remove_agent_config_args",
    "remove_certificate_file_args",
    "sandbox_env_args",
    "sandbox_exec_env_args",
    "sandbox_name_problem",
    "set_agent_password_args",
    "set_agent_server_port_args",
    "start_sandbox_args",
    "stop_agent_server_args",
    "unpublish_port_args",
    "update_ca_certificates_args",
    "verify_certificate_args",
    "wake_agent_args",
    "write_agent_config_args",
    "write_verify_certificate_args",
]
