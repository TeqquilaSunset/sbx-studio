"""Команды проверки TLS в песочнице: аргументы, Node-скрипт, подделка."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

import pytest

from sbx_studio.certificates.tls import parse_openssl_certificate
from sbx_studio.platform.processes import OutputCallback, ProcessResult
from sbx_studio.sbx.commands.sandboxes import (
    SandboxCommandResult,
    SandboxesCommands,
    SandboxesFake,
    curl_tls_check_args,
    node_tls_check_args,
    node_tls_check_script,
    openssl_probe_args,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import SbxError


def test_tls_check_command_args() -> None:
    assert curl_tls_check_args("demo", "https://ai.example.local:443/") == [
        "exec",
        "demo",
        "--",
        "curl",
        "-sS",
        "-o",
        "/dev/null",
        "-w",
        "%{http_code}",
        "--max-time",
        "15",
        "https://ai.example.local:443/",
    ]
    assert openssl_probe_args("demo", "ai.example.local", 443) == [
        "exec",
        "demo",
        "--",
        "openssl",
        "s_client",
        "-connect",
        "ai.example.local:443",
        "-servername",
        "ai.example.local",
    ]
    assert openssl_probe_args("demo", "ai.example.local", 443, proxy="proxy:3128") == [
        "exec",
        "demo",
        "--",
        "openssl",
        "s_client",
        "-connect",
        "ai.example.local:443",
        "-servername",
        "ai.example.local",
        "-proxy",
        "proxy:3128",
    ]


def test_node_script_has_only_double_quotes_and_expected_fetch() -> None:
    url = "https://ai.example.local:443/"
    script = node_tls_check_script(url)

    assert "'" not in script
    assert f'fetch("{url}", {{ signal: AbortSignal.timeout(15000) }})' in script
    assert '"HTTP "' in script
    assert '"ERR "' in script
    args = node_tls_check_args("demo", url)
    assert args[:5] == ["exec", "demo", "--", "node", "-e"]
    assert args[5] == script
    assert len(args) == 6


def test_fake_tls_commands_answer_success(tmp_path: Path) -> None:
    fake = SandboxesFake()
    curl = fake.sandbox_curl("demo", "https://ai.example.local:443/")
    assert curl == SandboxCommandResult(exit_code=0, stdout="200", stderr="")
    node = fake.sandbox_node("demo", "https://ai.example.local:443/")
    assert node == SandboxCommandResult(exit_code=0, stdout="HTTP 200\n", stderr="")
    openssl = fake.sandbox_openssl("demo", "ai.example.local", 443)
    assert openssl.exit_code == 0
    summary = parse_openssl_certificate(openssl.stdout)
    assert summary is not None
    assert summary.subject == "CN=sbx-studio test server"
    assert fake.sandbox_env_value("demo", "HTTPS_PROXY") == "http://gateway.docker.internal:3128"
    assert fake.sandbox_env_value("demo", "OTHER") is None

    fake_sbx = FakeSbx(RecordStore(tmp_path))
    assert fake_sbx.sandbox_curl("demo", "https://ai.example.local:443/").stdout == "200"
    assert fake_sbx.sandbox_node("demo", "https://ai.example.local:443/").stdout == "HTTP 200\n"


class _Host(SandboxesCommands):
    def __init__(self, results: list[ProcessResult]) -> None:
        self.results = list(results)
        self.calls: list[list[str]] = []

    def _run(
        self,
        args: Sequence[str],
        *,
        stdin: bytes | None = None,
        timeout: float | None = None,
        on_output: OutputCallback | None = None,
    ) -> ProcessResult:
        del stdin, timeout, on_output
        self.calls.append(list(args))
        return self.results.pop(0)


def _result(exit_code: int | None, stdout: str = "", stderr: str = "") -> ProcessResult:
    return ProcessResult(exit_code=exit_code, stdout=stdout, stderr=stderr, duration_ms=1)


def test_commands_return_nonzero_result_and_proxy_value() -> None:
    host = _Host(
        [
            _result(60, "000", "verify result (20)"),
            _result(0, "---\nCERT\n---", ""),
            _result(0, "HTTP 200\n", ""),
            _result(0, "http://proxy:3128\n", ""),
            _result(1, "", ""),
        ]
    )

    curl = host.sandbox_curl("demo", "https://ai.example.local:443/")
    assert curl.exit_code == 60
    assert curl.stderr == "verify result (20)"
    openssl = host.sandbox_openssl("demo", "ai.example.local", 443, proxy="proxy:3128")
    assert openssl.stdout == "---\nCERT\n---"
    node = host.sandbox_node("demo", "https://ai.example.local:443/")
    assert node.stdout == "HTTP 200\n"
    assert host.sandbox_env_value("demo", "HTTPS_PROXY") == "http://proxy:3128"
    assert host.sandbox_env_value("demo", "MISSING") is None

    assert host.calls[0] == curl_tls_check_args("demo", "https://ai.example.local:443/")
    assert host.calls[1] == openssl_probe_args("demo", "ai.example.local", 443, proxy="proxy:3128")
    assert host.calls[3] == ["exec", "demo", "--", "printenv", "HTTPS_PROXY"]


def test_commands_raise_on_cancel() -> None:
    cancelled = ProcessResult(exit_code=None, stdout="", stderr="", duration_ms=1, cancelled=True)
    host = _Host([cancelled])
    with pytest.raises(SbxError) as caught:
        host.sandbox_curl("demo", "https://ai.example.local:443/")
    assert caught.value.body.code == "sbx.cancelled"
