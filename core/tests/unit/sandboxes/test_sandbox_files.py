"""Файлы песочницы и журнал агента: путь, разбор ``find``, модели и служба (FR-SBX-06)."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import cast

import pytest

from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.sandboxes.files import (
    AGENT_LOG_PATH,
    DEFAULT_LOG_LINES,
    MAX_LOG_LINES,
    MAX_PATH_LENGTH,
    AgentLog,
    SandboxDirEntry,
    listing_error,
    normalize_sandbox_path,
    parent_path,
    parse_dir_listing,
)
from sbx_studio.sandboxes.service import SandboxService
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.sandboxes import SandboxCommandResult
from sbx_studio.sbx.models import SandboxInfo
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

FIND_HEADER = "d\t4096\t1797477065.9357274000\t\t\n"


@pytest.mark.parametrize(
    ("path", "expected"),
    [
        ("/", "/"),
        ("/home/agent", "/home/agent"),
        ("/home/agent/", "/home/agent"),
        ("/home//agent//", "/home/agent"),
        ("/home/agent/../workspace/.", "/home/workspace"),
        ("/home/agent/../../..", "/"),
    ],
)
def test_normalize_sandbox_path_returns_normalized_absolute(path: str, expected: str) -> None:
    assert normalize_sandbox_path(path) == expected


def test_normalize_sandbox_path_empty_is_root() -> None:
    assert normalize_sandbox_path("") == "/"


def test_normalize_sandbox_path_rejects_relative() -> None:
    with pytest.raises(CodeError) as error:
        normalize_sandbox_path("home/agent")
    assert error.value.body.code == "sandbox.files.path_invalid"
    assert error.value.body.params == {"path": "home/agent", "reason": "relative"}


def test_normalize_sandbox_path_rejects_too_long() -> None:
    path = "/" + "a" * MAX_PATH_LENGTH
    with pytest.raises(CodeError) as error:
        normalize_sandbox_path(path)
    assert error.value.body.code == "sandbox.files.path_invalid"
    assert error.value.body.params == {"path": path, "reason": "length"}
    # Ровно предельная длина допустима.
    assert normalize_sandbox_path("/" + "a" * (MAX_PATH_LENGTH - 1)) == path[:-1]


@pytest.mark.parametrize(
    "path",
    ["/home/\x00agent", "/home/\tagent", "/home/agent\n", "/home/\x1f", "/home/\x7f"],
)
def test_normalize_sandbox_path_rejects_control_characters(path: str) -> None:
    with pytest.raises(CodeError) as error:
        normalize_sandbox_path(path)
    assert error.value.body.code == "sandbox.files.path_invalid"
    assert error.value.body.params == {"path": path, "reason": "characters"}


@pytest.mark.parametrize(
    ("path", "expected"),
    [
        ("/", None),
        ("/home", "/"),
        ("/home/agent", "/home"),
    ],
)
def test_parent_path(path: str, expected: str | None) -> None:
    assert parent_path(path) == expected


def test_parse_dir_listing_from_find_output() -> None:
    stdout = (
        FIND_HEADER
        + "d\t4096\t1797477065.9357274000\t\tвнутрь\n"
        + "f\t6\t1797477066.2357274000\t\tфайл.txt\n"
        + "l\t13\t1797477066.2397274000\t/etc/hostname\tссылка\n"
    )

    assert parse_dir_listing("/home/agent", stdout) == [
        SandboxDirEntry(
            name="внутрь",
            kind="dir",
            size=None,
            modified_at=1797477065.9357274,
        ),
        SandboxDirEntry(
            name="ссылка",
            kind="link",
            size=None,
            modified_at=1797477066.2397274,
            target="/etc/hostname",
        ),
        SandboxDirEntry(
            name="файл.txt",
            kind="file",
            size=6,
            modified_at=1797477066.2357274,
        ),
    ]


def test_parse_dir_listing_rejects_file_as_path() -> None:
    stdout = "f\t1150\t1797477065.0000000000\t\tAGENTS.md\n"
    with pytest.raises(CodeError) as error:
        parse_dir_listing("/home/agent/AGENTS.md", stdout)
    assert error.value.body.code == "sandbox.files.not_dir"
    assert error.value.body.params == {"path": "/home/agent/AGENTS.md"}


def test_parse_dir_listing_sorts_dirs_first_then_names_case_insensitive() -> None:
    stdout = (
        FIND_HEADER
        + "f\t1\t100.0000000000\t\tb.txt\n"
        + "d\t4096\t100.0000000000\t\tZdir\n"
        + "f\t1\t100.0000000000\t\tA.txt\n"
        + "d\t4096\t100.0000000000\t\tadir\n"
        + "l\t3\t100.0000000000\t/a\tLink\n"
        + "f\t1\t100.0000000000\t\tC.txt\n"
    )

    entries = parse_dir_listing("/home/agent", stdout)

    assert [entry.name for entry in entries] == [
        "adir",
        "Zdir",
        "A.txt",
        "b.txt",
        "C.txt",
        "Link",
    ]


def test_parse_dir_listing_skips_empty_lines_and_keeps_tabs_in_name() -> None:
    stdout = "\n" + FIND_HEADER + "\n" + "f\t7\t100.0000000000\t\tимя\tс табом\n" + "\n"

    entries = parse_dir_listing("/home/agent", stdout)

    assert entries == [
        SandboxDirEntry(
            name="имя\tс табом",
            kind="file",
            size=7,
            modified_at=100.0,
        )
    ]


def test_parse_dir_listing_maps_unknown_kind_to_other() -> None:
    stdout = FIND_HEADER + "p\t0\t100.0000000000\t\tканал\n"
    entries = parse_dir_listing("/home/agent", stdout)
    assert entries == [SandboxDirEntry(name="канал", kind="other", size=0, modified_at=100.0)]


@pytest.mark.parametrize(
    ("stderr", "code"),
    [
        (
            "find: '/home/agent/нет-такого': No such file or directory\n",
            "sandbox.files.not_found",
        ),
        ("find: '/root': Permission denied\n", "sandbox.files.permission_denied"),
        (
            "find: '/home/agent/AGENTS.md/x': Not a directory\n",
            "sandbox.files.not_dir",
        ),
        ("find: '/home/agent': Input/output error\n", "sbx.command_failed"),
    ],
)
def test_listing_error_maps_find_messages(stderr: str, code: str) -> None:
    error = listing_error("/home/agent/нет-такого", stderr)
    assert error.body.code == code
    assert error.body.params == {"path": "/home/agent/нет-такого"}
    assert error.body.technical == stderr.strip()


class _FilesClient:
    """Заглушка клиента: ``inspect``, ``list_dir`` и ``read_file_tail``."""

    def __init__(self, *, state: str = "running") -> None:
        self.state = state
        self.inspect_error: Exception | None = None
        self.list_dir_result = SandboxCommandResult(exit_code=0, stdout="", stderr="")
        self.tail_result = SandboxCommandResult(exit_code=0, stdout="", stderr="")
        self.calls: list[tuple[object, ...]] = []

    def inspect(self, name: str, *, on_output: object = None) -> SandboxInfo:
        del on_output
        self.calls.append(("inspect", name))
        if self.inspect_error is not None:
            raise self.inspect_error
        return SandboxInfo(name=name, agent="shell", state=self.state)

    def list_dir(
        self, sandbox: str, path: str, *, on_output: object = None
    ) -> SandboxCommandResult:
        del on_output
        self.calls.append(("list_dir", sandbox, path))
        return self.list_dir_result

    def read_file_tail(
        self, sandbox: str, path: str, limit: int, *, on_output: object = None
    ) -> SandboxCommandResult:
        del on_output
        self.calls.append(("read_file_tail", sandbox, path, limit))
        return self.tail_result


def _service(tmp_path: Path, client: _FilesClient | None) -> SandboxService:
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
    )
    return SandboxService(
        cast(SbxApi, client) if client is not None else None,
        engine,
        SettingsStore(tmp_path / "settings.json"),
    )


def test_service_list_dir_for_running_sandbox(tmp_path: Path) -> None:
    client = _FilesClient()
    client.list_dir_result = SandboxCommandResult(
        exit_code=0,
        stdout=(
            FIND_HEADER
            + "d\t4096\t1797477065.0000000000\t\tworkspace\n"
            + "f\t6\t1797477066.0000000000\t\tфайл.txt\n"
        ),
        stderr="",
    )
    service = _service(tmp_path, client)

    listing = service.list_dir("demo", "/home/agent/")

    assert listing.sandbox == "demo"
    assert listing.path == "/home/agent"
    assert listing.parent == "/home"
    assert [entry.name for entry in listing.entries] == ["workspace", "файл.txt"]
    assert client.calls == [("inspect", "demo"), ("list_dir", "demo", "/home/agent")]


def test_service_list_dir_empty_path_is_root_without_parent(tmp_path: Path) -> None:
    client = _FilesClient()
    client.list_dir_result = SandboxCommandResult(exit_code=0, stdout=FIND_HEADER, stderr="")
    service = _service(tmp_path, client)

    listing = service.list_dir("demo", "")

    assert listing.path == "/"
    assert listing.parent is None
    assert listing.entries == []
    assert client.calls[-1] == ("list_dir", "demo", "/")


def test_service_list_dir_stopped_sandbox_does_not_call_cli(tmp_path: Path) -> None:
    client = _FilesClient(state="stopped")
    service = _service(tmp_path, client)

    with pytest.raises(CodeError) as error:
        service.list_dir("demo", "/")

    assert error.value.body.code == "sandbox.not_running"
    assert error.value.body.params == {"name": "demo", "state": "stopped"}
    assert error.value.body.hints == ["sandbox.hint.start_first"]
    assert client.calls == [("inspect", "demo")]


def test_service_list_dir_unknown_path_is_not_found(tmp_path: Path) -> None:
    client = _FilesClient()
    stderr = "find: '/home/agent/нет-такого': No such file or directory\n"
    client.list_dir_result = SandboxCommandResult(exit_code=1, stdout="", stderr=stderr)
    service = _service(tmp_path, client)

    with pytest.raises(CodeError) as error:
        service.list_dir("demo", "/home/agent/нет-такого")

    assert error.value.body.code == "sandbox.files.not_found"
    assert error.value.body.params == {"path": "/home/agent/нет-такого"}
    assert error.value.body.technical == stderr.strip()


def test_service_list_dir_passes_inspect_error(tmp_path: Path) -> None:
    client = _FilesClient()
    failure = SbxError("sbx.command_failed", {"args": ["inspect", "ghost"]}, "inspect failed")
    client.inspect_error = failure
    service = _service(tmp_path, client)

    with pytest.raises(SbxError) as error:
        service.list_dir("ghost", "/")

    assert error.value is failure


def test_service_agent_log_returns_lines(tmp_path: Path) -> None:
    client = _FilesClient()
    client.tail_result = SandboxCommandResult(exit_code=0, stdout="line 1\nline 2\n", stderr="")
    service = _service(tmp_path, client)

    log = service.agent_log("demo")

    assert log == AgentLog(
        sandbox="demo",
        path=AGENT_LOG_PATH,
        exists=True,
        lines=["line 1", "line 2"],
    )
    assert client.calls == [
        ("inspect", "demo"),
        ("read_file_tail", "demo", AGENT_LOG_PATH, DEFAULT_LOG_LINES),
    ]


def test_service_agent_log_clamps_limit(tmp_path: Path) -> None:
    client = _FilesClient()
    service = _service(tmp_path, client)

    service.agent_log("demo", 0)
    service.agent_log("demo", MAX_LOG_LINES + 1000)

    tail_calls = [call for call in client.calls if call[0] == "read_file_tail"]
    assert tail_calls == [
        ("read_file_tail", "demo", AGENT_LOG_PATH, 1),
        ("read_file_tail", "demo", AGENT_LOG_PATH, MAX_LOG_LINES),
    ]


def test_service_agent_log_missing_file(tmp_path: Path) -> None:
    client = _FilesClient()
    client.tail_result = SandboxCommandResult(
        exit_code=1,
        stdout="",
        stderr=f"tail: cannot open '{AGENT_LOG_PATH}' for reading: No such file or directory\n",
    )
    service = _service(tmp_path, client)

    log = service.agent_log("demo")

    assert log == AgentLog(sandbox="demo", path=AGENT_LOG_PATH, exists=False, lines=[])


def test_service_agent_log_other_error_fails(tmp_path: Path) -> None:
    client = _FilesClient()
    stderr = f"tail: cannot open '{AGENT_LOG_PATH}' for reading: Permission denied\n"
    client.tail_result = SandboxCommandResult(exit_code=1, stdout="", stderr=stderr)
    service = _service(tmp_path, client)

    with pytest.raises(CodeError) as error:
        service.agent_log("demo")

    assert error.value.body.code == "sandbox.agent_log.failed"
    assert error.value.body.technical == stderr.strip()


def test_service_agent_log_stopped_sandbox_does_not_call_cli(tmp_path: Path) -> None:
    client = _FilesClient(state="stopped")
    service = _service(tmp_path, client)

    with pytest.raises(CodeError) as error:
        service.agent_log("demo")

    assert error.value.body.code == "sandbox.not_running"
    assert client.calls == [("inspect", "demo")]


def test_service_files_without_client(tmp_path: Path) -> None:
    service = _service(tmp_path, None)
    actions: list[Callable[[], object]] = [
        lambda: service.list_dir("demo", "/"),
        lambda: service.agent_log("demo"),
    ]
    for action in actions:
        with pytest.raises(CodeError) as error:
            action()
        assert error.value.body.code == "system.no_sbx"
