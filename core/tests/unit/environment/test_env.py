"""Переменные окружения: эффективные образа (FR-ENV-03), printenv и фактические (FR-ENV-05)."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, cast

import pytest
from ruamel.yaml import YAML

from sbx_studio.catalogs import load_catalogs
from sbx_studio.catalogs.models import (
    AgentRecord,
    BaseTemplate,
    Catalog,
    Recipe,
    ToolRecord,
    VersionKind,
)
from sbx_studio.environment.env import (
    SECRET_MASK,
    image_effective_env,
    is_secret_like,
    parse_printenv,
    sandbox_env_entry,
)
from sbx_studio.environment.service import EnvironmentService
from sbx_studio.library.models import Image
from sbx_studio.platform.processes import TIMEOUT_FAST_S, ProcessResult
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.sandboxes import SandboxesCommands
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.models import SandboxInfo, SandboxSummary
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError

CASES = Path(__file__).resolve().parents[2] / "golden" / "render" / "cases"
FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"
_loader = YAML(typ="safe", pure=True)
_ENV_LINE = re.compile(r'^ENV ([A-Za-z_][A-Za-z0-9_]*)="(.*)"$')


def _load(path: Path) -> Any:
    with path.open("rb") as handle:
        return _loader.load(handle)


def _env_pairs(dockerfile: str) -> dict[str, str]:
    pairs: dict[str, str] = {}
    for line in dockerfile.splitlines():
        match = _ENV_LINE.match(line)
        if match is not None:
            pairs[match.group(1)] = match.group(2)
    return pairs


def test_effective_env_equals_golden_dockerfile_env_pairs() -> None:
    case = "opencode_tools"
    image = Image.model_validate(_load(CASES / case / "input" / "image.yaml"))
    dockerfile = (CASES / case / "expected" / "kit.dockerfile").read_text(encoding="utf-8")
    expected = _env_pairs(dockerfile)
    entries = image_effective_env(image, load_catalogs())

    assert {entry.name: entry.value for entry in entries} == expected
    assert len(entries) == len(expected)
    sources = {entry.name: entry.source for entry in entries}
    assert sources["NOTE"] == "image"
    assert sources["DOTNET_NOLOGO"] == "tool:dotnet"
    assert sources["PATH"] == "tool:dotnet"


def test_effective_env_order_and_override() -> None:
    agent = AgentRecord(
        id="opencode",
        title="OpenCode",
        summary="",
        version_kind=VersionKind.NONE,
        base_template=BaseTemplate(image="base", digest="sha256:" + "0" * 64),
        recipe=Recipe(env={"A": "agent", "B": "agent"}),
    )
    tool = ToolRecord(
        id="demo-tool",
        title="Demo",
        summary="",
        version_kind=VersionKind.NONE,
        recipe=Recipe(env={"B": "tool", "C": "tool"}),
    )
    catalog = Catalog(agents={"opencode": agent}, tools={"demo-tool": tool})
    image = Image.model_validate(
        {
            "schema_version": 1,
            "title": "Demo",
            "version": "1.0.0",
            "agent": {"kind": "opencode"},
            "tools": ["demo-tool"],
            "env": {"A": "image", "D": "image"},
        }
    )

    entries = image_effective_env(image, catalog)

    assert [(entry.name, entry.value, entry.source) for entry in entries] == [
        ("A", "image", "image"),
        ("B", "tool", "tool:demo-tool"),
        ("C", "tool", "tool:demo-tool"),
        ("D", "image", "image"),
    ]


def test_parse_printenv_keeps_equals_and_skips_empty_lines() -> None:
    text = "DSN=host=db;port=5432\r\nEMPTY=\r\n\r\nNO_EQUALS\n=bad\nVALUE=a=b=c\n"

    assert parse_printenv(text) == [
        ("DSN", "host=db;port=5432"),
        ("EMPTY", ""),
        ("VALUE", "a=b=c"),
    ]


@pytest.mark.parametrize(
    ("name", "value", "expected"),
    [
        ("OPENCODE_API_KEY", "short", True),
        ("some_token", "short", True),
        ("DB_PASSWORD", "short", True),
        ("AUTH_HEADER", "short", True),
        ("CREDENTIAL_ID", "short", True),
        ("SECRET", "short", True),
        ("USER_PASSWD", "short", True),
        ("SUDO_PWD", "short", True),
        ("PLAIN_VAR", "Abcdefghijklmnop12345", True),
        ("PLAIN_VAR", "abcdefghijklmnop12345", False),
        ("PLAIN_VAR", "ABCDEFGHIJKLMNOP12345", False),
        ("PLAIN_VAR", "abcdefghijklmnopqrst", False),
        ("PLAIN_VAR", "Abcdefghijklmno1234", False),
        ("PLAIN_VAR", "Abcdefghijkl.mnop12345", False),
        ("PATH", "/usr/share/dotnet:${PATH}", False),
    ],
)
def test_secret_like_heuristic(name: str, value: str, expected: bool) -> None:
    assert is_secret_like(name, value) is expected


def test_sandbox_env_entry_marks_sbx_source_and_secret_like() -> None:
    assert sandbox_env_entry("HTTP_PROXY", "http://proxy:3128").source == "sbx"
    assert sandbox_env_entry("bash_env", "/etc/profile").source == "sbx"
    token = sandbox_env_entry("MY_TOKEN", "sk-secret-value")
    assert token.secret_like is True
    assert token.value == SECRET_MASK
    entry = sandbox_env_entry("PLAIN", "value")
    assert entry.source == "sandbox"
    assert entry.secret_like is False
    assert entry.value == "value"


class StubClient:
    """Заглушка SbxApi для службы переменных песочницы."""

    def __init__(
        self,
        status: str,
        pairs: list[tuple[str, str]],
        *,
        values: dict[str, str] | None = None,
    ) -> None:
        self.status = status
        self.pairs = pairs
        self.values = dict(pairs) if values is None else values
        self.calls: list[object] = []

    def list_sandboxes(self, *, on_output: object = None) -> list[SandboxSummary]:
        del on_output
        self.calls.append("ls")
        return [SandboxSummary(name="demo", status=self.status)]

    def inspect(self, name: str, *, on_output: object = None) -> SandboxInfo:
        del on_output
        self.calls.append(("inspect", name))
        if name != "demo":
            raise SbxError(
                "sbx.command_failed",
                {"args": ["inspect", name, "--format", "json"], "exitCode": 1},
                f"inspect {name} failed",
                raw=f"error: sandbox '{name}' not found\n",
                exit_code=1,
            )
        return SandboxInfo(id="id-demo", name=name, state=self.status)

    def sandbox_env(self, sandbox: str, *, on_output: object = None) -> list[tuple[str, str]]:
        del on_output
        self.calls.append(("env", sandbox))
        return list(self.pairs)

    def sandbox_env_value(self, sandbox: str, env: str, *, on_output: object = None) -> str | None:
        del on_output
        self.calls.append(("value", sandbox, env))
        return self.values.get(env)


def test_stopped_sandbox_is_not_woken() -> None:
    client = StubClient("stopped", [("FOO", "bar")])
    service = EnvironmentService(cast(SbxApi, client))

    with pytest.raises(CodeError) as caught:
        service.sandbox_env("demo")

    assert caught.value.body.code == "env.sandbox_stopped"
    assert caught.value.body.params == {"name": "demo"}
    assert client.calls == ["ls"]


def test_running_sandbox_env_entries() -> None:
    client = StubClient(
        "running",
        [("HTTP_PROXY", "http://proxy:3128"), ("CUSTOM_TOKEN", "short"), ("PLAIN", "value")],
    )
    service = EnvironmentService(cast(SbxApi, client))

    result = service.sandbox_env("demo")

    assert result.name == "demo"
    assert [(e.name, e.source, e.secret_like) for e in result.entries] == [
        ("HTTP_PROXY", "sbx", False),
        ("CUSTOM_TOKEN", "sandbox", True),
        ("PLAIN", "sandbox", False),
    ]
    assert [e.value for e in result.entries] == [
        "http://proxy:3128",
        SECRET_MASK,
        "value",
    ]
    assert client.calls == ["ls", ("env", "demo")]


def test_reveal_env_returns_value_and_marks_missing() -> None:
    secret_value = "sk-reveal-MARKER-1234567890"
    client = StubClient(
        "running",
        [("CUSTOM_TOKEN", secret_value), ("PLAIN", "value")],
        values={"CUSTOM_TOKEN": secret_value, "PLAIN": "value"},
    )
    service = EnvironmentService(cast(SbxApi, client))

    revealed = service.reveal_env("demo", "CUSTOM_TOKEN")

    assert revealed.name == "CUSTOM_TOKEN"
    assert revealed.value == secret_value
    assert client.calls == [("inspect", "demo"), ("value", "demo", "CUSTOM_TOKEN")]

    with pytest.raises(CodeError) as missing:
        service.reveal_env("demo", "ABSENT")
    assert missing.value.body.code == "env.var_not_found"
    assert missing.value.body.params == {"name": "ABSENT"}


def test_reveal_env_does_not_wake_stopped_or_missing_sandbox() -> None:
    client = StubClient("stopped", [("CUSTOM_TOKEN", "secret")])
    service = EnvironmentService(cast(SbxApi, client))

    with pytest.raises(CodeError) as stopped:
        service.reveal_env("demo", "CUSTOM_TOKEN")
    assert stopped.value.body.code == "env.sandbox_stopped"
    assert stopped.value.body.params == {"name": "demo"}
    assert ("value", "demo", "CUSTOM_TOKEN") not in client.calls

    with pytest.raises(CodeError) as missing:
        service.reveal_env("ghost", "CUSTOM_TOKEN")
    assert missing.value.body.code == "sandbox.not_found"
    assert missing.value.body.params == {"name": "ghost"}
    assert client.calls == [("inspect", "demo"), ("inspect", "ghost")]


def test_reveal_env_demo_answers_demo_data() -> None:
    service = EnvironmentService(cast(SbxApi, FakeSbx(RecordStore(FIXTURES))))

    revealed = service.reveal_env("demo-tls", "HTTPS_PROXY")

    assert revealed.name == "HTTPS_PROXY"
    assert revealed.value == "http://gateway.docker.internal:3128"
    with pytest.raises(CodeError) as missing:
        service.reveal_env("demo-tls", "ABSENT")
    assert missing.value.body.code == "env.var_not_found"


def test_missing_sandbox_is_not_found() -> None:
    class MissingClient(StubClient):
        def list_sandboxes(self, *, on_output: object = None) -> list[SandboxSummary]:
            del on_output
            return []

    service = EnvironmentService(cast(SbxApi, MissingClient("running", [])))

    with pytest.raises(CodeError) as caught:
        service.sandbox_env("ghost")

    assert caught.value.body.code == "sandbox.not_found"
    assert caught.value.body.params == {"name": "ghost"}


class EnvHost(SandboxesCommands):
    """Хост-заглушка команды sandbox_env: заданный результат и список вызовов."""

    def __init__(self, result: ProcessResult) -> None:
        self.result = result
        self.calls: list[tuple[list[str], float | None]] = []

    def _run(
        self,
        args: Any,
        *,
        stdin: bytes | None = None,
        timeout: float | None = None,
        on_output: Any = None,
    ) -> ProcessResult:
        del stdin, on_output
        self.calls.append((list(args), timeout))
        return self.result


def test_sandbox_env_command_uses_printenv_and_parses_values() -> None:
    host = EnvHost(
        ProcessResult(
            exit_code=0,
            stdout="PLAIN=value\nDSN=host=db;port=5432\nEMPTY=\n\nNO_EQUALS\n",
            stderr="",
            duration_ms=1,
        )
    )

    entries = host.sandbox_env("demo")

    assert entries == [("PLAIN", "value"), ("DSN", "host=db;port=5432"), ("EMPTY", "")]
    assert host.calls == [(["exec", "demo", "--", "printenv"], TIMEOUT_FAST_S)]


def test_sandbox_env_error_drops_output_with_variable_values() -> None:
    secret_value = "sk-sandbox-env-MARKER-1234567890"
    host = EnvHost(
        ProcessResult(
            exit_code=125,
            stdout=f"LEAKED={secret_value}\n",
            stderr=f"error: daemon unavailable: {secret_value}",
            duration_ms=1,
        )
    )

    with pytest.raises(SbxError) as caught:
        host.sandbox_env("demo")

    assert caught.value.body.code == "sbx.command_failed"
    assert caught.value.body.params["exitCode"] == 125
    assert caught.value.body.output == ""
    assert caught.value.raw == ""
    assert secret_value not in caught.value.body.model_dump_json()
    assert "cli.daemon_unavailable.action" in caught.value.body.hints


def test_fake_sandbox_env_has_no_record(tmp_path: Path) -> None:
    fake = FakeSbx(RecordStore(tmp_path))

    with pytest.raises(SbxError) as caught:
        fake.sandbox_env("demo")

    assert caught.value.body.code == "sbx.demo_no_record"
    assert caught.value.body.params["args"] == ["exec", "demo", "--", "printenv"]
