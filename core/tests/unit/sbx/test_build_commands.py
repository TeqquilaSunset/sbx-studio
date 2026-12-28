"""Команды конвейера сборки: аргументы, разбор, BuildFake и ensure_ok."""

from __future__ import annotations

import itertools
import re
import threading
import time
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio.platform.processes import (
    TIMEOUT_LONG_S,
    TIMEOUT_NORMAL_S,
    OutputCallback,
    ProcessResult,
)
from sbx_studio.sbx.commands import build as build_commands
from sbx_studio.sbx.commands._results import command_params, ensure_ok
from sbx_studio.sbx.commands.build import (
    CREATE_TIMEOUT_S,
    BuildCommands,
    BuildOutcome,
    build_kit_args,
    create_from_template_args,
    kit_tag_from_output,
    parse_check_results,
    remove_sandbox_args,
    run_checks_args,
    stop_sandbox_args,
    template_load_args,
    template_reference_from_output,
    template_remove_args,
    template_save_args,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import SbxError


def _fake(tmp_path: Path, **kwargs: Any) -> FakeSbx:
    return FakeSbx(RecordStore(tmp_path), **kwargs)


def test_arg_builders_are_stable() -> None:
    assert build_kit_args("sbx-build", "/kit/dir") == ["create", "--name", "sbx-build", "/kit/dir"]
    assert run_checks_args("sbx-build") == [
        "exec",
        "sbx-build",
        "--",
        "env",
        "-u",
        "BASH_ENV",
        "bash",
        "-s",
    ]
    assert stop_sandbox_args("sbx-build") == ["stop", "sbx-build"]
    assert remove_sandbox_args("sbx-build") == ["rm", "sbx-build", "--force"]
    assert template_save_args("sbx-build", "demo:1.0.0") == [
        "template",
        "save",
        "sbx-build",
        "demo:1.0.0",
    ]
    assert template_save_args("sbx-build", "demo:1.0.0", "out.tar") == [
        "template",
        "save",
        "sbx-build",
        "demo:1.0.0",
        "--output",
        "out.tar",
    ]
    assert template_load_args("out.tar") == ["template", "load", "out.tar"]
    assert create_from_template_args("sbx-export", "docker.io/library/demo:1.0.0") == [
        "create",
        "--name",
        "sbx-export",
        "--template",
        "docker.io/library/demo:1.0.0",
        "--pull",
        "never",
        "shell",
    ]
    assert create_from_template_args(
        "sbx-export", "nexus.corp.local:8443/sbx/demo:1.0.0", template_pull="always"
    ) == [
        "create",
        "--name",
        "sbx-export",
        "--template",
        "nexus.corp.local:8443/sbx/demo:1.0.0",
        "--pull",
        "always",
        "shell",
    ]
    assert template_remove_args("docker.io/library/demo:1.0.0") == [
        "template",
        "rm",
        "--force",
        "docker.io/library/demo:1.0.0",
    ]
    assert CREATE_TIMEOUT_S == 600.0


def test_parse_check_results_handles_detail_and_noise() -> None:
    text = "\n".join(
        [
            "starting checks",
            "check-result opencode-version pass opencode v2.5.1",
            "",
            "check-result dotnet-version pass 10.0.405",
            "check-result group.github skip no probe",
            "check-result no-detail fail",
            "there is no check-result here",
            "check-result cert.corp-ca pass parseable with spaces",
        ]
    )
    results = parse_check_results(text)

    assert [(item.id, item.status, item.detail) for item in results] == [
        ("opencode-version", "pass", "opencode v2.5.1"),
        ("dotnet-version", "pass", "10.0.405"),
        ("group.github", "skip", "no probe"),
        ("no-detail", "fail", ""),
        ("cert.corp-ca", "pass", "parseable with spaces"),
    ]


def test_kit_tag_from_output_takes_first_match() -> None:
    text = "noise\nbuilt sbx-kit-src:kit-123abc and sbx-kit-src:kit-ffff\n"
    assert kit_tag_from_output(text) == "kit-123abc"
    assert kit_tag_from_output("no kit tag here") is None


def test_template_reference_from_output() -> None:
    assert (
        template_reference_from_output("Saved template docker.io/library/demo:1.0.0\n")
        == "docker.io/library/demo:1.0.0"
    )
    assert template_reference_from_output("something else") is None


def test_ensure_ok_maps_outcomes_to_errors() -> None:
    args = ["stop", "demo"]

    cancelled = ProcessResult(exit_code=None, stdout="", stderr="", duration_ms=1, cancelled=True)
    with pytest.raises(SbxError) as exc:
        ensure_ok(cancelled, args, "stop")
    assert exc.value.body.code == "sbx.cancelled"
    assert exc.value.body.params["args"] == args

    timed_out = ProcessResult(exit_code=None, stdout="", stderr="", duration_ms=1, timed_out=True)
    with pytest.raises(SbxError) as exc:
        ensure_ok(timed_out, args, "stop")
    assert exc.value.body.code == "sbx.timeout"

    failed = ProcessResult(
        exit_code=125,
        stdout="partial",
        stderr="error: boom",
        duration_ms=1,
    )
    with pytest.raises(SbxError) as exc:
        ensure_ok(failed, args, "stop")
    assert exc.value.body.code == "sbx.command_failed"
    assert exc.value.body.params == command_params(args, 125)
    assert exc.value.exit_code == 125
    assert "error: boom" in exc.value.raw

    ok = ProcessResult(exit_code=0, stdout="", stderr="", duration_ms=1)
    ensure_ok(ok, args, "stop")


def test_ensure_ok_timeout_names_limit_and_extra_hints() -> None:
    args = ["template", "save", "demo", "demo:1.0.0"]
    timed_out = ProcessResult(exit_code=None, stdout="", stderr="", duration_ms=1, timed_out=True)

    with pytest.raises(SbxError) as exc:
        ensure_ok(
            timed_out,
            args,
            "template save",
            timeout_seconds=180.0,
            timeout_hints=["build.template_save_timeout"],
        )

    body = exc.value.body
    assert body.code == "sbx.timeout"
    assert body.params == {"args": args, "timeoutSeconds": 180}
    assert isinstance(body.params["timeoutSeconds"], int)
    assert body.hints == ["cli.sbx_timeout.action", "build.template_save_timeout"]


class _TemplateSaveHost(BuildCommands):
    """Хост-заглушка примеси команд сборки: возвращает заданный исход вызова."""

    def __init__(self, result: ProcessResult) -> None:
        self.result = result
        self.calls: list[tuple[list[str], float | None]] = []

    def _run(
        self,
        args: Sequence[str],
        *,
        stdin: bytes | None = None,
        timeout: float | None = TIMEOUT_NORMAL_S,
        on_output: OutputCallback | None = None,
    ) -> ProcessResult:
        del stdin, on_output
        self.calls.append((list(args), timeout))
        return self.result


def test_template_save_timeout_names_limit_and_hint() -> None:
    host = _TemplateSaveHost(
        ProcessResult(exit_code=None, stdout="", stderr="", duration_ms=1, timed_out=True)
    )

    with pytest.raises(SbxError) as exc:
        host.template_save("sbx-demo", "demo:1.0.0")

    body = exc.value.body
    assert host.calls == [(["template", "save", "sbx-demo", "demo:1.0.0"], TIMEOUT_LONG_S)]
    assert body.code == "sbx.timeout"
    assert body.params == {
        "args": ["template", "save", "sbx-demo", "demo:1.0.0"],
        "timeoutSeconds": 900,
    }
    assert "build.template_save_timeout" in body.hints
    assert "cli.sbx_timeout.action" in body.hints


class _QuietHandle:
    """Дескриптор процесса-заглушки: ждёт без вывода заданное время."""

    def __init__(self, duration: float, on_output: OutputCallback | None) -> None:
        self._end = time.monotonic() + duration
        self._on_output = on_output
        self.cancelled = False

    def cancel(self) -> None:
        self.cancelled = True

    def wait(self, timeout: float | None = None) -> ProcessResult:
        remaining = self._end - time.monotonic()
        if remaining <= 0:
            return ProcessResult(exit_code=0, stdout="", stderr="", duration_ms=1)
        time.sleep(min(timeout if timeout is not None else remaining, remaining))
        if time.monotonic() >= self._end:
            return ProcessResult(exit_code=0, stdout="", stderr="", duration_ms=1)
        raise TimeoutError


class _ChattyHandle:
    """Дескриптор процесса-заглушки: отдаёт строки вывода по одной за такт."""

    def __init__(self, lines: list[str], on_output: OutputCallback | None) -> None:
        self._lines = lines
        self._on_output = on_output
        self._index = 0
        self.cancelled = False

    def cancel(self) -> None:
        self.cancelled = True

    def wait(self, timeout: float | None = None) -> ProcessResult:
        time.sleep(min(timeout if timeout is not None else 0.005, 0.005))
        if self._index < len(self._lines):
            if self._on_output is not None:
                self._on_output("stdout", self._lines[self._index])
            self._index += 1
            raise TimeoutError
        return ProcessResult(exit_code=0, stdout="", stderr="", duration_ms=1)


class _BuildRunnerStub:
    """Бегунок-заглушка: один процесс за вызов, поведение задаёт фабрика."""

    def __init__(self, make_handle: Callable[[OutputCallback | None], Any]) -> None:
        self._make_handle = make_handle
        self.handle: Any = None
        self.starts: list[dict[str, Any]] = []

    def start(
        self,
        args: Sequence[str],
        *,
        timeout: float | None = None,
        env_extra: dict[str, str] | None = None,
        on_output: OutputCallback | None = None,
    ) -> Any:
        self.starts.append(
            {"args": list(args), "timeout": timeout, "env_extra": env_extra, "on_output": on_output}
        )
        self.handle = self._make_handle(on_output)
        return self.handle


class _BuildHost(BuildCommands):
    """Хост-заглушка примеси команд сборки с подставным бегунком."""

    def __init__(self, runner: _BuildRunnerStub) -> None:
        self._executable = ["sbx"]
        self._env_extra = None
        self._active: dict[Any, Any] = {}
        self._active_lock = threading.Lock()
        self._runner = cast(Any, runner)


def test_build_kit_idle_watch_warns_with_interval(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setattr(build_commands, "BUILD_POLL_SEC", 0.005)
    monkeypatch.setattr(build_commands, "BUILD_IDLE_WARN_S", 0.04)
    runner = _BuildRunnerStub(lambda on_output: _QuietHandle(0.25, on_output))
    host = _BuildHost(runner)
    lines: list[tuple[str, str]] = []
    moments: list[float] = []

    def on_output(stream: str, line: str) -> None:
        lines.append((stream, line))
        if line.startswith("no build output"):
            moments.append(time.monotonic())

    with caplog.at_level("WARNING", logger="sbx_studio.sbx.commands.build"):
        outcome = host.build_kit("sbx-demo", "/kit", on_output=on_output)

    assert outcome == BuildOutcome(kit_tag=None)
    warnings = [(stream, line) for stream, line in lines if line.startswith("no build output")]
    assert len(warnings) >= 3
    assert all(stream == "stderr" for stream, _ in warnings)
    assert all(re.fullmatch(r"no build output for \d+ s", line) for _, line in warnings)
    assert all(later - earlier >= 0.03 for earlier, later in itertools.pairwise(moments))
    assert runner.starts[0]["timeout"] is None
    assert runner.handle.cancelled is False
    assert any("no build output for" in record.getMessage() for record in caplog.records)


def test_build_kit_with_output_has_no_idle_warnings(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(build_commands, "BUILD_POLL_SEC", 0.005)
    monkeypatch.setattr(build_commands, "BUILD_IDLE_WARN_S", 1.0)
    outputs = [f"step {index}" for index in range(10)]
    runner = _BuildRunnerStub(lambda on_output: _ChattyHandle(outputs, on_output))
    host = _BuildHost(runner)
    lines: list[tuple[str, str]] = []

    outcome = host.build_kit(
        "sbx-demo", "/kit", on_output=lambda stream, line: lines.append((stream, line))
    )

    assert outcome == BuildOutcome(kit_tag=None)
    assert [line for _, line in lines] == outputs
    assert all("no build output" not in line for _, line in lines)
    assert runner.handle.cancelled is False


def test_build_fake_emits_lines_and_returns_demo_tag(tmp_path: Path) -> None:
    sleeps: list[float] = []
    lines: list[tuple[str, str]] = []
    fake = _fake(tmp_path, sleep=sleeps.append)

    outcome = fake.build_kit(
        "sbx-demo", "/secret/kit", on_output=lambda stream, line: lines.append((stream, line))
    )

    assert outcome == BuildOutcome(kit_tag="kit-demo0000demo")
    assert [line for _, line in lines] == [
        "KITS building…",
        "✓ assembled kit image ready (cached)",
        "Created sandbox sbx-demo",
    ]
    assert all(stream == "stdout" for stream, _ in lines)
    assert sleeps and all(delay == 0.2 for delay in sleeps)
    assert round(sum(sleeps), 6) == 6.0


def test_build_fake_cancel_raises_cancelled(tmp_path: Path) -> None:
    lines: list[tuple[str, str]] = []
    fake = _fake(tmp_path, sleep=lambda _: None)
    cancel = threading.Event()
    cancel.set()

    with pytest.raises(SbxError) as exc:
        fake.build_kit(
            "sbx-demo",
            "/kit",
            on_output=lambda stream, line: lines.append((stream, line)),
            cancel=cancel,
        )
    assert exc.value.body.code == "sbx.cancelled"
    assert lines == [("stdout", "KITS building…")]


def test_build_fake_checks_eleven_lines(tmp_path: Path) -> None:
    sleeps: list[float] = []
    lines: list[tuple[str, str]] = []
    fake = _fake(tmp_path, sleep=sleeps.append)

    results = fake.run_checks(
        "sbx-demo", "script", on_output=lambda stream, line: lines.append((stream, line))
    )

    assert len(results) == 11
    assert len(lines) == 11
    assert len(sleeps) == 11
    assert all(delay == 0.15 for delay in sleeps)
    assert results[0].id == "opencode-version"
    assert results[0].detail == "opencode v2.5.1"
    assert results[-1].status == "pass"
    passed = sum(1 for item in results if item.status == "pass")
    failed = sum(1 for item in results if item.status == "fail")
    skipped = sum(1 for item in results if item.status == "skip")
    assert (passed, failed, skipped) == (8, 0, 3)


def test_build_fake_commands_noop_and_template(tmp_path: Path) -> None:
    fake = _fake(tmp_path, sleep=lambda _: None)

    fake.stop_sandbox("sbx-demo")
    fake.remove_sandbox("sbx-demo")
    fake.template_load("template.tar")
    assert fake.template_save("sbx-demo", "demo:1.0.0") == "docker.io/library/demo:1.0.0"


def test_build_fake_rejects_create_from_template_and_template_remove(tmp_path: Path) -> None:
    fake = _fake(tmp_path, sleep=lambda _: None)

    with pytest.raises(SbxError) as create_error:
        fake.create_from_template("sbx-export", "docker.io/library/demo:1.0.0")
    assert create_error.value.body.code == "sbx.demo_no_record"
    assert create_error.value.body.params["args"] == create_from_template_args(
        "sbx-export", "docker.io/library/demo:1.0.0"
    )

    with pytest.raises(SbxError) as remove_error:
        fake.template_remove("docker.io/library/demo:1.0.0")
    assert remove_error.value.body.code == "sbx.demo_no_record"
    assert remove_error.value.body.params["args"] == template_remove_args(
        "docker.io/library/demo:1.0.0"
    )
