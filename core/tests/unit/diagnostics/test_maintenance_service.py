"""Служба обслуживания `sbx` (T-3.6.5, T-3.6.8, T-3.6.6): три операции и шаг refresh.

Поддельный клиент запоминает вызовы и умеет менять состояние (выход снимает
вход, обновление поднимает демон, сброс останавливает) — как настоящий CLI.
Время ожидания и такты передаются службе, чтобы тесты не ждали полные 60 секунд.
"""

from __future__ import annotations

import asyncio
import threading
from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio.diagnostics.daemon import DaemonService
from sbx_studio.diagnostics.health import HealthDeps, HealthService
from sbx_studio.diagnostics.maintenance import MaintenanceService
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.onboarding.state import parse_state
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.diagnostics import DaemonStatus
from sbx_studio.sbx.models import (
    ClientVersion,
    DiagnoseCheck,
    DiagnoseReport,
    ServerVersion,
    VersionInfo,
)
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

FAST_TIMING = {
    "wait_sec": 0.4,
    "wait_slice_sec": 0.05,
    "stop_verify_sec": 0.4,
}


class _StubClient:
    """Заглушка SbxApi: вход, версии и диагностика меняются в памяти."""

    def __init__(
        self,
        *,
        daemon_state: str = "running",
        authenticated: bool = True,
        auth_check_present: bool = True,
        logout_error: SbxError | None = None,
        update_error: SbxError | None = None,
        reset_error: SbxError | None = None,
        diagnose_gate: threading.Event | None = None,
        daemon_status_gate: threading.Event | None = None,
    ) -> None:
        self.daemon_state = daemon_state
        self.authenticated = authenticated
        self.auth_check_present = auth_check_present
        self.logout_error = logout_error
        self.update_error = update_error
        self.reset_error = reset_error
        self.diagnose_gate = diagnose_gate
        self.daemon_status_gate = daemon_status_gate
        self.calls: list[list[str]] = []

    def version(self, *, on_output: Any = None) -> VersionInfo:
        return VersionInfo(
            client=ClientVersion(version="v0.57.0"),
            server=ServerVersion(state=self.daemon_state, version="v0.57.0"),
        )

    def daemon_status(self, *, on_output: Any = None) -> DaemonStatus:
        if self.daemon_status_gate is not None:
            self.daemon_status_gate.wait(timeout=5)
        return DaemonStatus(raw=f"Status:  ● {self.daemon_state}", state=self.daemon_state)

    def diagnose(self, *, on_output: Any = None) -> DiagnoseReport:
        if self.diagnose_gate is not None:
            self.diagnose_gate.wait(timeout=5)
        if not self.auth_check_present:
            return DiagnoseReport(checks=[])
        check = DiagnoseCheck(
            id="authentication",
            status="pass" if self.authenticated else "fail",
            message="Signed in" if self.authenticated else "Not signed in",
        )
        return DiagnoseReport(checks=[check])

    def logout(self, *, on_output: Any = None) -> str:
        self.calls.append(["logout", "--yes"])
        if self.logout_error is not None:
            raise self.logout_error
        self.authenticated = False
        return "Signed out"

    def update(self, *, on_output: Any = None) -> str:
        self.calls.append(["update", "--yes"])
        if self.update_error is not None:
            raise self.update_error
        self.daemon_state = "running"
        return "Updated to v0.58.0; daemon restarted"

    def reset(self, *, preserve_secrets: bool = False, on_output: Any = None) -> str:
        args = ["reset", "--force"] + (["--preserve-secrets"] if preserve_secrets else [])
        self.calls.append(args)
        if self.reset_error is not None:
            raise self.reset_error
        self.daemon_state = "stopped"
        self.authenticated = False
        return "Reset complete"

    def cancel_active(self) -> int:
        return 0


class _StubDaemon:
    """Служба демона-заглушка: запоминает поданные действия."""

    def __init__(self) -> None:
        self.submitted: list[str] = []

    def submit(self, action: str) -> Any:
        self.submitted.append(action)
        return object()


class _CountingHealth(HealthService):
    """Служба здоровья со счётчиком сбросов кеша."""

    def __init__(self, deps: HealthDeps) -> None:
        super().__init__(deps)
        self.invalidated = 0

    def invalidate(self) -> None:
        self.invalidated += 1
        super().invalidate()


class _StubCapabilities:
    """Выявление возможностей-заглушка со счётчиком переснятий."""

    def __init__(self) -> None:
        self.forced = 0

    def discover(self, *, force: bool = False) -> Any:
        if force:
            self.forced += 1
        return object()


def _command_failed(what: str, exit_code: int = 3, raw: str = "boom happened") -> SbxError:
    return SbxError(
        "sbx.command_failed",
        {"args": [what], "exitCode": exit_code},
        f"{what}: sbx exited with code {exit_code}",
        raw=raw,
        exit_code=exit_code,
    )


class _Harness:
    """Оснастка: служба, двигатель, здоровье, демон, возможности, события, вход."""

    def __init__(
        self,
        tmp_path: Path,
        client: _StubClient | None,
        *,
        demo: bool = False,
        capabilities: _StubCapabilities | None = None,
    ) -> None:
        scrubber = SecretScrubber()
        self.settings = SettingsStore(tmp_path / "data" / "settings.json")
        self.engine = OperationEngine(
            EventBus(),
            OperationLogs(tmp_path / "data"),
            OperationHistory(tmp_path / "data"),
            scrubber,
        )
        self.health = _CountingHealth(
            HealthDeps(
                library=LibraryService(self.settings),
                data_dir=tmp_path / "data",
                client=cast(SbxApi | None, client),
                disk_usage=lambda _path: (100, 10, 50 * 1024**3),
                which=lambda _name: None,
            )
        )
        self.daemon = _StubDaemon()
        self.capabilities = capabilities
        self.published: list[tuple[str, dict[str, Any]]] = []
        self.login_reset_calls = 0

        def publish(topic: str, data: dict[str, Any]) -> object:
            self.published.append((topic, dict(data)))
            return None

        def login_reset() -> None:
            self.login_reset_calls += 1

        self.service = MaintenanceService(
            client=cast(SbxApi | None, client),
            engine=self.engine,
            health=self.health,
            settings=self.settings,
            daemon=cast(DaemonService, self.daemon),
            capabilities=cast(Any, capabilities),
            publish=publish,
            login_reset=login_reset,
            demo=demo,
            **FAST_TIMING,
        )

    def mark_steps(self, *steps: str) -> None:
        """Отмечает шаги мастера выполненными — как после пройденного мастера."""

        def mutate(data: Any) -> None:
            state = parse_state(data.onboarding)
            for step in steps:
                state.steps[step].status = "done"
                state.steps[step].at = "2026-12-19T00:00:00Z"
            data.onboarding = {
                "started": True,
                "completed": True,
                "completedAt": "2026-12-19T00:00:00Z",
                "steps": {
                    name: {"status": item.status, "at": item.at}
                    for name, item in state.steps.items()
                },
            }

        self.settings.update(mutate)

    async def done(self, operation: Any) -> Any:
        return await self.engine.wait_terminal(operation.id, timeout=10.0)

    async def wait_uncancellable(self, operation: Any) -> None:
        """Ждёт точку невозврата: операция идёт, но уже не отменяется."""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + 5.0
        while operation.cancellable and loop.time() < deadline:
            await asyncio.sleep(0.01)
        assert operation.cancellable is False


# --- выход из Docker ----------------------------------------------------------


async def test_logout_succeeds_with_signed_out_detail(tmp_path: Path) -> None:
    stub = _StubClient()
    h = _Harness(tmp_path, stub)

    done = await h.done(h.service.submit_logout())

    assert done.status.value == "succeeded"
    assert [step.id for step in done.steps] == ["command", "verify"]
    assert done.steps[1].detail == {"signedOut": True}
    assert done.title.code == "op.system.logout"
    assert stub.calls == [["logout", "--yes"]]
    # Кеш «Доктора» сброшен (verify и finally), состояние входа сброшено,
    # событие песочниц опубликовано.
    assert h.health.invalidated >= 2
    assert h.login_reset_calls == 1
    assert ("sandboxes.changed", {"reason": "system.logout"}) in h.published


async def test_logout_failure_maps_to_logout_failed(tmp_path: Path) -> None:
    stub = _StubClient(logout_error=_command_failed("logout", exit_code=1))
    h = _Harness(tmp_path, stub)

    done = await h.done(h.service.submit_logout())

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "logout.failed"
    assert done.error.params.get("exitCode") == 1
    assert done.error.output == "boom happened"
    assert [step.id for step in done.steps] == ["command"]
    # Вывод неудавшейся команды — в журнале операции.
    logs = OperationLogs(tmp_path / "data").read_text(done.id)
    assert "boom happened" in logs
    # Состояние входа не сбрасывается: выход не подтверждён.
    assert h.login_reset_calls == 0
    assert h.published == []


async def test_logout_verify_fails_when_still_authenticated(tmp_path: Path) -> None:
    stub = _StubClient()
    # Команда прошла, но diagnose по-прежнему сообщает вход.
    stub.logout = lambda *, on_output=None: "Signed out"  # type: ignore[method-assign]
    h = _Harness(tmp_path, stub)

    done = await h.done(h.service.submit_logout())

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "logout.failed"
    assert [step.id for step in done.steps] == ["command", "verify"]
    assert done.steps[1].status.value == "failed"
    assert h.login_reset_calls == 0


async def test_logout_without_auth_check_treated_as_done(tmp_path: Path) -> None:
    """Проверки authentication нет в diagnose — выход считается выполненным."""
    stub = _StubClient(auth_check_present=False)
    h = _Harness(tmp_path, stub)

    done = await h.done(h.service.submit_logout())

    assert done.status.value == "succeeded"
    assert [step.id for step in done.steps] == ["command", "verify"]
    assert done.steps[1].status.value == "succeeded"
    assert done.steps[1].detail == {"signedOut": True}
    logs = OperationLogs(tmp_path / "data").read_text(done.id)
    assert "authorization check is absent in diagnose; logout treated as done" in logs
    assert h.login_reset_calls == 1
    assert ("sandboxes.changed", {"reason": "system.logout"}) in h.published


async def test_logout_point_of_no_return_disables_cancel(tmp_path: Path) -> None:
    """После logout отмена уже не принимается — операция доводится до конца."""
    gate = threading.Event()
    stub = _StubClient(diagnose_gate=gate)
    h = _Harness(tmp_path, stub)

    operation = h.service.submit_logout()
    await h.wait_uncancellable(operation)
    assert h.engine.cancel(operation.id) is None
    gate.set()
    done = await h.done(operation)

    assert done.status.value == "succeeded"
    assert done.cancellable is False
    logs = OperationLogs(tmp_path / "data").read_text(done.id)
    assert "logout is done; the operation continues without cancellation" in logs


async def test_logout_demo_completes_without_cli(tmp_path: Path) -> None:
    stub = _StubClient()
    h = _Harness(tmp_path, stub, demo=True)

    done = await h.done(h.service.submit_logout())

    assert done.status.value == "succeeded"
    assert [step.id for step in done.steps] == ["command", "verify"]
    assert done.steps[1].detail == {"signedOut": True}
    assert stub.calls == []
    assert h.login_reset_calls == 0
    assert h.published == []


def test_logout_without_client_gives_no_sbx(tmp_path: Path) -> None:
    h = _Harness(tmp_path, None)
    with pytest.raises(CodeError) as exc:
        h.service.submit_logout()
    assert exc.value.body.code == "system.no_sbx"


# --- обновление ---------------------------------------------------------------


async def test_update_succeeds_with_versions_detail(tmp_path: Path) -> None:
    stub = _StubClient(daemon_state="running")
    caps = _StubCapabilities()
    h = _Harness(tmp_path, stub, capabilities=caps)

    operation = await h.service.submit_update()
    assert operation.type == "system.update"
    done = await h.done(operation)

    assert done.status.value == "succeeded"
    assert [step.id for step in done.steps] == ["command", "wait", "verify"]
    assert done.title.code == "op.system.update"
    verify = done.steps[2]
    assert verify.detail["clientVersion"] == "v0.57.0"
    assert verify.detail["serverVersion"] == "v0.57.0"
    assert stub.calls == [["update", "--yes"]]
    # Снимок возможностей переснят, кеш «Доктора» сброшен.
    assert caps.forced == 1
    assert h.health.invalidated >= 1


async def test_update_without_running_daemon_is_rejected_at_submit(tmp_path: Path) -> None:
    """Демон не работает на подаче: `daemon.not_running`, команда не запускается."""
    stub = _StubClient(daemon_state="stopped")
    h = _Harness(tmp_path, stub)
    with pytest.raises(CodeError) as exc:
        await h.service.submit_update()
    assert exc.value.body.code == "daemon.not_running"
    assert stub.calls == []


async def test_update_with_unanswered_check_is_rejected_at_submit(tmp_path: Path) -> None:
    """CLI не отвечает на проверку — демон заведомо не работает."""

    def broken_version(*, on_output: Any = None) -> Any:
        del on_output
        raise SbxError("sbx.start_failed", {"reason": "OSError"}, "sbx failed to start")

    stub = _StubClient()
    stub.version = broken_version  # type: ignore[method-assign]
    h = _Harness(tmp_path, stub)
    with pytest.raises(CodeError) as exc:
        await h.service.submit_update()
    assert exc.value.body.code == "daemon.not_running"


async def test_update_failure_maps_to_update_failed(tmp_path: Path) -> None:
    stub = _StubClient(daemon_state="running", update_error=_command_failed("update"))
    h = _Harness(tmp_path, stub)

    done = await h.done(await h.service.submit_update())

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "update.failed"
    assert done.error.params.get("exitCode") == 3
    assert done.error.output == "boom happened"
    assert [step.id for step in done.steps] == ["command"]


async def test_update_wait_timeout_gives_not_ready(tmp_path: Path) -> None:
    stub = _StubClient(daemon_state="running")

    def update_leaves_daemon_down(*, on_output: Any = None) -> str:
        del on_output
        stub.calls.append(["update", "--yes"])
        # Обновление перезапустило демон, но тот не поднялся.
        stub.daemon_state = "stopped"
        return "Updated"

    stub.update = update_leaves_daemon_down  # type: ignore[method-assign]
    h = _Harness(tmp_path, stub)

    done = await h.done(await h.service.submit_update())

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "daemon.not_ready"
    assert done.error.params.get("timeout") == 1  # ceil(0.4)
    assert [step.id for step in done.steps] == ["command", "wait"]


async def test_update_demo_completes_without_cli(tmp_path: Path) -> None:
    stub = _StubClient(daemon_state="stopped")  # в демо проверка демона не делается
    h = _Harness(tmp_path, stub, demo=True)

    done = await h.done(await h.service.submit_update())

    assert done.status.value == "succeeded"
    assert [step.id for step in done.steps] == ["command", "wait", "verify"]
    assert stub.calls == []


async def test_update_without_client_gives_no_sbx(tmp_path: Path) -> None:
    h = _Harness(tmp_path, None)
    with pytest.raises(CodeError) as exc:
        await h.service.submit_update()
    assert exc.value.body.code == "system.no_sbx"


async def test_update_point_of_no_return_disables_cancel(tmp_path: Path) -> None:
    """После update отмена уже не принимается — операция доводится до конца."""
    gate = threading.Event()
    stub = _StubClient(daemon_status_gate=gate)
    h = _Harness(tmp_path, stub)

    operation = await h.service.submit_update()
    await h.wait_uncancellable(operation)
    assert h.engine.cancel(operation.id) is None
    gate.set()
    done = await h.done(operation)

    assert done.status.value == "succeeded"
    assert done.cancellable is False
    logs = OperationLogs(tmp_path / "data").read_text(done.id)
    assert "update is done; the operation continues without cancellation" in logs


# --- сброс --------------------------------------------------------------------


async def test_reset_succeeds_and_resets_exactly_sb_steps(tmp_path: Path) -> None:
    stub = _StubClient(daemon_state="running")
    h = _Harness(tmp_path, stub, capabilities=_StubCapabilities())
    h.mark_steps("login", "policy", "telemetry", "ssh", "sbx", "library", "profile")
    h.settings.update(lambda s: setattr(s, "daemon_auto_start", False))

    operation = h.service.submit_reset(preserve_secrets=False)
    assert operation.type == "system.reset"
    assert operation.cancellable is False
    done = await h.done(operation)

    assert done.status.value == "succeeded"
    assert [step.id for step in done.steps] == ["command", "verify", "refresh"]
    assert done.title.code == "op.system.reset"
    assert stub.calls == [["reset", "--force"]]
    refresh = done.steps[2]
    assert refresh.detail["stepsReset"] == ["login", "policy", "telemetry", "ssh"]
    assert refresh.detail["daemonStarted"] is False
    # Ровно шаги, жившие в sbx, сброшены; остальные не тронуты.
    state = parse_state(h.settings.data.onboarding)
    assert all(
        state.steps[step].status == "pending" for step in ("login", "policy", "telemetry", "ssh")
    )
    assert state.steps["library"].status == "done"
    assert state.steps["profile"].status == "done"
    assert state.steps["sbx"].status == "done"
    # События, кеши, снимок возможностей.
    assert [topic for topic, _data in h.published] == [
        "sandboxes.changed",
        "templates.changed",
        "secrets.changed",
    ]
    assert h.login_reset_calls == 1
    assert cast(_StubCapabilities, h.capabilities).forced == 1
    assert h.health.invalidated >= 1
    # Операция запуска демона не подавалась: настройка выключена.
    assert h.daemon.submitted == []


async def test_reset_preserves_secrets_flag_and_starts_daemon(tmp_path: Path) -> None:
    stub = _StubClient(daemon_state="running")
    h = _Harness(tmp_path, stub)
    h.mark_steps("login", "ssh")

    operation = h.service.submit_reset(preserve_secrets=True)
    done = await h.done(operation)

    assert done.status.value == "succeeded"
    assert stub.calls == [["reset", "--force", "--preserve-secrets"]]
    refresh = done.steps[2]
    assert refresh.detail["stepsReset"] == ["login", "ssh"]
    assert refresh.detail["daemonStarted"] is True
    # Операция запуска демона подана после сброса (тот же слот очереди).
    assert h.daemon.submitted == ["start"]


async def test_reset_failure_maps_to_reset_failed(tmp_path: Path) -> None:
    stub = _StubClient(daemon_state="running", reset_error=_command_failed("reset", exit_code=2))
    h = _Harness(tmp_path, stub)

    done = await h.done(h.service.submit_reset(preserve_secrets=False))

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "reset.failed"
    assert done.error.params.get("exitCode") == 2
    assert done.error.output == "boom happened"
    assert [step.id for step in done.steps] == ["command"]
    assert h.published == []


async def test_reset_verify_timeout_gives_not_ready(tmp_path: Path) -> None:
    stub = _StubClient(daemon_state="running")

    def reset_leaves_daemon_up(*, preserve_secrets: bool = False, on_output: Any = None) -> str:
        del preserve_secrets, on_output
        stub.calls.append(["reset", "--force"])
        return "Reset complete"

    stub.reset = reset_leaves_daemon_up  # type: ignore[method-assign]
    h = _Harness(tmp_path, stub, capabilities=_StubCapabilities())
    h.mark_steps("login", "policy", "telemetry", "ssh")
    h.settings.update(lambda s: setattr(s, "daemon_auto_start", False))

    done = await h.done(h.service.submit_reset(preserve_secrets=False))

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "daemon.not_ready"
    assert [step.id for step in done.steps] == ["command", "verify", "refresh"]
    assert done.steps[1].status.value == "failed"
    # Сброс уже уничтожил состояние sbx: приложение обновлено при любом итоге verify.
    assert done.steps[2].status.value == "succeeded"
    state = parse_state(h.settings.data.onboarding)
    assert all(
        state.steps[step].status == "pending" for step in ("login", "policy", "telemetry", "ssh")
    )
    assert [topic for topic, _data in h.published] == [
        "sandboxes.changed",
        "templates.changed",
        "secrets.changed",
    ]
    assert h.login_reset_calls == 1
    assert cast(_StubCapabilities, h.capabilities).forced == 1
    assert h.health.invalidated >= 1


async def test_reset_demo_completes_without_cli(tmp_path: Path) -> None:
    stub = _StubClient(daemon_state="running")
    h = _Harness(tmp_path, stub, demo=True)
    h.mark_steps("login")

    done = await h.done(h.service.submit_reset(preserve_secrets=False))

    assert done.status.value == "succeeded"
    assert [step.id for step in done.steps] == ["command", "verify", "refresh"]
    assert stub.calls == []
    # Демо ничего не меняет: шаги и события не тронуты.
    assert parse_state(h.settings.data.onboarding).steps["login"].status == "done"
    assert h.published == []


def test_reset_without_client_gives_no_sbx(tmp_path: Path) -> None:
    h = _Harness(tmp_path, None)
    with pytest.raises(CodeError) as exc:
        h.service.submit_reset(preserve_secrets=False)
    assert exc.value.body.code == "system.no_sbx"


# --- очередь и слот -----------------------------------------------------------


async def test_all_three_operations_share_settings_queue(tmp_path: Path) -> None:
    stub = _StubClient(daemon_state="running")
    h = _Harness(tmp_path, stub)

    for operation in (
        h.service.submit_logout(),
        await h.service.submit_update(),
        h.service.submit_reset(preserve_secrets=False),
    ):
        assert operation.queue_class == "settings"
        await h.done(operation)
