"""Чистые разбор и вердикт проверки TLS провайдера (T-2.7.18, FR-CRT-08).

Модуль не обращается к сети и не запускает команд: адрес провайдера, вывод
``curl``, ``openssl`` и Node разбираются здесь, а вердикт и предложение
сертификата вычисляются по результатам шагов. Коды причин — английские
идентификаторы, тексты пользователю собирает интерфейс.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

from pydantic import JsonValue

from sbx_studio.certificates.parse import load_certificate_bytes
from sbx_studio.network.rules import granted_resources, sandbox_rule_records
from sbx_studio.sbx.models import PolicyRule, PolicyRules

#: Коды проверки OpenSSL (число в скобках в stderr) → причина отказа.
OPENSSL_VERIFY_REASONS: dict[int, str] = {
    10: "expired",
    18: "self_signed",
    19: "self_signed_chain",
    20: "issuer_untrusted",
    62: "hostname_mismatch",
}

#: Причины отказа из песочницы, относящиеся к проверке цепочки TLS.
TLS_FAILURE_REASONS: frozenset[str] = frozenset(
    {
        "issuer_untrusted",
        "self_signed",
        "self_signed_chain",
        "expired",
        "hostname_mismatch",
        "tls_error",
    }
)

#: Коды выхода curl, означающие сетевую ошибку (не TLS).
CURL_NETWORK_CODES: frozenset[int] = frozenset({6, 7, 28, 56})

#: Коды Node → причина отказа проверки TLS.
NODE_VERIFY_REASONS: dict[str, str] = {
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE": "issuer_untrusted",
    "UNABLE_TO_GET_ISSUER_CERT_LOCALLY": "issuer_untrusted",
    "UNABLE_TO_GET_ISSUER_CERT": "issuer_untrusted",
    "SELF_SIGNED_CERT_IN_CHAIN": "self_signed_chain",
    "DEPTH_ZERO_SELF_SIGNED_CERT": "self_signed",
    "SELF_SIGNED_CERT": "self_signed",
    "CERT_HAS_EXPIRED": "expired",
    "CERT_NOT_YET_VALID": "expired",
    "ERR_TLS_CERT_ALTNAME_INVALID": "hostname_mismatch",
}

#: Коды Node, означающие сетевую ошибку или обрыв.
NODE_NETWORK_CODES: frozenset[str] = frozenset(
    {
        "ENOTFOUND",
        "ECONNREFUSED",
        "ECONNRESET",
        "ETIMEDOUT",
        "EHOSTUNREACH",
        "ENETUNREACH",
        "ECONNABORTED",
        "EPIPE",
        "EAI_AGAIN",
        "ABORT_ERR",
        "TimeoutError",
        "UND_ERR_CONNECT_TIMEOUT",
        "UND_ERR_SOCKET",
        "UND_ERR_HEADERS_TIMEOUT",
        "UND_ERR_BODY_TIMEOUT",
    }
)

_VERIFY_CODE_RE = re.compile(r"\((\d{1,3})\)")
_PEM_CERT_RE = re.compile(r"-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----", re.DOTALL)
_HTTP_CODE_RE = re.compile(r"(?<!\d)(\d{3})(?!\d)")
_MAX_MESSAGE = 300


@dataclass(frozen=True, slots=True)
class Endpoint:
    """Разобранный адрес провайдера: схема, хост и порт."""

    scheme: str
    host: str
    port: int


@dataclass(frozen=True, slots=True)
class ProxyAddress:
    """Адрес HTTP-прокси из ``HTTPS_PROXY`` песочницы."""

    host: str
    port: int

    @property
    def address(self) -> str:
        """Адрес в виде ``host:port`` для ``openssl -proxy`` и подробности шага."""
        return f"{self.host}:{self.port}"


@dataclass(frozen=True, slots=True)
class CertificateSummary:
    """Данные сертификата из вывода ``openssl s_client``."""

    subject: str
    issuer: str
    fingerprint: str


def parse_endpoint(endpoint: str) -> Endpoint | None:
    """Разбирает ``endpoint`` провайдера: схему, хост и порт.

    Порт по умолчанию — 443 для ``https`` и 80 для ``http``. Пустой хост,
    схема без хоста, недопустимый порт или кавычки в имени — ``None``.
    """
    text = endpoint.strip()
    if not text:
        return None
    try:
        parts = urlsplit(text)
        port = parts.port
    except ValueError:
        return None
    scheme = parts.scheme.lower()
    host = parts.hostname
    if not scheme or not host:
        return None
    if any(char.isspace() or char in "'\"\\" for char in host):
        return None
    if port is None:
        port = 443 if scheme == "https" else 80
    if not 1 <= port <= 65535:
        return None
    return Endpoint(scheme=scheme, host=host, port=port)


def parse_proxy(value: str | None) -> ProxyAddress | None:
    """Разбирает ``HTTPS_PROXY``: принимается только ``http://<host>:<port>``."""
    if value is None:
        return None
    text = value.strip()
    if not text:
        return None
    try:
        parts = urlsplit(text)
        port = parts.port
    except ValueError:
        return None
    if parts.scheme.lower() != "http":
        return None
    if parts.username is not None or parts.password is not None:
        return None
    if parts.path not in ("", "/") or parts.query or parts.fragment:
        return None
    host = parts.hostname
    if not host or port is None or not 1 <= port <= 65535:
        return None
    return ProxyAddress(host=host, port=port)


def command_missing(exit_code: int | None, output: str, command: str) -> bool:
    """Признак отсутствия команды в образе песочницы по коду и тексту ошибки."""
    if exit_code in (0, None):
        return False
    lowered = output.lower()
    if "executable file not found" in lowered:
        return True
    if "command not found" in lowered:
        return True
    if f'exec: "{command.lower()}"' in lowered:
        return True
    return exit_code == 127


def parse_curl(exit_code: int | None, stdout: str, stderr: str) -> dict[str, JsonValue]:
    """Расшифровывает результат ``curl -w "%{http_code}"`` в подробность шага."""
    if exit_code == 60:
        return _curl_tls_error(stderr, stdout)
    code = _http_code(stdout)
    if exit_code in CURL_NETWORK_CODES or exit_code is None or code is None or code == 0:
        return {
            "ok": False,
            "reason": "network",
            "exitCode": exit_code,
            "message": _message(stderr or stdout),
        }
    if exit_code != 0:
        return {
            "ok": False,
            "reason": "network",
            "exitCode": exit_code,
            "message": _message(stderr or stdout),
        }
    if code == 403:
        return {"ok": False, "reason": "policy", "httpCode": 403}
    return {"ok": True, "httpCode": code}


def _curl_tls_error(stderr: str, stdout: str) -> dict[str, JsonValue]:
    """Код выхода 60: число из скобок stderr → причина, иначе ``tls_error``."""
    codes = _VERIFY_CODE_RE.findall(stderr)
    verify_code = int(codes[-1]) if codes else None
    reason = (
        OPENSSL_VERIFY_REASONS.get(verify_code, "tls_error")
        if verify_code is not None
        else "tls_error"
    )
    message = _message(stderr or stdout)
    return {"ok": False, "reason": reason, "verifyCode": verify_code, "message": message}


def parse_openssl_certificate(output: str) -> CertificateSummary | None:
    """Первый сертификат PEM из вывода ``openssl s_client``: издатель и отпечаток."""
    match = _PEM_CERT_RE.search(output)
    if match is None:
        return None
    block = match.group(0)
    try:
        parsed = load_certificate_bytes(block.encode("ascii"))
    except (UnicodeEncodeError, ValueError):
        return None
    if parsed.problem is not None or not parsed.chain:
        return None
    info = parsed.chain[0]
    return CertificateSummary(
        subject=info.subject, issuer=info.issuer, fingerprint=info.fingerprint
    )


def parse_node_output(output: str, *, exit_code: int | None = None) -> dict[str, JsonValue]:
    """Разбирает строку ``HTTP <код>`` или ``ERR <код> <текст>`` вывода Node."""
    line = ""
    for candidate in output.splitlines():
        stripped = candidate.strip()
        if stripped.startswith("HTTP ") or stripped.startswith("ERR "):
            line = stripped
    if not line:
        message = _message(output) or f"node exited with code {exit_code}"
        return {"ok": False, "reason": "tls_error", "code": "", "message": message}
    if line.startswith("HTTP "):
        http_code = _int_text(line[len("HTTP ") :].strip())
        if http_code is None:
            return {
                "ok": False,
                "reason": "tls_error",
                "code": "",
                "message": _message(line),
            }
        if http_code == 403:
            # Как у curl: 403 — политика отсекла запрос, а не успех проверки TLS
            return {"ok": False, "reason": "policy", "httpCode": 403}
        return {"ok": True, "httpCode": http_code}
    rest = line[len("ERR ") :].strip()
    raw_code, _, message = rest.partition(" ")
    error_code = raw_code.strip()
    return {
        "ok": False,
        "reason": node_reason(error_code),
        "code": error_code,
        "message": _message(message),
    }


def node_reason(code: str) -> str:
    """Причина отказа по коду Node (неизвестный код — ``tls_error``)."""
    if code in NODE_VERIFY_REASONS:
        return NODE_VERIFY_REASONS[code]
    if code in NODE_NETWORK_CODES:
        return "network"
    return "tls_error"


def check_network_rule(
    rules: PolicyRules | Sequence[PolicyRule],
    sandbox: str,
    host: str,
    port: int,
) -> dict[str, JsonValue]:
    """Выдано ли песочнице правило на ``host:port`` (``rule``, ``policy``, нет).

    Для имени ``host.docker.internal`` подходящим считается и правило
    ``localhost:<порт>``. Глобальное разрешение (``**`` или сам ресурс) даёт
    источник ``policy``; локальное правило песочницы — ``rule``.
    """
    resource = f"{host}:{port}"
    wanted = [resource]
    if host == "host.docker.internal":
        wanted.append(f"localhost:{port}")
    covered = granted_resources(rules, sandbox, wanted)
    if not covered:
        return {"granted": False, "resource": resource}
    items = rules.rules if isinstance(rules, PolicyRules) else list(rules)
    local = sandbox_rule_records(items, sandbox)
    local_covered = any(
        rule.decision == "allow"
        and ("**" in rule.resources or any(item in rule.resources for item in wanted))
        for rule in local
    )
    source = "rule" if local_covered else "policy"
    return {"granted": True, "resource": resource, "source": source}


def select_certificate(certificates: Sequence[str], installed_manual: Sequence[str]) -> str | None:
    """Первый сертификат провайдера, которого нет среди ручных, иначе первый."""
    if not certificates:
        return None
    installed = set(installed_manual)
    for name in certificates:
        if name not in installed:
            return name
    return certificates[0]


def compute_verdict(
    *,
    scheme: str,
    resolved: bool,
    host: Mapping[str, Any] | None,
    rule: Mapping[str, Any] | None,
    sandbox: Mapping[str, Any] | None,
    chain: Mapping[str, Any] | None,
    certificates: Sequence[str],
    installed_manual: Sequence[str],
) -> dict[str, JsonValue]:
    """Вердикт по результатам шагов (правила приоритета — T-2.7.18)."""
    if scheme != "https":
        return {
            "verdict": "not_https",
            "chainVerifiedAt": None,
            "hostTrusted": None,
            "sandboxOk": None,
            "ruleGranted": None,
            "certificate": None,
        }
    host_trusted = _bool_or_none(host.get("trusted")) if host is not None else None
    sandbox_ok = _bool_or_none(sandbox.get("ok")) if sandbox is not None else None
    rule_granted = _bool_or_none(rule.get("granted")) if rule is not None else None
    chain_same = _bool_or_none(chain.get("same")) if chain is not None else None

    verdict: str
    chain_verified_at: str | None = None
    certificate: str | None = None

    if not resolved:
        verdict = "fix_name"
    elif host is None or host_trusted is None:
        verdict = "fix_network"
    elif host_trusted is False:
        verdict = "fix_host"
        chain_verified_at = "host"
    elif rule_granted is False:
        verdict = "fix_network"
    elif chain_same is False:
        verdict = "fix_host"
        chain_verified_at = "host"
    elif (
        sandbox is not None and sandbox_ok is False and sandbox.get("reason") in TLS_FAILURE_REASONS
    ):
        verdict = "fix_sandbox"
        chain_verified_at = "sandbox"
        certificate = select_certificate(certificates, installed_manual)
    elif sandbox is not None and sandbox_ok is False:
        verdict = "fix_network"
    else:
        verdict = "ok"
        chain_verified_at = "sandbox" if chain_same is True else None

    # Сертификат для установки предлагается и при другом вердикте: если хост
    # не доверяет центру, в песочнице его тоже не хватает — по настоящей пробе
    # вердикт fix_host пришёл с ошибкой 20 в шаге песочницы.
    if (
        certificate is None
        and sandbox is not None
        and sandbox_ok is False
        and sandbox.get("reason") in TLS_FAILURE_REASONS
    ):
        certificate = select_certificate(certificates, installed_manual)

    return {
        "verdict": verdict,
        "chainVerifiedAt": chain_verified_at,
        "hostTrusted": host_trusted,
        "sandboxOk": sandbox_ok,
        "ruleGranted": rule_granted,
        "certificate": certificate,
    }


def _http_code(text: str) -> int | None:
    stripped = text.strip()
    if len(stripped) == 3 and stripped.isdigit():
        return int(stripped)
    matches = _HTTP_CODE_RE.findall(text)
    return int(matches[-1]) if matches else None


def _int_text(text: str) -> int | None:
    stripped = text.strip()
    if stripped.isdigit():
        return int(stripped)
    return _http_code(stripped)


def _message(text: str) -> str:
    return text.strip()[:_MAX_MESSAGE]


def _bool_or_none(value: object) -> bool | None:
    return value if isinstance(value, bool) else None


__all__ = [
    "CURL_NETWORK_CODES",
    "NODE_NETWORK_CODES",
    "NODE_VERIFY_REASONS",
    "OPENSSL_VERIFY_REASONS",
    "TLS_FAILURE_REASONS",
    "CertificateSummary",
    "Endpoint",
    "ProxyAddress",
    "check_network_rule",
    "command_missing",
    "compute_verdict",
    "node_reason",
    "parse_curl",
    "parse_endpoint",
    "parse_node_output",
    "parse_openssl_certificate",
    "parse_proxy",
    "select_certificate",
]
