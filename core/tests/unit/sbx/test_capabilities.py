"""Capabilities (T-1.3.3): таблица по версии, пробы справки, кеш, предупреждения CH-19.

Требование: NFR-CMP-02.
"""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from typing import Any

import pytest

from sbx_studio.platform.processes import ProcessResult
from sbx_studio.sbx.capabilities import Capabilities, HelpProbe
from sbx_studio.sbx.capability_table import (
    KEY_EXEC_ENV,
    KEY_POLICY_LOG_JSON,
    KEY_PORT_GROUP,
    KEY_VERSION_JSON,
    PROBES,
    has_flag,
    is_verified,
    parse_version,
    table_capabilities,
)
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.build import BuildOutcome, CheckResult
from sbx_studio.sbx.commands.diagnostics import DaemonStatus, SettingEntry
from sbx_studio.sbx.models import (
    ClientVersion,
    DiagnoseReport,
    KitBuilderStatus,
    KitValidateResult,
    PolicyLog,
    PolicyRules,
    PortMapping,
    SandboxInfo,
    SandboxSummary,
    SecretsList,
    ServerVersion,
    TemplateImage,
    VersionInfo,
)
from sbx_studio.shared.text import Localized


class _StubClient:
    """Заглушка SbxApi: возвращает заданный ответ version; остальные методы не нужны."""

    def __init__(self, version: VersionInfo) -> None:
        self._version = version

    def version(self, *, on_output: Any = None) -> VersionInfo:
        return self._version

    def list_sandboxes(self, *, on_output: Any = None) -> list[SandboxSummary]:
        raise NotImplementedError

    def inspect(self, name: str, *, on_output: Any = None) -> SandboxInfo:
        raise NotImplementedError

    def list_templates(self, *, on_output: Any = None) -> list[TemplateImage]:
        raise NotImplementedError

    def policy_list(self, *, on_output: Any = None) -> PolicyRules:
        raise NotImplementedError

    def policy_log(self, limit: int = 20, *, on_output: Any = None) -> PolicyLog:
        raise NotImplementedError

    def policy_check(self, kind: str, target: str, **kwargs: Any) -> Any:
        raise NotImplementedError

    def policy_inspect(self, rule_id: str) -> Any:
        raise NotImplementedError

    def policy_profiles(self) -> Any:
        raise NotImplementedError

    # Пакет 3.2 (T-3.2.1): команды входящих разрешений — часть протокола SbxApi.
    def approval_list(self) -> list[Any]:
        raise NotImplementedError

    def approval_detail(self, approval_id: str) -> Any:
        raise NotImplementedError

    def approval_respond(self, approval_id: str, option: str) -> str:
        raise NotImplementedError

    def list_secrets(self, sandbox: str | None = None, *, on_output: Any = None) -> SecretsList:
        raise NotImplementedError

    def set_custom_secret(
        self, spec: Any, value: str | None, *, on_output: Any = None
    ) -> list[Any]:
        raise NotImplementedError

    def set_service_secret(self, spec: Any, value: str | None, *, on_output: Any = None) -> None:
        raise NotImplementedError

    def set_registry_secret(self, spec: Any, value: str, *, on_output: Any = None) -> None:
        raise NotImplementedError

    def remove_registry_secret(self, registry: str, *, on_output: Any = None) -> None:
        raise NotImplementedError

    def list_skills(self, *args: Any, **kwargs: Any) -> Any:
        raise NotImplementedError

    def preview_skills_import(self, *args: Any, **kwargs: Any) -> Any:
        raise NotImplementedError

    def import_skills(self, *args: Any, **kwargs: Any) -> Any:
        raise NotImplementedError

    def add_skills(self, *args: Any, **kwargs: Any) -> Any:
        raise NotImplementedError

    def update_skills(self, *args: Any, **kwargs: Any) -> Any:
        raise NotImplementedError

    def remove_skill(self, *args: Any, **kwargs: Any) -> Any:
        raise NotImplementedError

    # Пакет 3.7 (T-3.7.6): команды MCP-серверов — часть протокола SbxApi.
    def mcp_list(self, *args: Any, **kwargs: Any) -> Any:
        raise NotImplementedError

    def mcp_inspect(self, *args: Any, **kwargs: Any) -> Any:
        raise NotImplementedError

    def mcp_add(self, *args: Any, **kwargs: Any) -> Any:
        raise NotImplementedError

    def mcp_remove(self, *args: Any, **kwargs: Any) -> Any:
        raise NotImplementedError

    def mcp_load(self, *args: Any, **kwargs: Any) -> Any:
        raise NotImplementedError

    def mcp_unload(self, *args: Any, **kwargs: Any) -> Any:
        raise NotImplementedError

    def mcp_auth_status(self, *args: Any, **kwargs: Any) -> Any:
        raise NotImplementedError

    def mcp_auth_remove(self, *args: Any, **kwargs: Any) -> Any:
        raise NotImplementedError

    def list_volumes(self, sandbox: str | None = None, *, on_output: Any = None) -> list[Any]:
        raise NotImplementedError

    def remove_volumes(self, names: Any, *, on_output: Any = None) -> None:
        raise NotImplementedError

    def sandbox_env(self, sandbox: str, *, on_output: Any = None) -> list[tuple[str, str]]:
        raise NotImplementedError

    def list_dir(self, sandbox: str, path: str, *, on_output: Any = None) -> Any:
        raise NotImplementedError

    def read_file_tail(self, sandbox: str, path: str, limit: int, *, on_output: Any = None) -> Any:
        raise NotImplementedError

    def sandbox_curl(self, sandbox: str, url: str, *, on_output: Any = None) -> Any:
        raise NotImplementedError

    def sandbox_key_probe(
        self,
        sandbox: str,
        *,
        url: str,
        header: str | None,
        env: str | None,
        with_body: bool,
        on_output: Any = None,
    ) -> Any:
        raise NotImplementedError

    def sandbox_openssl(
        self,
        sandbox: str,
        host: str,
        port: int,
        *,
        proxy: str | None = None,
        on_output: Any = None,
    ) -> Any:
        raise NotImplementedError

    def sandbox_node(self, sandbox: str, url: str, *, on_output: Any = None) -> Any:
        raise NotImplementedError

    def sandbox_env_value(self, sandbox: str, env: str, *, on_output: Any = None) -> str | None:
        raise NotImplementedError

    def diagnose(self, *, on_output: Any = None) -> DiagnoseReport:
        raise NotImplementedError

    def list_ports(self, name: str, *, on_output: Any = None) -> list[PortMapping]:
        raise NotImplementedError

    def kit_builder_status(self, *, on_output: Any = None) -> KitBuilderStatus:
        raise NotImplementedError

    def kit_validate(
        self, path: str, *, offline: bool = False, on_output: Any = None
    ) -> KitValidateResult:
        raise NotImplementedError

    def build_kit(
        self,
        sandbox: str,
        kit_dir: str,
        *,
        env_extra: dict[str, str] | None = None,
        on_output: Any = None,
        cancel: threading.Event | None = None,
    ) -> BuildOutcome:
        raise NotImplementedError

    def run_checks(self, sandbox: str, script: str, *, on_output: Any = None) -> list[CheckResult]:
        raise NotImplementedError

    def stop_sandbox(self, name: str, *, on_output: Any = None) -> None:
        raise NotImplementedError

    def remove_sandbox(self, name: str, *, on_output: Any = None) -> None:
        raise NotImplementedError

    def template_save(
        self,
        sandbox: str,
        tag: str,
        *,
        output: str | None = None,
        on_output: Any = None,
    ) -> str:
        raise NotImplementedError

    def template_load(self, tar: str, *, on_output: Any = None) -> None:
        raise NotImplementedError

    def settings_list(self, *, on_output: Any = None) -> list[SettingEntry]:
        raise NotImplementedError

    def daemon_status(self, *, on_output: Any = None) -> DaemonStatus:
        raise NotImplementedError

    def daemon_start(self, *, detach: bool = True, on_output: Any = None) -> str:
        raise NotImplementedError

    def daemon_restart(self, *, on_output: Any = None) -> str:
        raise NotImplementedError

    def daemon_stop(self, *, on_output: Any = None) -> str:
        raise NotImplementedError

    def daemon_logs(self, limit: int = 100, *, on_output: Any = None) -> list[str]:
        raise NotImplementedError

    def daemon_logs_follow(
        self, *, on_output: Any = None, cancel: threading.Event | None = None
    ) -> None:
        raise NotImplementedError

    def df(self, *, on_output: Any = None) -> Any:
        raise NotImplementedError

    def prune(self, *, dry_run: bool, on_output: Any = None) -> Any:
        raise NotImplementedError

    def daemon_log_level(self, *, on_output: Any = None) -> dict[str, str]:
        raise NotImplementedError

    def daemon_log_level_set(self, target: str, level: str, *, on_output: Any = None) -> str:
        raise NotImplementedError

    def policy_init(self, mode: str, *, on_output: Any = None) -> str:
        raise NotImplementedError

    def policy_reset(self, *, force: bool = True, on_output: Any = None) -> str:
        raise NotImplementedError

    def policy_refresh(self, *, on_output: Any = None) -> str:
        raise NotImplementedError

    def settings_set(
        self, key: str, value: str | bool | int | float, *, on_output: Any = None
    ) -> str:
        raise NotImplementedError

    def settings_get(self, key: str, *, on_output: Any = None) -> SettingEntry:
        raise NotImplementedError

    def settings_unset(self, key: str, *, on_output: Any = None) -> str:
        raise NotImplementedError

    def setup_ssh(self, *, on_output: Any = None) -> None:
        raise NotImplementedError

    def remove_ssh(self, *, on_output: Any = None) -> None:
        raise NotImplementedError

    def policy_allow(
        self,
        resources: object,
        *,
        sandbox: str | None = None,
        protocol: str | None = None,
    ) -> str:
        raise NotImplementedError

    def policy_deny(
        self,
        resources: object,
        *,
        sandbox: str | None = None,
        protocol: str | None = None,
    ) -> str:
        raise NotImplementedError

    def policy_remove(
        self,
        *,
        rule_id: str | None = None,
        resource: str | None = None,
        sandbox: str | None = None,
    ) -> str:
        raise NotImplementedError

    def policy_log_for(self, sandbox: str | None, limit: int) -> PolicyLog:
        raise NotImplementedError

    def list_all_templates(self, *, on_output: Any = None) -> list[TemplateImage]:
        raise NotImplementedError

    def create_from_template(
        self,
        sandbox: str,
        reference: str,
        *,
        template_pull: str = "never",
        env_extra: dict[str, str] | None = None,
        on_output: Any = None,
    ) -> None:
        raise NotImplementedError

    def template_remove(self, reference: str, *, on_output: Any = None) -> None:
        raise NotImplementedError

    def create_sandbox(
        self,
        name: str,
        *,
        template: str | None,
        template_pull: str = "never",
        agent: str = "shell",
        workspaces: Any = (),
        env: Any = None,
        cpus: int | None = None,
        memory: str | None = None,
        publish: Any = (),
        skills: Any = None,
        on_output: Any = None,
    ) -> SandboxInfo:
        raise NotImplementedError

    def start_sandbox(self, name: str, *, on_output: Any = None) -> None:
        raise NotImplementedError

    def publish_port(self, name: str, spec: str, *, on_output: Any = None) -> list[PortMapping]:
        raise NotImplementedError

    def unpublish_port(self, name: str, spec: str, *, on_output: Any = None) -> list[PortMapping]:
        raise NotImplementedError

    def wake_agent(self, sandbox: str, *, on_output: Any = None) -> None:
        raise NotImplementedError

    def set_agent_password(self, sandbox: str, value: str, *, on_output: Any = None) -> None:
        raise NotImplementedError

    def set_agent_server_port(self, sandbox: str, port: int, *, on_output: Any = None) -> None:
        raise NotImplementedError

    def agent_server_port(self, sandbox: str, *, on_output: Any = None) -> str:
        raise NotImplementedError

    def link_workspace(self, sandbox: str, target: str, *, on_output: Any = None) -> None:
        raise NotImplementedError

    def install_certificate_file(
        self,
        sandbox: str,
        file_name: str,
        pem: bytes,
        *,
        on_output: Any = None,
    ) -> None:
        raise NotImplementedError

    def update_ca_certificates(self, sandbox: str, *, on_output: Any = None) -> None:
        raise NotImplementedError

    def remove_certificate_file(
        self, sandbox: str, file_name: str, *, on_output: Any = None
    ) -> None:
        raise NotImplementedError

    def list_certificate_files(self, sandbox: str, *, on_output: Any = None) -> list[str]:
        raise NotImplementedError

    def verify_certificate(self, sandbox: str, cert_pem: bytes, *, on_output: Any = None) -> str:
        raise NotImplementedError

    def certificate_in_store(self, sandbox: str, file_name: str, *, on_output: Any = None) -> bool:
        raise NotImplementedError

    def write_agent_config(self, sandbox: str, content: bytes, *, on_output: Any = None) -> None:
        raise NotImplementedError

    def remove_agent_config(self, sandbox: str, *, on_output: Any = None) -> None:
        raise NotImplementedError

    def read_agent_config(self, sandbox: str, *, on_output: Any = None) -> str | None:
        raise NotImplementedError

    def stop_agent_server(self, sandbox: str, *, on_output: Any = None) -> None:
        raise NotImplementedError

    def agent_models(self, sandbox: str, *, on_output: Any = None) -> list[str]:
        raise NotImplementedError

    def sandbox_has_env(self, sandbox: str, env: str, *, on_output: Any = None) -> bool:
        raise NotImplementedError

    def cancel_active(self) -> int:
        raise NotImplementedError

    # Команды обслуживания (пакет 3.6): заглушке не нужны, как и остальные.
    def logout(self, *, on_output: Any = None) -> str:
        raise NotImplementedError

    def update(self, *, on_output: Any = None) -> str:
        raise NotImplementedError

    def reset(self, *, preserve_secrets: bool = False, on_output: Any = None) -> str:
        raise NotImplementedError


def _versions(client: str, server: str, state: str = "running") -> VersionInfo:
    return VersionInfo(
        client=ClientVersion(version=client),
        server=ServerVersion(version=server, state=state),
    )


def _ok_help(text: str = "") -> ProcessResult:
    return ProcessResult(
        exit_code=0, stdout=text or "Flags:\n  --json  output in JSON", stderr="", duration_ms=1
    )


def test_verified_version_uses_table_without_warnings(tmp_path: Path) -> None:
    capabilities = Capabilities(
        client=_StubClient(_versions("v0.56.0", "v0.56.0")), cache_dir=tmp_path
    )

    snapshot = capabilities.discover()

    assert snapshot.checked_via == "table"
    assert snapshot.warnings == []
    assert snapshot.daemon_ready is True
    assert snapshot.has(KEY_PORT_GROUP)
    assert snapshot.has(KEY_VERSION_JSON)
    assert snapshot.capabilities == dict(table_capabilities("v0.56.0") or {})


def test_version_outside_verified_range_warns_and_probes_help(tmp_path: Path) -> None:
    calls: list[tuple[str, ...]] = []

    def probe(args: Any) -> ProcessResult:
        calls.append(tuple(args))
        return _ok_help()

    capabilities = Capabilities(
        client=_StubClient(_versions("v0.99.0", "v0.99.0")),
        probe=probe,
        cache_dir=tmp_path,
    )

    snapshot = capabilities.discover()

    codes = [warning.code for warning in snapshot.warnings]
    assert codes == ["sbx.version_unverified"]
    assert snapshot.checked_via == "help"
    assert set(snapshot.capabilities) == {probe.key for probe in PROBES}
    assert snapshot.capabilities[KEY_PORT_GROUP] is True
    assert len(calls) == len(PROBES)


def test_table_entry_wins_over_cache(tmp_path: Path) -> None:
    """P9: запись таблицы по версии первична; кеш хранит только пробы справки."""
    cache_dir = tmp_path / "capabilities"
    cache_dir.mkdir()
    (cache_dir / "v0.56.0.json").write_text(
        json.dumps(
            {
                "version": "v0.56.0",
                "recordedAt": "2026-12-14T16:00:00Z",
                "checkedVia": "help",
                "capabilities": dict.fromkeys((KEY_PORT_GROUP, KEY_VERSION_JSON), False),
            }
        ),
        encoding="utf-8",
    )
    capabilities = Capabilities(
        client=_StubClient(_versions("v0.56.0", "v0.56.0")), cache_dir=tmp_path
    )

    snapshot = capabilities.discover()

    assert snapshot.checked_via == "table"
    assert snapshot.has(KEY_PORT_GROUP) is True
    assert snapshot.has(KEY_VERSION_JSON) is True
    assert snapshot.cached_from is None


def test_probe_flag_matching_respects_word_boundaries(tmp_path: Path) -> None:
    """P9: ``--env-file`` в справке не выдаёт возможность ``--env``."""
    capabilities = Capabilities(
        client=_StubClient(_versions("v0.99.0", "v0.99.0")),
        probe=lambda _args: _ok_help("Flags:\n  --env-file FILE  restrict env"),
        cache_dir=tmp_path,
    )

    snapshot = capabilities.discover()

    assert snapshot.capabilities[KEY_EXEC_ENV] is False

    exact = Capabilities(
        client=_StubClient(_versions("v0.99.0", "v0.99.0")),
        probe=lambda _args: _ok_help("Flags:\n  --env ENV  set env var"),
    )
    assert exact.discover().capabilities[KEY_EXEC_ENV] is True


def test_probe_budget_disables_remaining_capabilities(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """P9: пробы справки идут под общим бюджетом — исчерпан, остальные недоступны."""
    from sbx_studio.sbx import capabilities as capabilities_module

    calls: list[tuple[str, ...]] = []

    def slow_probe(args: Any) -> ProcessResult:
        calls.append(tuple(args))
        time.sleep(0.1)
        return _ok_help()

    monkeypatch.setattr(capabilities_module, "PROBE_BUDGET_S", 0.25)
    capabilities = Capabilities(
        client=_StubClient(_versions("v0.99.0", "v0.99.0")),
        probe=slow_probe,
        cache_dir=tmp_path,
    )

    snapshot = capabilities.discover()

    assert len(calls) < len(PROBES)  # бюджет остановил серию до конца
    assert any(value is False for value in snapshot.capabilities.values())
    assert snapshot.capabilities[KEY_PORT_GROUP] is True  # первая проба успела до бюджета


def test_daemon_ready_is_computed_fresh_on_request(tmp_path: Path) -> None:
    """P9: daemon_ready() пересчитывается новым вызовом version(), не из снимка."""
    versions = [_versions("v0.56.0", "v0.56.0", state="stopped"), _versions("v0.56.0", "v0.56.0")]
    client = _StubClient(versions[0])
    capabilities = Capabilities(client=client, cache_dir=tmp_path)

    snapshot = capabilities.discover()
    assert snapshot.daemon_ready is False  # на момент выявления демон остановлен
    assert capabilities.daemon_ready() is False

    client._version = versions[1]  # демон запустился уже после выявления

    assert capabilities.daemon_ready() is True


def test_probe_checks_required_flag_in_help_text(tmp_path: Path) -> None:
    def probe(args: Any) -> ProcessResult:
        # В справке нет --json: возможности JSON должны быть недоступны.
        return ProcessResult(
            exit_code=0,
            stdout="Usage: sbx policy log\nFlags:\n  -h, --help",
            stderr="",
            duration_ms=1,
        )

    capabilities = Capabilities(
        client=_StubClient(_versions("v0.99.0", "v0.99.0")),
        probe=probe,
        cache_dir=tmp_path,
    )

    snapshot = capabilities.discover()

    assert snapshot.capabilities[KEY_POLICY_LOG_JSON] is False
    assert snapshot.capabilities[KEY_PORT_GROUP] is True  # достаточно кода выхода 0


def test_failed_probe_disables_capability(tmp_path: Path) -> None:
    def probe(args: Any) -> ProcessResult:
        return ProcessResult(exit_code=2, stdout="", stderr="boom", duration_ms=1)

    capabilities = Capabilities(
        client=_StubClient(_versions("v0.99.0", "v0.99.0")),
        probe=probe,
        cache_dir=tmp_path,
    )

    snapshot = capabilities.discover()

    assert not any(snapshot.capabilities.values())


def test_capabilities_are_cached_per_client_version(tmp_path: Path) -> None:
    probe_calls: list[tuple[str, ...]] = []

    def probe(args: Any) -> ProcessResult:
        probe_calls.append(tuple(args))
        return _ok_help()

    first = Capabilities(
        client=_StubClient(_versions("v0.99.0", "v0.99.0")),
        probe=probe,
        cache_dir=tmp_path,
    )
    first.discover()
    assert len(probe_calls) == len(PROBES)  # пробы выполнены и закешированы

    second = Capabilities(
        client=_StubClient(_versions("v0.99.0", "v0.99.0")),
        probe=probe,
        cache_dir=tmp_path,
    )
    snapshot = second.discover()

    assert snapshot.checked_via == "cache"
    assert snapshot.cached_from is not None and snapshot.cached_from.is_file()
    assert len(probe_calls) == len(PROBES)  # при кеш-попадании пробы не повторяются


def test_cache_file_content_is_machine_readable(tmp_path: Path) -> None:
    capabilities = Capabilities(
        client=_StubClient(_versions("v0.99.0", "v0.99.0")),
        probe=lambda _args: _ok_help(),
        cache_dir=tmp_path,
    )
    capabilities.discover()

    cache_file = tmp_path / "capabilities" / "v0.99.0.json"
    assert cache_file.is_file()
    document = json.loads(cache_file.read_text(encoding="utf-8"))
    assert document["version"] == "v0.99.0"
    assert document["checkedVia"] == "help"
    assert isinstance(document["capabilities"], dict)
    assert document["recordedAt"].endswith("Z")


def test_unreadable_cache_is_rediscovered(tmp_path: Path) -> None:
    cache_dir = tmp_path / "capabilities"
    cache_dir.mkdir()
    (cache_dir / "v0.99.0.json").write_text("{broken", encoding="utf-8")

    capabilities = Capabilities(
        client=_StubClient(_versions("v0.99.0", "v0.99.0")),
        probe=lambda _args: _ok_help(),
        cache_dir=tmp_path,
    )

    snapshot = capabilities.discover()

    assert snapshot.checked_via == "help"


def test_version_mismatch_warns_and_daemon_not_ready(tmp_path: Path) -> None:
    """CH-19: клиент 0.55.2 против демона 0.56.0 — предупреждение, демону не доверяем."""
    capabilities = Capabilities(
        client=_StubClient(_versions("v0.55.2", "v0.56.0")), cache_dir=tmp_path
    )

    snapshot = capabilities.discover()

    codes = [warning.code for warning in snapshot.warnings]
    assert codes == ["sbx.version_mismatch"]
    assert snapshot.daemon_ready is False


def test_version_mismatch_also_outside_range_gives_two_warnings(tmp_path: Path) -> None:
    capabilities = Capabilities(
        client=_StubClient(_versions("v0.10.0", "v0.56.0")), cache_dir=tmp_path
    )

    snapshot = capabilities.discover()

    assert [warning.code for warning in snapshot.warnings] == [
        "sbx.version_mismatch",
        "sbx.version_unverified",
    ]


def test_stopped_daemon_is_reported(tmp_path: Path) -> None:
    capabilities = Capabilities(
        client=_StubClient(_versions("v0.56.0", "v0.56.0", state="stopped")),
        cache_dir=tmp_path,
    )

    snapshot = capabilities.discover()

    assert snapshot.warnings == []
    assert snapshot.daemon_ready is False


def test_discover_is_memoized_until_version_changes() -> None:
    versions = [_versions("v0.56.0", "v0.56.0"), _versions("v0.99.0", "v0.99.0")]
    client = _StubClient(versions[0])
    capabilities = Capabilities(client=client)

    first = capabilities.discover()
    second = capabilities.discover()

    assert first is second

    client._version = versions[1]
    forced = capabilities.discover(force=True)
    assert [warning.code for warning in forced.warnings] == ["sbx.version_unverified"]


def test_capability_table_helpers() -> None:
    assert parse_version("v0.56.0") == (0, 56, 0)
    assert parse_version("0.55.2") == (0, 55, 2)
    assert parse_version("garbage") is None
    assert is_verified("v0.56.0")
    assert is_verified("v0.55.2")
    assert not is_verified("v0.55.1")
    assert is_verified("v0.57.0")
    assert not is_verified("v0.58.0")
    assert table_capabilities("v0.55.2") is not None
    assert table_capabilities("v0.57.0") is not None
    assert table_capabilities("v0.54.0") is None


def test_has_flag_matches_word_boundaries() -> None:
    assert has_flag("Flags:\n  --env ENV  set variable", "--env")
    assert has_flag("Flags:\n  --env", "--env")
    assert not has_flag("Flags:\n  --env-file FILE  restrict env", "--env")
    assert not has_flag("Flags:\n  -h, --help", "--env")


def test_help_probe_runs_through_real_process(tmp_path: Path) -> None:
    """Стандартная проба запускает процесс: python -c печатает справку (без настоящего sbx)."""
    import sys

    from sbx_studio.platform.processes import ProcessRunner
    from sbx_studio.sbx.capabilities import make_help_probe

    runner = ProcessRunner()
    helper = tmp_path / "help_probe.py"
    helper.write_text("import sys; print('Flags:\\n  --json  output')", encoding="utf-8")

    probe: HelpProbe = make_help_probe(runner, [sys.executable, str(helper)])
    capabilities = Capabilities(
        client=_StubClient(_versions("v0.99.0", "v0.99.0")),
        probe=probe,
    )

    snapshot = capabilities.discover()

    assert snapshot.capabilities[KEY_PORT_GROUP] is True
    assert snapshot.capabilities[KEY_VERSION_JSON] is True


def test_stub_client_satisfies_api_protocol() -> None:
    """Заглушка типизирована как SbxApi: интерфейс клиента и подделки совпадает."""
    stub: SbxApi = _StubClient(_versions("v0.56.0", "v0.56.0"))
    assert isinstance(stub.version(), VersionInfo)


def test_warning_localized_has_params() -> None:
    warning = Localized(
        code="sbx.version_mismatch", params={"client": "v0.55.2", "server": "v0.56.0"}
    )
    assert warning.params["client"] == "v0.55.2"


@pytest.mark.parametrize(
    ("client", "server", "expected"),
    [("v0.55.2", "v0.55.2", True), ("v0.56.0", "v0.56.0", True), ("v0.55.2", "v0.56.0", False)],
)
def test_daemon_ready_matrix(tmp_path: Path, client: str, server: str, expected: bool) -> None:
    capabilities = Capabilities(client=_StubClient(_versions(client, server)), cache_dir=tmp_path)
    assert capabilities.discover().daemon_ready is expected
