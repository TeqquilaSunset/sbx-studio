"""Служба настроек ``sbx`` (T-3.6.9…11): таблица, операции, проба пути к реестру.

Поддельный клиент хранит таблицу настроек в памяти и запоминает вызовы — как
настоящий CLI. Менять состояние (``settings set``/``unset``) он умеет, но
служба зовёт их только внутри операций; проверки подачи идут до подачи.
"""

from __future__ import annotations

import asyncio
import json
import threading
from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio.diagnostics.health import (
    REGISTRY_URL,
    HealthDeps,
    HealthService,
    RegistryOutcome,
)
from sbx_studio.diagnostics.sbx_settings import (
    MASK,
    REGISTRY_PATH_DEMO_CODE,
    SbxSettingsService,
    SbxSettingsTable,
)
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.diagnostics import SettingEntry
from sbx_studio.sbx.models import ClientVersion, ServerVersion, VersionInfo
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

# --- поддельный клиент ---------------------------------------------------------


class _StubClient:
    """Заглушка SbxApi: таблица настроек и исходы команд в памяти."""

    def __init__(
        self,
        entries: list[SettingEntry] | None = None,
        *,
        running: bool = True,
        set_error: SbxError | None = None,
        unset_error: SbxError | None = None,
        get_error: SbxError | None = None,
        set_output: str = "",
        ignore_set: bool = False,
        ignore_unset: bool = False,
        get_gate: threading.Event | None = None,
    ) -> None:
        self.entries = entries if entries is not None else _entries()
        self.running = running
        self.set_error = set_error
        self.unset_error = unset_error
        self.get_error = get_error
        self.set_output = set_output
        # Как CLI, который ответил нулём, но значение не изменил / override не снят.
        self.ignore_set = ignore_set
        self.ignore_unset = ignore_unset
        # Задержка чтения в verify: тест успевает проверить точку невозврата.
        self.get_gate = get_gate
        self.calls: list[list[str]] = []

    def version(self, *, on_output: Any = None) -> VersionInfo:
        state = "running" if self.running else "stopped"
        return VersionInfo(
            client=ClientVersion(version="v0.57.0"),
            server=ServerVersion(state=state, version="v0.57.0"),
        )

    def settings_list(self, *, on_output: Any = None) -> list[SettingEntry]:
        self.calls.append(["settings", "ls", "--json"])
        return self.entries

    def settings_get(self, key: str, *, on_output: Any = None) -> SettingEntry:
        self.calls.append(["settings", "get", key, "--format", "json"])
        if self.get_gate is not None:
            self.get_gate.wait(timeout=5)
        if self.get_error is not None:
            raise self.get_error
        for entry in self.entries:
            if entry.key == key:
                return entry
        raise SbxError("sbx.parse_failed", {"args": ["settings", "get", key]}, "no such setting")

    def settings_set(
        self, key: str, value: str | bool | int | float, *, on_output: Any = None
    ) -> str:
        self.calls.append(["settings", "set", key, str(value)])
        if self.set_error is not None:
            raise self.set_error
        if not self.ignore_set:
            for entry in self.entries:
                if entry.key == key:
                    # Демон хранит значение по типу настройки: аргумент CLI — строка.
                    entry.value = _value_of_type(entry.type, str(value))
        return self.set_output

    def settings_unset(self, key: str, *, on_output: Any = None) -> str:
        self.calls.append(["settings", "unset", key])
        if self.unset_error is not None:
            raise self.unset_error
        if not self.ignore_unset:
            for entry in self.entries:
                if entry.key == key:
                    entry.source = "default"
        return ""

    def cancel_active(self) -> int:
        return 0


def _value_of_type(setting_type: str, raw: str) -> Any:
    """Значение так, как его хранит демон после команды (аргумент CLI — строка)."""
    if setting_type == "bool":
        return raw == "true"
    if setting_type == "int":
        return int(raw)
    if setting_type == "float":
        return float(raw)
    if setting_type in ("json", "unknown"):
        return json.loads(raw)
    return raw


def _entry(key: str, **overrides: Any) -> SettingEntry:
    values: dict[str, Any] = {
        "key": key,
        "value": True,
        "source": "default",
        "default": False,
        "type": "bool",
        "description": "",
        "requires_restart": False,
    }
    values.update(overrides)
    return SettingEntry(**values)


def _entries() -> list[SettingEntry]:
    """Таблица как в ответах CLI: адрес с учётными, JSON с секретами, типы."""
    return [
        _entry("proxy", value="http://user:s3cret@proxy.corp.example:3128", type="string"),
        _entry(
            "telemetry.disabled",
            value=True,
            source="override",
            requires_restart=True,
        ),
        _entry("daemon.log.maxSizeMB", value=50, default=50, type="int"),
        _entry("egress.ratio", value=0.5, default=0.5, type="float"),
        _entry("no_proxy.sandbox", value="", type="string", source="env"),
        _entry(
            "model.providers",
            value={"gpubox": {"url": "http://user:passw@host:8000/v1", "token": "abc"}},
            default={},
            type="json",
        ),
    ]


# --- каркас --------------------------------------------------------------------


class _CountingHealth(HealthService):
    """Служба здоровья со счётчиком сбросов кеша."""

    def __init__(self, deps: HealthDeps) -> None:
        super().__init__(deps)
        self.invalidated = 0

    def invalidate(self) -> None:
        self.invalidated += 1
        super().invalidate()


def _harness(
    tmp_path: Path,
    client: _StubClient | None,
    *,
    demo: bool = False,
    probe: Any = None,
) -> tuple[SbxSettingsService, OperationEngine, _CountingHealth]:
    scrubber = SecretScrubber()
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path / "data"),
        OperationHistory(tmp_path / "data"),
        scrubber,
    )
    settings_store = SettingsStore(tmp_path / "data" / "settings.json")
    health = _CountingHealth(
        HealthDeps(
            library=LibraryService(settings_store),
            data_dir=tmp_path / "data",
            client=cast(SbxApi | None, client),
            which=lambda _name: None,
            registry_probe=probe,
        )
    )
    service = SbxSettingsService(
        client=cast(SbxApi | None, client), engine=engine, health=health, demo=demo
    )
    return service, engine, health


async def _terminal(engine: OperationEngine, operation: Any) -> Any:
    return await engine.wait_terminal(operation.id, timeout=10.0)


async def _wait_uncancellable(operation: Any) -> None:
    """Ждёт точку невозврата: операция ещё идёт, но уже не отменяется."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + 5.0
    while operation.cancellable and loop.time() < deadline:
        await asyncio.sleep(0.01)
    assert operation.cancellable is False


# --- таблица -------------------------------------------------------------------


def test_table_masks_credentials_in_url(tmp_path: Path) -> None:
    service, _engine, _health = _harness(tmp_path, _StubClient())

    table = service.table()

    proxy = next(row for row in table.entries if row.key == "proxy")
    assert proxy.value == f"http://user:{MASK}@proxy.corp.example:3128"
    assert proxy.masked is True


def test_table_masks_json_sensitive_keys_and_urls(tmp_path: Path) -> None:
    service, _engine, _health = _harness(tmp_path, _StubClient())

    table = service.table()

    row = next(item for item in table.entries if item.key == "model.providers")
    assert row.masked is True
    value = row.value
    assert isinstance(value, dict)
    provider = value["gpubox"]
    assert isinstance(provider, dict)
    # Пароль в адресе скрыт; значение по ключу token заменено целиком.
    assert provider["url"] == f"http://user:{MASK}@host:8000/v1"
    assert provider["token"] == MASK


def test_table_locked_and_overridden(tmp_path: Path) -> None:
    service, _engine, _health = _harness(tmp_path, _StubClient())

    table = service.table()

    by_key = {row.key: row for row in table.entries}
    assert by_key["no_proxy.sandbox"].locked is True  # source env
    assert by_key["no_proxy.sandbox"].overridden is False
    assert by_key["telemetry.disabled"].overridden is True
    assert by_key["telemetry.disabled"].locked is False
    assert by_key["daemon.log.maxSizeMB"].locked is False
    assert by_key["daemon.log.maxSizeMB"].overridden is False


def test_table_carries_type_restart_description_and_env_var(tmp_path: Path) -> None:
    entries = [
        _entry(
            "no_proxy.sandbox",
            value="",
            type="string",
            requires_restart=True,
            description="No-proxy for sandbox",
            env_var="DOCKER_SANDBOXES_NO_PROXY",
        )
    ]
    service, _engine, _health = _harness(tmp_path, _StubClient(entries))

    table = service.table()

    row = table.entries[0]
    assert row.type == "string"
    assert row.requires_restart is True
    assert row.description == "No-proxy for sandbox"
    assert row.env_var == "DOCKER_SANDBOXES_NO_PROXY"
    assert row.default_value is False


def test_table_cards_only_from_present_keys(tmp_path: Path) -> None:
    entries = [_entry("proxy", type="string"), _entry("telemetry.disabled", source="override")]
    service, _engine, _health = _harness(tmp_path, _StubClient(entries))

    table = service.table()

    assert [(card.id, card.keys) for card in table.cards] == [
        ("proxy", ["proxy"]),
        ("telemetry", ["telemetry.disabled"]),
    ]
    by_key = {row.key: row for row in table.entries}
    assert by_key["proxy"].cards == ["proxy"]
    assert by_key["telemetry.disabled"].cards == ["telemetry"]
    assert isinstance(table, SbxSettingsTable)


async def test_daemon_not_running_gives_code_without_settings_ls(tmp_path: Path) -> None:
    stub = _StubClient(running=False)
    service, _engine, _health = _harness(tmp_path, stub)

    with pytest.raises(CodeError) as exc:
        service.table()
    assert exc.value.body.code == "daemon.not_running"
    assert stub.calls == []  # settings ls не вызывается: sbx поднял бы демон сам

    with pytest.raises(CodeError) as exc:
        await service.submit_set("proxy", "http://proxy.corp.example:3128")
    assert exc.value.body.code == "daemon.not_running"

    with pytest.raises(CodeError) as exc:
        await service.submit_unset("telemetry.disabled")
    assert exc.value.body.code == "daemon.not_running"


def test_table_without_client_gives_no_sbx(tmp_path: Path) -> None:
    service, _engine, _health = _harness(tmp_path, None)

    with pytest.raises(CodeError) as exc:
        service.table()
    assert exc.value.body.code == "system.no_sbx"


# --- проверки подачи settings.apply ---------------------------------------------


async def test_submit_set_unknown_key(tmp_path: Path) -> None:
    stub = _StubClient()
    service, _engine, _health = _harness(tmp_path, stub)

    with pytest.raises(CodeError) as exc:
        await service.submit_set("no.such.key", True)
    assert exc.value.body.code == "sbx_setting.unknown_key"
    assert exc.value.body.params.get("key") == "no.such.key"


async def test_submit_set_locked_by_source(tmp_path: Path) -> None:
    service, _engine, _health = _harness(tmp_path, _StubClient())

    with pytest.raises(CodeError) as exc:
        await service.submit_set("no_proxy.sandbox", "corp.internal")
    assert exc.value.body.code == "sbx_setting.locked"
    assert exc.value.body.params.get("source") == "env"


async def test_submit_set_rejects_mask_in_value(tmp_path: Path) -> None:
    service, _engine, _health = _harness(tmp_path, _StubClient())

    with pytest.raises(CodeError) as exc:
        await service.submit_set("proxy", f"http://user:{MASK}@host:3128")
    assert exc.value.body.code == "sbx_setting.masked_value"
    assert exc.value.body.params.get("key") == "proxy"


@pytest.mark.parametrize(
    ("setting_type", "good", "bad"),
    [
        ("bool", True, "true"),
        ("bool", False, 1),
        ("int", 7, True),
        ("int", 7, 0.5),
        ("float", 0.5, "fast"),
        ("float", 2, True),
        ("string", "text", 5),
    ],
)
async def test_submit_set_type_control(
    tmp_path: Path, setting_type: str, good: Any, bad: Any
) -> None:
    """Контроль типа по всем пяти типам; значение верного типа принимается."""
    entries = [_entry("the.key", type=setting_type, value=None, default=None)]
    service, engine, _health = _harness(tmp_path, _StubClient(entries))

    done = await _terminal(engine, await service.submit_set("the.key", good))
    assert done.status.value == "succeeded"

    with pytest.raises(CodeError) as exc:
        await service.submit_set("the.key", bad)
    body = exc.value.body
    assert body.code == "sbx_setting.type_mismatch"
    assert body.params.get("key") == "the.key"
    assert body.params.get("expected") == setting_type


@pytest.mark.parametrize("value", ["text", 5, 0.5, True, [1, 2], {"a": 1}, None])
async def test_submit_set_json_type_accepts_any_json(tmp_path: Path, value: Any) -> None:
    """Тип json: любой JSON принимается (в CLI уходит компактным JSON)."""
    entries = [_entry("the.key", type="json", value=None, default=None)]
    service, engine, _health = _harness(tmp_path, _StubClient(entries))

    done = await _terminal(engine, await service.submit_set("the.key", value))
    assert done.status.value == "succeeded"


async def test_submit_set_unknown_type_accepts_any_json(tmp_path: Path) -> None:
    """Тип unknown (старый CLI без поля type): любой JSON принимается."""
    entries = [_entry("legacy.key", type="unknown", value=None, default=None)]
    service, engine, _health = _harness(tmp_path, _StubClient(entries))

    done = await _terminal(engine, await service.submit_set("legacy.key", {"any": "json"}))
    assert done.status.value == "succeeded"


async def test_submit_unset_requires_override(tmp_path: Path) -> None:
    service, _engine, _health = _harness(tmp_path, _StubClient())

    with pytest.raises(CodeError) as exc:
        await service.submit_unset("daemon.log.maxSizeMB")
    assert exc.value.body.code == "sbx_setting.no_override"
    assert exc.value.body.params.get("key") == "daemon.log.maxSizeMB"


async def test_submit_unset_unknown_key(tmp_path: Path) -> None:
    service, _engine, _health = _harness(tmp_path, _StubClient())

    with pytest.raises(CodeError) as exc:
        await service.submit_unset("no.such.key")
    assert exc.value.body.code == "sbx_setting.unknown_key"


async def test_submit_without_client_gives_no_sbx(tmp_path: Path) -> None:
    service, _engine, _health = _harness(tmp_path, None)

    with pytest.raises(CodeError) as exc:
        await service.submit_set("proxy", "http://proxy:3128")
    assert exc.value.body.code == "system.no_sbx"


# --- операция settings.apply -----------------------------------------------------


async def test_apply_success_uses_restart_flag_from_entry(tmp_path: Path) -> None:
    """Перезапуск берётся из записи даже без предупреждения в выводе."""
    stub = _StubClient()
    service, engine, health = _harness(tmp_path, stub)

    operation = await service.submit_set("telemetry.disabled", False)
    done = await _terminal(engine, operation)

    assert done.status.value == "succeeded"
    assert done.type == "settings.apply"
    assert done.object == "telemetry.disabled"
    assert done.title.code == "op.settings.apply"
    assert done.title.params == {"key": "telemetry.disabled"}
    assert [step.id for step in done.steps] == ["command", "verify"]
    verify = done.steps[1]
    assert verify.detail == {
        "key": "telemetry.disabled",
        "requiresRestart": True,  # из записи settings ls
        "value": False,
    }
    assert ["settings", "set", "telemetry.disabled", "false"] in stub.calls
    assert ["settings", "get", "telemetry.disabled", "--format", "json"] in stub.calls
    assert health.invalidated == 1


async def test_apply_success_detects_restart_from_output(tmp_path: Path) -> None:
    """Перезапуск берётся из текста вывода, когда в записи признака нет."""
    stub = _StubClient(
        [_entry("diagnostics.autoUpload", value="yes", type="string", requires_restart=False)],
        set_output="warning: this setting takes effect only after a daemon restart\n",
    )
    service, engine, _health = _harness(tmp_path, stub)

    done = await _terminal(engine, await service.submit_set("diagnostics.autoUpload", "no"))

    assert done.status.value == "succeeded"
    assert done.steps[1].detail["requiresRestart"] is True


async def test_apply_cli_failure_maps_to_apply_failed_with_output(tmp_path: Path) -> None:
    stub = _StubClient(
        set_error=SbxError(
            "sbx.command_failed",
            {"args": ["settings", "set", "telemetry.disabled", "false"], "exitCode": 1},
            "settings set: sbx exited with code 1",
            raw="error: value conflicts with administrator constraints\n",
            exit_code=1,
        )
    )
    service, engine, _health = _harness(tmp_path, stub)

    done = await _terminal(engine, await service.submit_set("telemetry.disabled", False))

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "sbx_setting.apply_failed"
    assert done.error.params.get("key") == "telemetry.disabled"
    assert done.error.params.get("exitCode") == 1
    assert "administrator constraints" in done.error.output
    logs = OperationLogs(tmp_path / "data").read_text(done.id)
    assert "administrator constraints" in logs
    assert [step.id for step in done.steps] == ["command"]


async def test_apply_verify_read_failure_is_apply_failed(tmp_path: Path) -> None:
    stub = _StubClient(get_error=SbxError("sbx.parse_failed", {}, "unreadable"))
    service, engine, _health = _harness(tmp_path, stub)

    done = await _terminal(engine, await service.submit_set("telemetry.disabled", False))

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "sbx_setting.apply_failed"


async def test_apply_masks_credentials_in_verify_detail(tmp_path: Path) -> None:
    entries = [
        _entry(
            "proxy",
            value="",
            type="string",
            default="",
        )
    ]
    stub = _StubClient(entries)
    service, engine, _health = _harness(tmp_path, stub)

    operation = await service.submit_set("proxy", "http://user:hunter2@proxy.corp.example:3128")
    done = await _terminal(engine, operation)

    assert done.status.value == "succeeded"
    verify = done.steps[1]
    assert verify.detail["value"] == f"http://user:{MASK}@proxy.corp.example:3128"
    # Пароль не попадает и в журнал операции.
    logs = OperationLogs(tmp_path / "data").read_text(done.id)
    assert "hunter2" not in logs
    assert f"http://user:{MASK}@proxy.corp.example:3128" in logs


async def test_apply_verify_mismatch_fails_with_expected_and_actual(tmp_path: Path) -> None:
    """CLI ответил успехом, но прочитанное значение отличается от записанного."""
    entries = [_entry("telemetry.disabled", value=True, type="bool")]
    stub = _StubClient(entries, ignore_set=True)
    service, engine, _health = _harness(tmp_path, stub)

    done = await _terminal(engine, await service.submit_set("telemetry.disabled", False))

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "sbx_setting.verify_mismatch"
    assert done.error.params.get("key") == "telemetry.disabled"
    assert done.error.params.get("expected") is False
    assert done.error.params.get("actual") is True
    assert [step.id for step in done.steps] == ["command", "verify"]
    assert done.steps[1].status.value == "failed"


async def test_apply_verify_mismatch_hides_secrets_in_error_and_logs(tmp_path: Path) -> None:
    """Фактическое значение в ошибке и журнале — под фильтром сокрытия."""
    entries = [
        _entry("proxy", value="http://user:oldsecret@proxy.corp.example:3128", type="string")
    ]
    stub = _StubClient(entries, ignore_set=True)
    service, engine, _health = _harness(tmp_path, stub)

    done = await _terminal(
        engine,
        await service.submit_set("proxy", "http://user:newsecret@proxy.corp.example:3128"),
    )

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "sbx_setting.verify_mismatch"
    assert done.error.params.get("expected") == f"http://user:{MASK}@proxy.corp.example:3128"
    assert done.error.params.get("actual") == f"http://user:{MASK}@proxy.corp.example:3128"
    logs = OperationLogs(tmp_path / "data").read_text(done.id)
    assert "newsecret" not in logs
    assert "oldsecret" not in logs


async def test_apply_registers_value_in_scrubber(tmp_path: Path) -> None:
    """Секретоподобное значение не остаётся в журнале операции открытым."""
    entries = [_entry("custom.token", value="initial-value", type="string", default="")]
    stub = _StubClient(entries)
    service, engine, _health = _harness(tmp_path, stub)
    secret_value = "supersecretvalue123"

    done = await _terminal(engine, await service.submit_set("custom.token", secret_value))

    assert done.status.value == "succeeded"
    logs = OperationLogs(tmp_path / "data").read_text(done.id)
    assert secret_value not in logs


async def test_apply_float_accepts_integer_value_on_read_back(tmp_path: Path) -> None:
    """Записанное целое для типа float читается как число с точкой — это не расхождение."""
    entries = [_entry("egress.ratio", value=0.5, default=0.5, type="float")]
    stub = _StubClient(entries)
    service, engine, _health = _harness(tmp_path, stub)

    done = await _terminal(engine, await service.submit_set("egress.ratio", 2))

    assert done.status.value == "succeeded"


async def test_apply_point_of_no_return_disables_cancel(tmp_path: Path) -> None:
    """После settings set отмена уже не принимается — операция доводится до конца."""
    gate = threading.Event()
    stub = _StubClient(get_gate=gate)
    service, engine, _health = _harness(tmp_path, stub)

    operation = await service.submit_set("telemetry.disabled", False)
    await _wait_uncancellable(operation)
    assert engine.cancel(operation.id) is None
    gate.set()
    done = await _terminal(engine, operation)

    assert done.status.value == "succeeded"
    assert done.cancellable is False
    logs = OperationLogs(tmp_path / "data").read_text(done.id)
    assert "settings set is done; the operation continues without cancellation" in logs


# --- операция settings.unset -----------------------------------------------------


async def test_unset_success_reads_setting_back(tmp_path: Path) -> None:
    stub = _StubClient()
    service, engine, health = _harness(tmp_path, stub)

    operation = await service.submit_unset("telemetry.disabled")
    done = await _terminal(engine, operation)

    assert done.status.value == "succeeded"
    assert done.type == "settings.unset"
    assert done.object == "telemetry.disabled"
    assert done.title.code == "op.settings.unset"
    assert [step.id for step in done.steps] == ["command", "verify"]
    assert done.steps[1].detail == {"key": "telemetry.disabled"}
    assert ["settings", "unset", "telemetry.disabled"] in stub.calls
    assert health.invalidated == 1


async def test_unset_point_of_no_return_disables_cancel(tmp_path: Path) -> None:
    """После settings unset отмена уже не принимается — операция доводится до конца."""
    gate = threading.Event()
    stub = _StubClient(get_gate=gate)
    service, engine, _health = _harness(tmp_path, stub)

    operation = await service.submit_unset("telemetry.disabled")
    await _wait_uncancellable(operation)
    assert engine.cancel(operation.id) is None
    gate.set()
    done = await _terminal(engine, operation)

    assert done.status.value == "succeeded"
    assert done.cancellable is False
    logs = OperationLogs(tmp_path / "data").read_text(done.id)
    assert "settings unset is done; the operation continues without cancellation" in logs


async def test_unset_verify_fails_when_override_still_present(tmp_path: Path) -> None:
    """Команда ответила успехом, но переопределение осталось — шаг verify и отказ."""
    stub = _StubClient(ignore_unset=True)
    service, engine, _health = _harness(tmp_path, stub)

    done = await _terminal(engine, await service.submit_unset("telemetry.disabled"))

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "sbx_setting.unset_failed"
    assert [step.id for step in done.steps] == ["command", "verify"]
    assert done.steps[1].status.value == "failed"


async def test_unset_cli_failure_maps_to_unset_failed(tmp_path: Path) -> None:
    stub = _StubClient(
        unset_error=SbxError(
            "sbx.command_failed",
            {"args": ["settings", "unset", "telemetry.disabled"], "exitCode": 2},
            "settings unset: sbx exited with code 2",
            raw="error: setting is not overridden\n",
            exit_code=2,
        )
    )
    service, engine, _health = _harness(tmp_path, stub)

    done = await _terminal(engine, await service.submit_unset("telemetry.disabled"))

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "sbx_setting.unset_failed"
    assert done.error.params.get("exitCode") == 2


# --- демо-режим ------------------------------------------------------------------


async def test_demo_apply_succeeds_without_writes(tmp_path: Path) -> None:
    stub = _StubClient()
    service, engine, _health = _harness(tmp_path, stub, demo=True)

    reads_before = len(stub.calls)
    done = await _terminal(engine, await service.submit_set("telemetry.disabled", False))

    assert done.status.value == "succeeded"
    assert [step.id for step in done.steps] == ["command", "verify"]
    assert done.steps[0].status.value == "succeeded"
    # Подача читает записи, сама операция CLI не вызывает.
    assert all(call[1] != "set" for call in stub.calls[reads_before:])


async def test_demo_unset_succeeds_without_writes(tmp_path: Path) -> None:
    stub = _StubClient()
    service, engine, _health = _harness(tmp_path, stub, demo=True)

    reads_before = len(stub.calls)
    done = await _terminal(engine, await service.submit_unset("telemetry.disabled"))

    assert done.status.value == "succeeded"
    assert [step.id for step in done.steps] == ["command", "verify"]
    assert all(call[1] != "unset" for call in stub.calls[reads_before:])


# --- проба пути к реестру ----------------------------------------------------------


async def _probe_harness(
    tmp_path: Path,
    outcome: RegistryOutcome | None,
    *,
    demo: bool = False,
    raises: Exception | None = None,
) -> SbxSettingsService:
    async def probe() -> RegistryOutcome:
        if raises is not None:
            raise raises
        assert outcome is not None
        return outcome

    service, _engine, _health = _harness(tmp_path, None, demo=demo, probe=probe)
    return service


async def test_registry_path_healthy_on_401(tmp_path: Path) -> None:
    service = await _probe_harness(tmp_path, RegistryOutcome(status="ok", http_status=401))

    result = await service.registry_path()

    assert result.status.value == "healthy"
    assert result.http_status == 401
    assert result.url == REGISTRY_URL
    assert result.elapsed_ms is not None and result.elapsed_ms >= 0


async def test_registry_path_proxy_or_channel_on_5xx(tmp_path: Path) -> None:
    service = await _probe_harness(tmp_path, RegistryOutcome(status="proxy", http_status=502))

    result = await service.registry_path()
    assert result.status.value == "proxy_or_channel"
    assert result.http_status == 502


async def test_registry_path_network_on_transport_error(tmp_path: Path) -> None:
    service = await _probe_harness(tmp_path, None, raises=RuntimeError("dns is broken"))

    result = await service.registry_path()
    assert result.status.value == "network"


async def test_registry_path_unexpected_on_other_status(tmp_path: Path) -> None:
    service = await _probe_harness(tmp_path, RegistryOutcome(status="unexpected", http_status=418))

    result = await service.registry_path()
    assert result.status.value == "unexpected"
    assert result.http_status == 418


async def test_registry_path_without_probe_port_is_network(tmp_path: Path) -> None:
    service, _engine, _health = _harness(tmp_path, None, probe=None)

    result = await service.registry_path()
    assert result.status.value == "network"


async def test_registry_path_demo_is_rejected(tmp_path: Path) -> None:
    async def probe() -> RegistryOutcome:
        raise AssertionError("network probe must not run in demo")

    service, _engine, _health = _harness(tmp_path, None, demo=True, probe=probe)

    with pytest.raises(CodeError) as exc:
        await service.registry_path()
    assert exc.value.body.code == REGISTRY_PATH_DEMO_CODE
