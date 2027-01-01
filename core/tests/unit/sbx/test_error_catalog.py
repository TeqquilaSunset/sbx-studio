"""Справочник ошибок CLI: распознавание, приоритет, цепочка до карточки (T-2.1.13).

Требование: FR-GEN-14 — сетевые действия (таймаут, 407, 502) дают ошибку с кодом.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from sbx_studio.api.errors import install_error_handlers
from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus
from sbx_studio.platform.processes import ProcessResult, ProcessRunner
from sbx_studio.sbx.client import SbxClient
from sbx_studio.sbx.error_catalog import ERROR_CATALOG, classify_error, explain
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import (
    FAKE_STDERR_EXIT_125,
    SbxError,
    parse_json,
)
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized

REPO_ROOT = Path(__file__).resolve().parents[4]
FIXTURES = REPO_ROOT / "fixtures" / "sbx"

# Тексты, снятые пробами sbx 0.56.0 и проверками 0.55.2/0.56.0, и сообщения из 7.4-7.5.
REAL_SANDBOX_NOT_FOUND = "error: sandbox 'sbxstudio-no-such-sandbox' not found\n  try: sbx ls\n"
REAL_RESERVED_NAME = (
    'info: "shell" now ships as a kit; resolving docker.io/sbx/shell:latest\n'
    'error: invalid sandbox name: name "CON" is reserved on Windows\n'
)
REAL_UNDERSCORE_NAME = (
    'info: "shell" now ships as a kit; resolving docker.io/sbx/shell:latest\n'
    "warning: sandbox names cannot contain underscores: bad_name\n"
    "error: sandbox name cannot contain underscores: bad_name\n"
)
REAL_SHORT_NAME = (
    'info: "shell" now ships as a kit; resolving docker.io/sbx/shell:latest\n'
    "error: name must match regexp ^[a-zA-Z0-9][a-zA-Z0-9.-]+$: a\n"
)
REAL_DEFAULT_NAME = (
    'info: "shell" now ships as a kit; resolving docker.io/sbx/shell:latest\n'
    "error: sandbox name cannot be 'default'\n"
)
REAL_DOTS_NAME = (
    'info: "shell" now ships as a kit; resolving docker.io/sbx/shell:latest\n'
    "error: sandbox name parts separated by dots must start and end "
    "with an alphanumeric character: bad.name.\n"
)
REAL_OCI_EXPORTER = (
    'error: resolve kits: kit "./kit": build kit: exit status 1 ERROR:\n'
    "OCI exporter is not supported for the docker driver. Switch to a different\n"
    "driver, or turn on the containerd image store, and try again.\n"
)
REAL_VERSION_MISMATCH = (
    "  Client Version:  v0.55.2 08e84cf232d3af69a90325910bc5a94c316e9d10 "
    "(build 48069260912.1)\n"
    "  Server Version:  v0.56.0 2b95432640d336c41dba1c8fe465a6d10d05468d "
    "(build 48145090917.1)\n"
    "warning: Docker Sandboxes has been updated and needs to restart; "
    "all running sandboxes will be stopped\n"
    "error: ensure daemon: cannot prompt for restart: stdin is not a terminal; "
    "run the command in an interactive terminal to confirm the restart\n"
    "  try: sbx daemon restart\n"
)
REAL_PULL_FAILED_403 = (
    'error: request failed: 403 Forbidden: pull failed for image "127.0.0.1:8083/synth:1"\n'
)
REAL_PULL_FAILED_IMAGE = 'error: pull failed for image "127.0.0.1:8443/synth:1"\n'
REAL_TLS_PUSH = (
    'error: push config blob: Post "https://127.0.0.1:8443/v2/lab-minikit/blobs/uploads/": '
    "tls: failed to verify certificate: x509: certificate signed by unknown authority\n"
)
REAL_HTTP_TO_HTTPS = (
    'error: push config blob: Post "https://127.0.0.1:8083/v2/lab-minikit/blobs/uploads/": '
    "http: server gave HTTP response to HTTPS client\n"
)
REAL_DOCKER_NO_IMAGE = "Error response from daemon: No such image: dotnet10:1.0.0\n"
REAL_KIT_SPEC_REQUIRED = "error: invalid artifact: spec.yaml (or spec.yml) is required\n"
REAL_KIT_BUILTIN = (
    'error: resolve extends: resolve parent "shell": extends: "shell" is no longer '
    "a built-in agent; run the published kit instead: sbx run shell --kit <your mixin>; "
    "artifact validation failed\n"
)
REAL_DOCKER_PIPE = (
    "failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine; "
    "check if the path is correct and if the daemon is running: "
    "open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.\n"
)
REAL_401_AFTER_TLS = (
    'error: request failed: 401 Unauthorized: pull failed for image "127.0.0.1:8443/synth:1"\n'
)
REAL_407_PROXY = "error: request failed: 407 Proxy Authentication Required\n"
REAL_BUILDER_502 = 'error: resolve kits: kit "./kit": build kit: 502 Bad Gateway\n'
REAL_GENERIC_502 = "error: request failed: 502 Bad Gateway for registry.local\n"
REAL_TIMEOUT = (
    'error: request failed: Get "https://registry.local/v2/": dial tcp 10.0.0.1:443: i/o timeout\n'
)
REAL_NETWORK_EXISTS = (
    "docker: Error response from daemon: failed to create network: already exists\n"
)
REAL_NO_SPACE = "error: unpacking image: write /var/lib/sandbox/file: no space left on device\n"
REAL_HYPERVISOR = (
    "The virtual machine could not be started because a required feature is not installed.\n"
)

TEXT_CASES: dict[str, tuple[int | None, str]] = {
    "sandbox_not_found": (125, REAL_SANDBOX_NOT_FOUND),
    "invalid_sandbox_name": (1, REAL_RESERVED_NAME),
    "oci_exporter_docker_driver": (1, REAL_OCI_EXPORTER),
    "daemon_version_mismatch": (1, REAL_VERSION_MISMATCH),
    "tls_certificate_untrusted": (1, REAL_TLS_PUSH),
    "tls_http_response_to_https": (1, REAL_HTTP_TO_HTTPS),
    "registry_unauthorized_401": (1, REAL_401_AFTER_TLS),
    "registry_forbidden_403": (1, REAL_PULL_FAILED_403),
    "registry_pull_failed": (1, "error: pull failed\n"),
    "proxy_auth_required_407": (1, REAL_407_PROXY),
    "builder_bad_gateway_502": (1, REAL_BUILDER_502),
    "proxy_bad_gateway_502": (1, REAL_GENERIC_502),
    "network_timeout": (1, REAL_TIMEOUT),
    "network_already_exists": (1, REAL_NETWORK_EXISTS),
    "docker_daemon_error": (1, REAL_DOCKER_NO_IMAGE),
    "disk_no_space": (1, REAL_NO_SPACE),
    "builder_docker_desktop_pipe": (1, REAL_DOCKER_PIPE),
    "builder_exit_125": (125, REAL_HYPERVISOR),
    "daemon_unavailable": (125, FAKE_STDERR_EXIT_125),
    "kit_format_unsupported": (1, REAL_KIT_SPEC_REQUIRED),
    "kit_builtin_agent_removed": (1, REAL_KIT_BUILTIN),
    # Тексты настоящих проб 15-16.12.2026 (07, камни 56, 58, 61).
    "docker_login_expired": (1, "error: not signed in to Docker"),
    "template_save_running": (
        1,
        "error: cannot save a running sandbox; stop it first with: try: sbx stop demo",
    ),
    "policy_already_initialized": (
        1,
        "error: global network policy is already initialized; reset it first",
    ),
}
CODE_CASES: dict[str, str] = {
    "sbx_timeout": "sbx.timeout",
    "sbx_start_failed": "sbx.start_failed",
    "sbx_parse_failed": "sbx.parse_failed",
}


def test_every_catalog_entry_recognizes_its_text_or_code() -> None:
    catalog_ids = {entry.id for entry in ERROR_CATALOG}
    assert catalog_ids == set(TEXT_CASES) | set(CODE_CASES)
    assert len(ERROR_CATALOG) == len(catalog_ids)

    for entry in ERROR_CATALOG:
        if entry.id in TEXT_CASES:
            exit_code, text = TEXT_CASES[entry.id]
            found = classify_error(exit_code, text)
            assert found is not None and found.id == entry.id
            body = explain(ErrorBody(code="sbx.command_failed"), exit_code=exit_code, raw=text)
        else:
            body = explain(ErrorBody(code=CODE_CASES[entry.id]), exit_code=None, raw="")
        assert [detail.code for detail in body.details] == [entry.cause_code]
        assert body.hints == [entry.action_code]


def test_docker_login_expired_gets_login_required_code() -> None:
    """«Not signed in to Docker» — отдельный код login.required (FR-GEN-15)."""
    client = SbxClient(runner=ProcessRunner(), executable="sbx")
    result = ProcessResult(
        exit_code=1,
        stdout="",
        stderr="error: not signed in to Docker\n",
        duration_ms=1,
    )

    with pytest.raises(SbxError) as excinfo:
        client._payload(result, ["ls", "--format", "json"], "ls")

    body = excinfo.value.body
    assert body.code == "login.required"
    assert body.params["exitCode"] == 1
    assert [detail.code for detail in body.details] == ["cli.docker_login_expired.cause"]
    assert body.hints == ["cli.docker_login_expired.action"]


@pytest.mark.parametrize("exit_code", [1, 125])
def test_real_not_found_probes_hit_sandbox_not_found(exit_code: int) -> None:
    text = REAL_SANDBOX_NOT_FOUND
    entry = classify_error(exit_code, text)

    assert entry is not None
    assert entry.id == "sandbox_not_found"
    body = explain(ErrorBody(code="sbx.command_failed"), exit_code=exit_code, raw=text)
    assert body.details[0].params == {"name": "sbxstudio-no-such-sandbox"}


@pytest.mark.parametrize(
    "text",
    [
        REAL_RESERVED_NAME,
        REAL_UNDERSCORE_NAME,
        REAL_SHORT_NAME,
        REAL_DEFAULT_NAME,
        REAL_DOTS_NAME,
    ],
)
def test_real_invalid_name_probes_are_recognized(text: str) -> None:
    entry = classify_error(1, text)

    assert entry is not None
    assert entry.id == "invalid_sandbox_name"
    body = explain(ErrorBody(code="sbx.command_failed"), exit_code=1, raw=text)
    assert body.details[0].params["name"] in {"CON", "bad_name", "a", "default", "bad.name."}


def test_sandbox_not_found_wins_over_exit_125_builder() -> None:
    text = "error: sandbox 'kit \"x\"' not found\n"

    entry = classify_error(125, text)

    assert entry is not None
    assert entry.id == "sandbox_not_found"


def test_priority_network_already_exists_over_docker_daemon() -> None:
    entry = classify_error(1, REAL_NETWORK_EXISTS)

    assert entry is not None
    assert entry.id == "network_already_exists"


def test_priority_tls_over_401() -> None:
    text = (
        "tls: failed to verify certificate: x509: certificate signed by unknown authority; "
        "401 Unauthorized\n"
    )

    entry = classify_error(1, text)

    assert entry is not None
    assert entry.id == "tls_certificate_untrusted"


def test_priority_forbidden_and_unauthorized_over_pull_failed() -> None:
    forbidden = classify_error(1, REAL_PULL_FAILED_403)
    unauthorized = classify_error(1, REAL_401_AFTER_TLS)
    pull_failed = classify_error(1, REAL_PULL_FAILED_IMAGE)

    assert forbidden is not None and forbidden.id == "registry_forbidden_403"
    assert unauthorized is not None and unauthorized.id == "registry_unauthorized_401"
    assert pull_failed is not None and pull_failed.id == "registry_pull_failed"
    body = explain(
        ErrorBody(code="sbx.command_failed"),
        exit_code=1,
        raw=REAL_PULL_FAILED_IMAGE,
    )
    assert body.details[0].params == {"image": "127.0.0.1:8443/synth:1"}


def test_priority_builder_502_over_generic_502() -> None:
    builder = classify_error(1, REAL_BUILDER_502)
    generic = classify_error(1, REAL_GENERIC_502)

    assert builder is not None and builder.id == "builder_bad_gateway_502"
    assert generic is not None and generic.id == "proxy_bad_gateway_502"


def test_unknown_output_does_not_match_and_keeps_body() -> None:
    foreign = "error: unexpected internal failure xyz-9876\n"
    assert classify_error(1, foreign) is None

    body = ErrorBody(code="sbx.command_failed", params={"exitCode": 1})
    result = explain(body, exit_code=1, raw=foreign)

    assert result is body
    assert result.details == []
    assert result.hints == []


def test_sbx_error_gets_details_and_hints_only_on_match() -> None:
    matched = SbxError(
        "sbx.command_failed",
        {"args": ["inspect", "sbxstudio-no-such-sandbox", "--format", "json"], "exitCode": 125},
        "inspect: sbx exited with code 125",
        raw=REAL_SANDBOX_NOT_FOUND,
        exit_code=125,
    )

    assert isinstance(matched, CodeError)
    assert [detail.code for detail in matched.body.details] == ["cli.sandbox_not_found.cause"]
    assert matched.body.details[0].params == {"name": "sbxstudio-no-such-sandbox"}
    assert matched.body.hints == ["cli.sandbox_not_found.action"]

    unmatched = SbxError(
        "sbx.command_failed",
        {"args": ["ls"], "exitCode": 1},
        "ls: sbx exited with code 1",
        raw="error: unexpected internal failure\n",
        exit_code=1,
    )
    assert unmatched.body.details == []
    assert unmatched.body.hints == []


@pytest.mark.parametrize(
    ("code", "expected_id"),
    [
        ("sbx.timeout", "sbx_timeout"),
        ("sbx.start_failed", "sbx_start_failed"),
        ("sbx.parse_failed", "sbx_parse_failed"),
    ],
)
def test_outputless_error_codes_get_cause_and_action(code: str, expected_id: str) -> None:
    error = SbxError(code, technical="technical detail")

    assert [detail.code for detail in error.body.details] == [f"cli.{expected_id}.cause"]
    assert error.body.hints == [f"cli.{expected_id}.action"]


def test_parse_failed_through_parser_carries_cause_and_action() -> None:
    with pytest.raises(SbxError) as excinfo:
        parse_json("{not json", what="ls")

    assert [detail.code for detail in excinfo.value.body.details] == ["cli.sbx_parse_failed.cause"]
    assert excinfo.value.body.hints == ["cli.sbx_parse_failed.action"]


def test_fake_exit_125_matches_real_client() -> None:
    fake = FakeSbx(RecordStore(FIXTURES), scenario="exit-125")
    with pytest.raises(SbxError) as fake_exc:
        fake.list_sandboxes()

    client = SbxClient(runner=ProcessRunner(), executable="sbx")
    result = ProcessResult(exit_code=125, stdout="", stderr=FAKE_STDERR_EXIT_125, duration_ms=1)
    with pytest.raises(SbxError) as client_exc:
        client._payload(result, ["ls", "--format", "json"], "ls")  # проверка общей цепочки

    assert fake_exc.value.body.details == client_exc.value.body.details
    assert fake_exc.value.body.hints == client_exc.value.body.hints
    assert fake_exc.value.body.details[0].code == "cli.daemon_unavailable.cause"


def test_real_client_maps_captured_sandbox_not_found() -> None:
    client = SbxClient(runner=ProcessRunner(), executable="sbx")
    result = ProcessResult(
        exit_code=125,
        stdout="",
        stderr=REAL_SANDBOX_NOT_FOUND,
        duration_ms=1,
    )

    with pytest.raises(SbxError) as excinfo:
        client._payload(result, ["exec", "sbxstudio-no-such-sandbox", "--", "true"], "exec")

    assert excinfo.value.body.details[0].code == "cli.sandbox_not_found.cause"
    assert excinfo.value.body.hints == ["cli.sandbox_not_found.action"]


def test_fake_timeout_gets_sbx_timeout_cause_and_action() -> None:
    fake = FakeSbx(RecordStore(FIXTURES), scenario="timeout")

    with pytest.raises(SbxError) as excinfo:
        fake.diagnose()

    assert excinfo.value.body.details[0].code == "cli.sbx_timeout.cause"
    assert excinfo.value.body.hints == ["cli.sbx_timeout.action"]


async def test_details_and_hints_reach_operation_error(tmp_path: Path) -> None:
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
    )

    async def handler(ctx: OperationContext) -> None:
        raise SbxError(
            "sbx.command_failed",
            {"args": ["inspect", "gone", "--format", "json"], "exitCode": 125},
            "inspect: sbx exited with code 125",
            raw=REAL_SANDBOX_NOT_FOUND,
            exit_code=125,
        )

    op = engine.submit(
        handler,
        type="image.render",
        title=Localized(code="op.image.render", params={"name": "demo"}),
    )
    result = await engine.wait_terminal(op.id)

    assert result.status is OperationStatus.FAILED
    assert result.error is not None
    assert result.error.params["exitCode"] == 125
    assert result.error.output == REAL_SANDBOX_NOT_FOUND
    assert [detail.code for detail in result.error.details] == ["cli.sandbox_not_found.cause"]
    assert result.error.details[0].params == {"name": "sbxstudio-no-such-sandbox"}
    assert result.error.hints == ["cli.sandbox_not_found.action"]


def test_details_and_hints_reach_api_error_envelope() -> None:
    app = FastAPI()
    install_error_handlers(app)

    @app.get("/boom")
    async def _boom() -> None:
        raise SbxError(
            "sbx.command_failed",
            {"exitCode": 125},
            "inspect: sbx exited with code 125",
            raw=REAL_SANDBOX_NOT_FOUND,
            exit_code=125,
        )

    client = TestClient(app, raise_server_exceptions=False)

    response = client.get("/boom")

    assert response.status_code == 409
    error: dict[str, Any] = response.json()["error"]
    assert error["params"]["exitCode"] == 125
    assert error["output"] == REAL_SANDBOX_NOT_FOUND
    assert error["details"][0]["code"] == "cli.sandbox_not_found.cause"
    assert error["details"][0]["params"] == {"name": "sbxstudio-no-such-sandbox"}
    assert error["hints"] == ["cli.sandbox_not_found.action"]


@pytest.mark.parametrize("lang", ["ru", "en"])
def test_every_catalog_code_is_translated(lang: str) -> None:
    path = REPO_ROOT / "web" / "src" / "locales" / lang / "common.json"
    dictionary: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    problems: list[str] = []

    for entry in ERROR_CATALOG:
        groups: set[str] = set()
        for pattern in entry.patterns:
            groups.update(pattern.groupindex)
        for code in (entry.cause_code, entry.action_code):
            text = dictionary.get(code)
            if not isinstance(text, str) or not text.strip():
                problems.append(f"{lang}/common.json: нет «{code}»")
                continue
            if code == entry.action_code and "{{" in text:
                problems.append(f"{lang}/common.json: действие «{code}» не принимает параметров")
            for param in re.findall(r"\{\{(\w+)\}\}", text):
                if param not in groups:
                    problems.append(f"{lang}/common.json: «{code}» использует {{{{{param}}}}}")

    assert problems == []
