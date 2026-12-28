"""Команды навыков агентов: аргументы, разбор, ошибки, отмена и подделка (T-3.7.1)."""

from __future__ import annotations

import json
import shutil
import threading
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import pytest

from sbx_studio.platform.processes import TIMEOUT_NORMAL_S, ProcessResult
from sbx_studio.sbx.client import SbxClient
from sbx_studio.sbx.commands.skills import (
    SKILLS_POLL_SEC,
    SkillsCommands,
    parse_skills_error,
    parse_skills_import_preview,
    parse_skills_ls,
    skills_add_args,
    skills_import_args,
    skills_import_preview_args,
    skills_ls_args,
    skills_remove_args,
    skills_update_args,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError

REPO_ROOT = Path(__file__).resolve().parents[4]
FIXTURES = REPO_ROOT / "fixtures" / "sbx"
CAPTURES = REPO_ROOT / "tools" / "checks" / "skills" / "captures"


def _capture(name: str) -> str:
    return (CAPTURES / name).read_text(encoding="utf-8")


def _fake(tmp_path: Path) -> FakeSbx:
    return FakeSbx(RecordStore(FIXTURES))


def _empty_fake(tmp_path: Path) -> FakeSbx:
    directory = tmp_path / "records"
    directory.mkdir()
    shutil.copyfile(FIXTURES / "skills-ls-empty.json", directory / "skills-ls-empty.json")
    shutil.copyfile(FIXTURES / "skills-ls.json", directory / "skills-ls.json")
    # Убираем основную запись, чтобы подделка увидела только пустое хранилище.
    (directory / "skills-ls.json").unlink()
    return FakeSbx(RecordStore(directory))


def test_skill_argument_builders() -> None:
    assert skills_ls_args() == ["skills", "ls", "--format", "json"]
    assert skills_import_preview_args() == ["skills", "import", "--dry-run"]
    assert skills_import_args(False) == ["skills", "import"]
    assert skills_import_args(True) == ["skills", "import", "--force"]
    assert skills_add_args("anthropics/skills", ["pdf", "docx"]) == [
        "skills",
        "add",
        "anthropics/skills",
        "--skill",
        "pdf",
        "--skill",
        "docx",
    ]
    assert skills_add_args("https://github.com/anthropics/skills", ["pdf"], force=True) == [
        "skills",
        "add",
        "https://github.com/anthropics/skills",
        "--skill",
        "pdf",
        "--force",
    ]
    assert skills_update_args(["pdf", "docx"]) == ["skills", "update", "pdf", "docx"]
    assert skills_update_args([]) == ["skills", "update"]
    assert skills_remove_args("pdf") == ["skills", "rm", "pdf", "--force"]
    assert SKILLS_POLL_SEC == 0.2


def test_parse_skills_ls_from_fixtures() -> None:
    filled = json.loads((FIXTURES / "skills-ls.json").read_text(encoding="utf-8"))
    empty = json.loads((FIXTURES / "skills-ls-empty.json").read_text(encoding="utf-8"))

    listing = parse_skills_ls(filled["stdout"])
    assert listing.store is not None
    assert listing.store.endswith("agent-skills")
    assert listing.skills == ["pdf"]

    none = parse_skills_ls(empty["stdout"])
    assert none.store == listing.store
    assert none.skills == []


def test_parse_skills_ls_rejects_non_object() -> None:
    with pytest.raises(SbxError) as error:
        parse_skills_ls("[]")
    assert error.value.body.code == "sbx.parse_failed"


def test_parse_skills_import_preview_from_capture() -> None:
    preview = parse_skills_import_preview(_capture("import-dry-run.txt"))

    assert preview.total == 2
    assert [(item.name, item.source) for item in preview.items] == [
        ("example-skill-a", "agents"),
        ("example-skill-b", "agents"),
    ]
    assert [item.found for item in preview.directories] == [True, False, False, False, False, False]
    assert [item.path for item in preview.directories] == [
        r"<домашний каталог>\.agents\skills",
        r"<домашний каталог>\.claude\skills",
        r"<домашний каталог>\.config\opencode\skills",
        r"<домашний каталог>\.copilot\skills",
        r"<домашний каталог>\.cursor\skills",
        r"<домашний каталог>\.factory\skills",
    ]


def test_parse_skills_import_preview_sources_and_fallback_total() -> None:
    text = "\n".join(
        [
            r"Skills directory found at C:\Users\User\.claude\skills:",
            'Would import skill "one"',
            r"No skills directory found at C:\Users\User\.agents\skills; nothing to import",
            r"Skills directory found at C:\Users\User\.config\opencode\skills:",
            'Would import skill "two"',
        ]
    )
    preview = parse_skills_import_preview(text)
    assert [(item.name, item.source) for item in preview.items] == [
        ("one", "claude"),
        ("two", "opencode"),
    ]
    assert preview.total == 2


def test_parse_skills_error_not_in_repository() -> None:
    error = parse_skills_error(_capture("add-skill-missing.txt"))
    assert error.body.code == "skills.not_in_repository"
    assert error.body.params["skill"] == "nosuch"
    available = str(error.body.params["available"])
    assert available.startswith("academy-guide, algorithmic-art")
    assert "pdf" in available


@pytest.mark.parametrize(
    "capture",
    ["add-exists-no-terminal.txt", "rm-needs-confirmation.txt"],
)
def test_parse_skills_error_confirmation_required(capture: str) -> None:
    error = parse_skills_error(_capture(capture))
    assert error.body.code == "skills.confirmation_required"
    assert error.body.hints == ["skills.hint.force"]


def test_parse_skills_error_update_unsupported_and_generic() -> None:
    error = parse_skills_error(_capture("update-not-from-repo.txt"))
    assert error.body.code == "skills.update_unsupported"
    assert error.body.params["skill"] == "nosuchskill"

    generic = parse_skills_error("error: something went wrong")
    assert generic.body.code == "sbx.command_failed"


def test_fake_list_and_mutations_in_memory(tmp_path: Path) -> None:
    fake = _fake(tmp_path)

    assert fake.list_skills().skills == ["pdf"]
    emitted: list[str] = []
    updated = fake.add_skills(
        "anthropics/skills",
        ["docx"],
        on_output=lambda _stream, line: emitted.append(line),
    )
    assert updated.skills == ["pdf", "docx"]
    assert emitted[0] == "Added skill docx"
    assert any("Added 1 skill into " in line for line in emitted)

    removed: list[str] = []
    after_remove = fake.remove_skill("pdf", on_output=lambda _s, line: removed.append(line))
    assert after_remove.skills == ["docx"]
    assert removed == ["Removed skill pdf"]

    preview = fake.preview_skills_import()
    assert preview.total == 2
    assert [item.name for item in preview.items] == ["example-skill-a", "example-skill-b"]
    imported = fake.import_skills()
    assert imported.skills == ["docx", "example-skill-a", "example-skill-b"]


def test_fake_empty_listing_and_updates(tmp_path: Path) -> None:
    fake = _empty_fake(tmp_path)
    assert fake.list_skills().skills == []

    fake.add_skills("anthropics/skills", ["pdf"])
    lines: list[str] = []
    updated = fake.update_skills(["pdf"], on_output=lambda _s, line: lines.append(line))
    assert updated.skills == ["pdf"]
    assert lines == ['Skill "pdf" is already up to date']


def test_fake_add_errors_follow_captures(tmp_path: Path) -> None:
    fake = _fake(tmp_path)

    with pytest.raises(CodeError) as existing:
        fake.add_skills("anthropics/skills", ["pdf"])
    assert existing.value.body.code == "skills.confirmation_required"
    assert existing.value.body.hints == ["skills.hint.force"]

    with pytest.raises(CodeError) as missing:
        fake.add_skills("anthropics/skills", ["nosuch"])
    assert missing.value.body.code == "skills.not_in_repository"
    assert missing.value.body.params["skill"] == "nosuch"

    with pytest.raises(CodeError) as imported:
        fake.update_skills(["pdf"])
    assert imported.value.body.code == "skills.update_unsupported"


class _ResponseHandle:
    def __init__(self, result: ProcessResult) -> None:
        self.result = result
        self.finished = True
        self.cancel_called = False

    def cancel(self) -> None:
        self.cancel_called = True

    def wait(self, timeout: float | None = None) -> ProcessResult:
        del timeout
        return self.result


class _BlockingHandle:
    def __init__(self) -> None:
        self.cancel_called = False
        self._cancelled = threading.Event()
        self.finished = False

    @property
    def cancelled(self) -> bool:
        return self._cancelled.is_set()

    def cancel(self) -> None:
        self.cancel_called = True
        self._cancelled.set()

    def wait(self, timeout: float | None = None) -> ProcessResult:
        if self._cancelled.wait(timeout):
            return ProcessResult(
                exit_code=None, stdout="", stderr="", duration_ms=1, cancelled=True
            )
        raise TimeoutError


class _Runner:
    def __init__(self, handle: Any) -> None:
        self.handle = handle
        self.starts: list[dict[str, Any]] = []

    def start(
        self,
        args: Sequence[str],
        *,
        stdin: bytes | None = None,
        timeout: float | None = None,
        env_extra: dict[str, str] | None = None,
        on_output: Any = None,
    ) -> Any:
        self.starts.append(
            {
                "args": list(args),
                "stdin": stdin,
                "timeout": timeout,
                "env_extra": env_extra,
                "on_output": on_output,
            }
        )
        return self.handle


class _Host(SkillsCommands):
    """Хост-заглушка примеси: раннер для длительных команд и ответы ``_run``."""

    def __init__(
        self,
        results: list[ProcessResult] | None = None,
        runner: Any = None,
    ) -> None:
        self.results = list(results or [])
        self.calls: list[dict[str, Any]] = []
        self._runner = runner
        self._executable = ["sbx"]
        self._env_extra = None
        self._active: dict[Any, Any] = {}
        self._active_lock = threading.Lock()

    def _run(
        self,
        args: Sequence[str],
        *,
        stdin: bytes | None = None,
        timeout: float | None = TIMEOUT_NORMAL_S,
        on_output: Any = None,
    ) -> ProcessResult:
        self.calls.append({"args": list(args), "stdin": stdin, "timeout": timeout})
        return self.results.pop(0)


def _ok(stdout: str = "") -> ProcessResult:
    return ProcessResult(exit_code=0, stdout=stdout, stderr="", duration_ms=1)


def test_client_mixin_commands_and_relisting() -> None:
    listing = (FIXTURES / "skills-ls.json").read_text(encoding="utf-8")
    host = _Host(
        results=[
            _ok(listing),
            _ok("Added skill pdf\n"),
            _ok(listing),
            _ok("Removed skill pdf\n"),
            _ok('{"store": "s", "skills": []}\n'),
        ]
    )

    host.list_skills()
    host.import_skills()
    host.remove_skill("pdf")

    assert [call["args"] for call in host.calls] == [
        skills_ls_args(),
        skills_import_args(False),
        skills_ls_args(),
        skills_remove_args("pdf"),
        skills_ls_args(),
    ]
    assert all(call["timeout"] == TIMEOUT_NORMAL_S for call in host.calls)


def test_client_mixin_parses_special_errors() -> None:
    host = _Host(
        results=[
            ProcessResult(
                exit_code=1,
                stdout="",
                stderr=_capture("add-skill-missing.txt"),
                duration_ms=1,
            )
        ]
    )
    with pytest.raises(CodeError) as error:
        host.import_skills()
    assert error.value.body.code == "skills.not_in_repository"


def test_client_mixin_generic_failure_is_command_failed() -> None:
    host = _Host(
        results=[ProcessResult(exit_code=2, stdout="", stderr="error: boom", duration_ms=1)]
    )
    with pytest.raises(SbxError) as error:
        host.import_skills()
    assert error.value.body.code == "sbx.command_failed"
    assert error.value.body.params["exitCode"] == 2


@pytest.mark.parametrize("method", ["add", "update"])
def test_cancellable_commands_abort_on_cancel(method: str) -> None:
    handle = _BlockingHandle()
    runner = _Runner(handle)
    host = _Host(runner=runner)
    cancel = threading.Event()
    timer = threading.Timer(0.05, cancel.set)
    timer.start()
    try:
        with pytest.raises(SbxError) as error:
            if method == "add":
                host.add_skills("anthropics/skills", ["pdf"], cancel=cancel)
            else:
                host.update_skills(["pdf"], cancel=cancel)
    finally:
        timer.cancel()
        timer.join(timeout=1.0)

    assert error.value.body.code == "sbx.cancelled"
    assert runner.starts and runner.starts[0]["timeout"] is None
    assert handle.cancel_called is True
    args = runner.starts[0]["args"]
    if method == "add":
        assert args == ["sbx", *skills_add_args("anthropics/skills", ["pdf"])]
    else:
        assert args == ["sbx", *skills_update_args(["pdf"])]


def test_add_and_update_run_without_timeout_and_relist_after() -> None:
    listing = json.loads((FIXTURES / "skills-ls.json").read_text(encoding="utf-8"))["stdout"]
    for method in ("add", "update"):
        handle = _ResponseHandle(_ok("done\n"))
        runner = _Runner(handle)
        host = _Host(results=[_ok(listing)], runner=runner)
        if method == "add":
            result = host.add_skills("anthropics/skills", ["pdf"], force=True)
        else:
            result = host.update_skills(["pdf"])
        assert result.skills == ["pdf"]
        assert runner.starts[0]["timeout"] is None
        assert host.calls == [
            {"args": skills_ls_args(), "stdin": None, "timeout": TIMEOUT_NORMAL_S}
        ]


def test_client_exposes_skills_methods() -> None:
    for method in (
        "list_skills",
        "preview_skills_import",
        "import_skills",
        "add_skills",
        "update_skills",
        "remove_skill",
    ):
        assert callable(getattr(SbxClient, method))
