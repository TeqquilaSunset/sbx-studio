"""Чистые функции проверки TLS: адрес, curl, openssl, Node, правило и вердикт."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from sbx_studio.certificates.tls import (
    CertificateSummary,
    ProxyAddress,
    check_network_rule,
    command_missing,
    compute_verdict,
    parse_curl,
    parse_endpoint,
    parse_node_output,
    parse_openssl_certificate,
    parse_proxy,
    select_certificate,
)
from sbx_studio.sbx.models import PolicyRule, PolicyRules


def _certificate(
    common_name: str = "ai.example.local", issuer_name: str = "Corp Root CA"
) -> tuple[x509.Certificate, str]:
    key = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, common_name)])
    issuer = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, issuer_name)])
    now = datetime(2026, 12, 16, 12, 0, 0, tzinfo=UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=1))
        .not_valid_after(now + timedelta(days=365))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .sign(key, hashes.SHA256())
    )
    pem = certificate.public_bytes(serialization.Encoding.PEM).decode("ascii")
    return certificate, pem


# --- адрес и прокси ----------------------------------------------------------


def test_parse_endpoint_defaults_and_explicit_port() -> None:
    https = parse_endpoint("https://api.example.local/v1")
    assert https is not None
    assert (https.scheme, https.host, https.port) == ("https", "api.example.local", 443)

    custom = parse_endpoint("https://ai.example.local:8443/v1/chat")
    assert custom is not None
    assert (custom.scheme, custom.host, custom.port) == ("https", "ai.example.local", 8443)

    http = parse_endpoint("http://localhost:11434/v1")
    assert http is not None
    assert (http.scheme, http.host, http.port) == ("http", "localhost", 11434)

    default_http = parse_endpoint("http://localhost/v1")
    assert default_http is not None and default_http.port == 80


def test_parse_endpoint_rejects_invalid() -> None:
    assert parse_endpoint("") is None
    assert parse_endpoint("not a url") is None
    assert parse_endpoint("https://") is None
    assert parse_endpoint("https://host:99999/v1") is None
    assert parse_endpoint("https://a'b/v1") is None


def test_parse_proxy() -> None:
    proxy = parse_proxy("http://gateway.docker.internal:3128")
    assert proxy == ProxyAddress(host="gateway.docker.internal", port=3128)
    assert proxy is not None and proxy.address == "gateway.docker.internal:3128"
    assert parse_proxy("http://proxy.local:8080/") == ProxyAddress(host="proxy.local", port=8080)
    assert parse_proxy(None) is None
    assert parse_proxy("") is None
    assert parse_proxy("https://proxy:3128") is None
    assert parse_proxy("http://proxy") is None
    assert parse_proxy("http://user:pass@proxy:3128") is None
    assert parse_proxy("http://proxy:3128/path") is None


# --- curl --------------------------------------------------------------------


def test_parse_curl_http_codes() -> None:
    assert parse_curl(0, "200", "") == {"ok": True, "httpCode": 200}
    assert parse_curl(0, "404\n", "") == {"ok": True, "httpCode": 404}
    assert parse_curl(0, "403", "") == {"ok": False, "reason": "policy", "httpCode": 403}
    assert parse_curl(None, "", "") == {
        "ok": False,
        "reason": "network",
        "exitCode": None,
        "message": "",
    }


def test_parse_curl_network_codes_and_empty_output() -> None:
    for code in (6, 7, 28, 56):
        detail = parse_curl(code, "000", "Could not resolve host: ai.example.local")
        assert detail["ok"] is False
        assert detail["reason"] == "network"
        assert detail["exitCode"] == code
        assert "Could not resolve" in str(detail["message"])
    empty = parse_curl(0, "", "")
    assert empty["ok"] is False
    assert empty["reason"] == "network"
    assert empty["exitCode"] == 0


def test_parse_curl_tls_verify_codes_and_cyrillic() -> None:
    english = parse_curl(
        60,
        "000",
        "SSL certificate verify result: unable to get local issuer certificate (20)",
    )
    assert english == {
        "ok": False,
        "reason": "issuer_untrusted",
        "verifyCode": 20,
        "message": "SSL certificate verify result: unable to get local issuer certificate (20)",
    }

    cyrillic = parse_curl(
        60,
        "000",
        "Ошибка проверки сертификата: издатель не доверен (20)\nподробности",
    )
    assert cyrillic["reason"] == "issuer_untrusted"
    assert cyrillic["verifyCode"] == 20

    expected = {
        10: "expired",
        18: "self_signed",
        19: "self_signed_chain",
        20: "issuer_untrusted",
        62: "hostname_mismatch",
    }
    for code, reason in expected.items():
        detail = parse_curl(60, "000", f"проверка не прошла ({code})")
        assert detail["reason"] == reason
        assert detail["verifyCode"] == code

    unknown = parse_curl(60, "000", "Текст без числа")
    assert unknown["ok"] is False
    assert unknown["reason"] == "tls_error"
    assert unknown["verifyCode"] is None

    long_text = "x" * 400
    truncated = parse_curl(60, "000", long_text)
    assert truncated["reason"] == "tls_error"
    assert len(str(truncated["message"])) == 300


def test_command_missing() -> None:
    missing = 'OCI runtime exec failed: exec: "curl": executable file not found in $PATH'
    assert command_missing(127, missing, "curl") is True
    assert command_missing(1, "executable file not found in $PATH", "node") is True
    assert command_missing(127, "", "openssl") is True
    assert command_missing(60, "SSL certificate verify result (20)", "curl") is False
    assert command_missing(0, "", "curl") is False


# --- openssl и Node ----------------------------------------------------------


def test_parse_openssl_first_certificate() -> None:
    certificate, pem = _certificate()
    noise = "CONNECTED(00000003)\nverify return code: 20 (unable to get local issuer)\n"
    output = noise + pem + "\n" + pem

    summary = parse_openssl_certificate(output)

    assert summary == CertificateSummary(
        subject="CN=ai.example.local",
        issuer="CN=Corp Root CA",
        fingerprint=certificate.fingerprint(hashes.SHA256()).hex(),
    )
    assert parse_openssl_certificate("no certificate here") is None
    assert parse_openssl_certificate("-----BEGIN CERTIFICATE-----\nBROKEN\n") is None


def test_parse_node_http_and_verification_errors() -> None:
    assert parse_node_output("HTTP 200\n") == {"ok": True, "httpCode": 200}
    assert parse_node_output("some warning\nHTTP 404\n") == {"ok": True, "httpCode": 404}
    # 403 — политика отсекла запрос, а не успех проверки TLS (как у curl)
    assert parse_node_output("HTTP 403\n") == {"ok": False, "reason": "policy", "httpCode": 403}

    cases = {
        "UNABLE_TO_VERIFY_LEAF_SIGNATURE": "issuer_untrusted",
        "UNABLE_TO_GET_ISSUER_CERT_LOCALLY": "issuer_untrusted",
        "SELF_SIGNED_CERT_IN_CHAIN": "self_signed_chain",
        "DEPTH_ZERO_SELF_SIGNED_CERT": "self_signed",
        "CERT_HAS_EXPIRED": "expired",
        "CERT_NOT_YET_VALID": "expired",
        "ERR_TLS_CERT_ALTNAME_INVALID": "hostname_mismatch",
        "ENOTFOUND": "network",
        "ECONNREFUSED": "network",
        "ABORT_ERR": "network",
        "SOMETHING_ELSE": "tls_error",
    }
    for code, reason in cases.items():
        detail = parse_node_output(f"ERR {code} текст ошибки\n")
        assert detail["ok"] is False
        assert detail["reason"] == reason
        assert detail["code"] == code
        assert detail["message"] == "текст ошибки"

    no_line = parse_node_output("", exit_code=1)
    assert no_line["ok"] is False
    assert no_line["reason"] == "tls_error"
    assert "code 1" in str(no_line["message"])


# --- правило сети ------------------------------------------------------------


def _rule(
    decision: str,
    resources: list[str],
    *,
    sandbox_id: str | None = "demo",
    resource_type: str = "network",
) -> PolicyRule:
    return PolicyRule(
        resource_type=resource_type,
        decision=decision,
        resources=resources,
        sandbox_id=sandbox_id,
    )


def test_check_network_rule_local_global_and_localhost_alias() -> None:
    local = PolicyRules(rules=[_rule("allow", ["ai.example.local:443"])])
    assert check_network_rule(local, "demo", "ai.example.local", 443) == {
        "granted": True,
        "resource": "ai.example.local:443",
        "source": "rule",
    }

    alias = PolicyRules(rules=[_rule("allow", ["localhost:8443"])])
    assert check_network_rule(alias, "demo", "host.docker.internal", 8443) == {
        "granted": True,
        "resource": "host.docker.internal:8443",
        "source": "rule",
    }
    other_port = PolicyRules(rules=[_rule("allow", ["localhost:8443"])])
    assert check_network_rule(other_port, "demo", "host.docker.internal", 9443) == {
        "granted": False,
        "resource": "host.docker.internal:9443",
    }

    global_all = PolicyRules(rules=[_rule("allow", ["**"], sandbox_id=None)])
    assert check_network_rule(global_all, "demo", "ai.example.local", 443) == {
        "granted": True,
        "resource": "ai.example.local:443",
        "source": "policy",
    }

    global_exact = PolicyRules(rules=[_rule("allow", ["ai.example.local:443"], sandbox_id=None)])
    assert check_network_rule(global_exact, "demo", "ai.example.local", 443)["source"] == "policy"

    deny = PolicyRules(rules=[_rule("deny", ["ai.example.local:443"])])
    assert check_network_rule(deny, "demo", "ai.example.local", 443)["granted"] is False

    foreign = PolicyRules(rules=[_rule("allow", ["ai.example.local:443"], sandbox_id="other")])
    assert check_network_rule(foreign, "demo", "ai.example.local", 443)["granted"] is False


# --- вердикт -----------------------------------------------------------------


def _verdict(**overrides: object) -> dict[str, Any]:
    base: dict[str, object] = {
        "scheme": "https",
        "resolved": True,
        "host": {"ok": True, "trusted": True},
        "rule": {"granted": True, "resource": "ai.example.local:443", "source": "rule"},
        "sandbox": {"ok": True, "httpCode": 200},
        "chain": {"same": True},
        "certificates": ["corp-root-ca"],
        "installed_manual": [],
    }
    base.update(overrides)
    return compute_verdict(**base)  # type: ignore[arg-type]


def test_compute_verdict_ok_and_priority() -> None:
    assert _verdict() == {
        "verdict": "ok",
        "chainVerifiedAt": "sandbox",
        "hostTrusted": True,
        "sandboxOk": True,
        "ruleGranted": True,
        "certificate": None,
    }
    no_chain = _verdict(chain={"reason": "no_proxy_env"})
    assert no_chain["verdict"] == "ok"
    assert no_chain["chainVerifiedAt"] is None

    assert _verdict(scheme="http")["verdict"] == "not_https"
    assert _verdict(scheme="http", resolved=True)["hostTrusted"] is None

    assert _verdict(resolved=False)["verdict"] == "fix_name"

    host_network = _verdict(host={"ok": False, "trusted": None, "error": "OSError: refused"})
    assert host_network["verdict"] == "fix_network"
    assert host_network["hostTrusted"] is None

    host_untrusted = _verdict(host={"ok": False, "trusted": False, "verifyCode": 20})
    assert host_untrusted["verdict"] == "fix_host"
    assert host_untrusted["chainVerifiedAt"] == "host"

    no_rule = _verdict(rule={"granted": False, "resource": "ai.example.local:443"})
    assert no_rule["verdict"] == "fix_network"
    assert no_rule["ruleGranted"] is False

    chain_differs = _verdict(chain={"same": False})
    assert chain_differs["verdict"] == "fix_host"
    assert chain_differs["chainVerifiedAt"] == "host"

    sandbox_tls = _verdict(sandbox={"ok": False, "reason": "issuer_untrusted"})
    assert sandbox_tls["verdict"] == "fix_sandbox"
    assert sandbox_tls["chainVerifiedAt"] == "sandbox"
    assert sandbox_tls["certificate"] == "corp-root-ca"

    # Хост не доверяет центру, и в песочнице его не хватает: вердикт — про хост,
    # а сертификат для установки предлагается всё равно (случай настоящей пробы).
    host_and_sandbox = _verdict(
        host={"ok": False, "trusted": False, "verifyCode": 20},
        sandbox={"ok": False, "reason": "issuer_untrusted"},
    )
    assert host_and_sandbox["verdict"] == "fix_host"
    assert host_and_sandbox["certificate"] == "corp-root-ca"

    sandbox_policy = _verdict(sandbox={"ok": False, "reason": "policy", "httpCode": 403})
    assert sandbox_policy["verdict"] == "fix_network"
    sandbox_network = _verdict(sandbox={"ok": False, "reason": "network", "exitCode": 7})
    assert sandbox_network["verdict"] == "fix_network"

    skipped_rule = _verdict(rule={"reason": "rules_unavailable"})
    assert skipped_rule["verdict"] == "ok"
    assert skipped_rule["ruleGranted"] is None


def test_select_certificate_prefers_uninstalled_then_first() -> None:
    assert select_certificate([], []) is None
    assert select_certificate(["a", "b"], []) == "a"
    assert select_certificate(["a", "b"], ["a"]) == "b"
    assert select_certificate(["a", "b"], ["a", "b"]) == "a"
    assert select_certificate(["a"], ["other"]) == "a"
