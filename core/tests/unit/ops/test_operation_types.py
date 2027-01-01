"""Тесты реестра типов операций и заготовок под реестры (T-1.4.5, 4.5.8, 11.10)."""

from __future__ import annotations

import asyncio
from pathlib import Path

from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus
from sbx_studio.ops.types import default_registry
from sbx_studio.registry.base import StoreClient, Transfer
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized

TITLE = Localized(code="op.title.render", params={"image": "demo"})


def test_registry_contains_all_names_from_architecture() -> None:
    """В реестре все имена из 4.5.8; реализованные типы помечены."""
    registry = default_registry()
    expected = {
        "image.render",
        "image.validate",
        "image.build",
        "image.check",
        "image.export",
        "template.load",
        "template.remove",
        "sandbox.create",
        "sandbox.start",
        "sandbox.stop",
        "sandbox.remove",
        "sandbox.cleanup",
        "profile.launch",
        "profile.switch_release",
        "policy.apply",
        "policy.approval",
        "policy.init",
        "policy.refresh",
        "policy.rule",
        "policy.rule.remove",
        "settings.apply",
        # Остаток пакета 3.6 (T-3.6.2…T-3.6.11): типы внесены скелетом контракта.
        "system.disk_cleanup",
        "system.log_level",
        "system.diagnostics_export",
        "settings.unset",
        "secret.set",
        "secret.remove",
        "secret.check",
        # Пакет 3.8 (T-3.8.1…T-3.8.5): типы внесены скелетом контракта.
        "secret.import",
        "secret.oauth",
        "provider.switch",
        "cert.install",
        "cert.uninstall",
        "cert.tls_check",
        "cert.check",
        "company.apply",
        "dist.publish",
        "dist.copy",
        "dist.push",
        "store.check",
        "store.publish",
        "store.fetch",
        "system.login",
        "system.daemon.start",
        "system.daemon.restart",
        "system.daemon.stop",
        "system.reset",
        "system.logout",
        "system.update",
        "system.ssh_setup",
        "system.ssh_remove",
        "system.volume_remove",
        "state.backup",
        "state.restore",
        "mcp.auth",
        "mcp.auth_remove",
        "mcp.add",
        "mcp.load",
        "mcp.remove",
        "mcp.unload",
        "skills.add",
        "skills.import",
        "skills.update",
        "skills.remove",
        "library.check",
    }
    assert set(registry.names()) == expected

    implemented = [spec.name for spec in registry.implemented()]
    assert implemented == [
        "cert.install",
        "cert.tls_check",
        "cert.uninstall",
        "company.apply",
        "dist.copy",
        "dist.publish",
        "dist.push",
        "image.build",
        "image.check",
        "image.export",
        "image.render",
        "image.validate",
        "library.check",
        "mcp.add",
        "mcp.auth",
        "mcp.auth_remove",
        "mcp.load",
        "mcp.remove",
        "mcp.unload",
        "policy.apply",
        "policy.approval",
        "policy.init",
        "policy.refresh",
        "policy.rule",
        "policy.rule.remove",
        "profile.launch",
        "profile.switch_release",
        "provider.switch",
        "sandbox.cleanup",
        "sandbox.create",
        "sandbox.remove",
        "sandbox.start",
        "sandbox.stop",
        "secret.check",
        "secret.import",
        "secret.oauth",
        "secret.remove",
        "secret.set",
        "settings.apply",
        "settings.unset",
        "skills.add",
        "skills.import",
        "skills.remove",
        "skills.update",
        "store.check",
        "store.fetch",
        "store.publish",
        "system.daemon.restart",
        "system.daemon.start",
        "system.daemon.stop",
        "system.diagnostics_export",
        "system.disk_cleanup",
        "system.log_level",
        "system.logout",
        "system.reset",
        "system.ssh_remove",
        "system.ssh_setup",
        "system.update",
        "system.volume_remove",
        "template.load",
        "template.remove",
    ]


def test_queue_class_is_derived_from_type() -> None:
    """Класс параллельности по типу: постоянный, из объекта или без класса (10.6.3)."""
    registry = default_registry()
    assert registry.require("image.build").queue_for(None) == "build"
    assert registry.require("image.check").queue_for(None) == "build"
    assert registry.require("image.render").queue_for("demo") == "render"
    assert registry.require("sandbox.cleanup").queue_for("web") == "sandbox:web"
    assert registry.require("template.load").queue_for(None) == "template"
    assert registry.require("sandbox.start").queue_for("web") == "sandbox:web"
    assert registry.require("sandbox.start").queue_for(None) is None
    assert registry.require("sandbox.create").queue_for("web") == "sandbox:web"
    assert registry.require("sandbox.stop").queue_for("web") == "sandbox:web"
    assert registry.require("sandbox.remove").queue_for("web") == "sandbox:web"
    assert registry.require("profile.switch_release").queue_for("web") == "sandbox:web"
    assert registry.require("store.fetch").queue_for("ghcr") == "store:ghcr"
    assert registry.require("dist.push").queue_for("nexus") == "store:nexus"
    assert registry.require("library.check").queue_for("main") == "library:main"
    assert registry.require("image.validate").queue_for(None) is None
    assert registry.require("policy.rule").queue_for("web") == "sandbox:web"
    assert registry.require("policy.rule.remove").queue_for("web") == "sandbox:web"
    assert registry.require("provider.switch").queue_for("web") == "sandbox:web"
    assert registry.require("system.volume_remove").queue_for("v1") == "volume:v1"
    assert registry.require("system.volume_remove").queue_for(None) is None
    for skill_type in ("skills.add", "skills.import", "skills.update", "skills.remove"):
        assert registry.require(skill_type).queue_for(None) == "skills"


def test_exclusive_key_is_derived_from_type_and_image() -> None:
    """Ключ взаимного исключения образа: только у рендера, сборки и проверки (10.6.3)."""
    registry = default_registry()
    for op_type in ("image.render", "image.build", "image.check"):
        spec = registry.require(op_type)
        assert spec.exclusive_for("demo") == "image:demo"
        assert spec.exclusive_for(None) is None
    assert registry.require("image.validate").exclusive_for("demo") is None
    assert registry.require("image.export").exclusive_for("demo") is None
    assert registry.require("sandbox.start").exclusive_for("demo") is None


async def test_engine_uses_registry_queue_class_by_default(tmp_path: Path) -> None:
    """Двигатель берёт класс очереди из реестра типов, когда класс не передан."""
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
    )
    release = asyncio.Event()

    async def holder(ctx: OperationContext) -> None:
        await release.wait()

    op1 = engine.submit(holder, type="image.render", title=TITLE)
    op2 = engine.submit(holder, type="image.render", title=TITLE)
    assert op1.queue_class == "render"
    assert op2.queue_class == "render"
    assert op2.status is OperationStatus.QUEUED

    release.set()
    await engine.wait_terminal(op1.id)
    await engine.wait_terminal(op2.id)


def test_store_interfaces_are_protocols_only() -> None:
    """StoreClient и Transfer — интерфейсы без реализаций (11.10)."""
    assert hasattr(StoreClient, "check")
    assert hasattr(Transfer, "publish")
    assert hasattr(Transfer, "fetch")

    import inspect

    check = inspect.signature(StoreClient.check)
    publish = inspect.signature(Transfer.publish)
    fetch = inspect.signature(Transfer.fetch)
    assert list(check.parameters) == ["self", "ctx"]
    assert list(publish.parameters) == ["self", "ctx", "release"]
    assert list(fetch.parameters) == ["self", "ctx", "release"]
