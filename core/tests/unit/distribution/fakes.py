"""Заглушки тестов раздачи: клиент sbx, библиотека, двигатель операций."""

from __future__ import annotations

import threading
from pathlib import Path
from typing import cast

from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import (
    ClientVersion,
    SandboxInfo,
    SandboxSummary,
    TemplateImage,
    VersionInfo,
)
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore


def make_engine(tmp_path: Path) -> OperationEngine:
    return OperationEngine(
        EventBus(),
        OperationLogs(tmp_path / "ops"),
        OperationHistory(tmp_path / "ops"),
        SecretScrubber(),
        cancel_grace=2.0,
    )


def make_library(tmp_path: Path) -> LibraryService:
    """Библиотека со стартовым набором (образ opencode 0.1.0)."""
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    library.create_library(tmp_path / "lib", "Test library")
    return library


def add_image(library: LibraryService, name: str, version: str = "1.0.0") -> None:
    """Дописывает простой образ оболочки в текущую библиотеку."""
    path = library.current().root / "images" / f"{name}.yaml"
    path.write_text(
        "schema: 1\n"
        f"title: Image {name}\n"
        f'version: "{version}"\n'
        "agent:\n"
        "  kind: shell\n"
        "network:\n"
        "  groups: []\n",
        encoding="utf-8",
    )


def template(
    repository: str = "docker.io/library/opencode",
    tag: str = "0.1.0",
    digest: str = "sha256:aaaa",
    *,
    size: int | None = 1024,
    flavor: str | None = "opencode",
    created_at: str = "2026-12-16T10:00:00Z",
) -> TemplateImage:
    return TemplateImage(
        id=digest,
        repository=repository,
        tag=tag,
        digest=digest,
        flavor=flavor,
        created_at=created_at,
        size=size,
    )


def sandbox_summary(name: str) -> SandboxSummary:
    return SandboxSummary(name=name, id=f"id-{name}", agent="shell", status="stopped")


class StubClient:
    """Клиент-заглушка раздачи: запоминает вызовы и меняет списки в памяти."""

    def __init__(self) -> None:
        self.templates: list[TemplateImage] = []
        self.sandboxes: list[SandboxSummary] = []
        self.infos: dict[str, SandboxInfo] = {}
        self.events: list[str] = []
        self.create_calls: list[tuple[str, str]] = []
        self.stop_calls: list[str] = []
        self.remove_calls: list[str] = []
        self.template_save_calls: list[tuple[str, str, str | None]] = []
        self.template_load_calls: list[str] = []
        self.template_remove_calls: list[str] = []
        self.inspect_calls: list[str] = []
        self.version_calls = 0
        self.list_templates_calls = 0
        self.list_sandboxes_calls = 0
        self.cancel_active_calls = 0
        self.version_info = VersionInfo(client=ClientVersion(version="v0.56.0"))
        self.version_error: Exception | None = None
        self.template_remove_error: Exception | None = None
        self.template_remove_applies = True
        self.template_save_content: bytes | None = b"tar-payload"
        self.template_save_error: Exception | None = None
        self.template_load_error: Exception | None = None
        self.load_adds_template: TemplateImage | None = None
        self.remove_error: Exception | None = None
        self.remove_callback: object | None = None
        self.create_error: Exception | None = None
        self.wait_cancel = False
        self.create_started = threading.Event()
        self.wait_save_cancel = False
        self.save_started = threading.Event()
        self._cancel_done = threading.Event()
        self._cancel_requested = threading.Event()

    def as_api(self) -> SbxApi:
        return cast(SbxApi, self)

    def version(self, *, on_output: object = None) -> VersionInfo:
        del on_output
        self.version_calls += 1
        if self.version_error is not None:
            raise self.version_error
        return self.version_info

    def list_all_templates(self, *, on_output: object = None) -> list[TemplateImage]:
        del on_output
        self.list_templates_calls += 1
        return [item.model_copy(deep=True) for item in self.templates]

    def list_sandboxes(self, *, on_output: object = None) -> list[SandboxSummary]:
        del on_output
        self.list_sandboxes_calls += 1
        return [item.model_copy(deep=True) for item in self.sandboxes]

    def inspect(self, name: str, *, on_output: object = None) -> SandboxInfo:
        del on_output
        self.inspect_calls.append(name)
        info = self.infos.get(name)
        if info is None:
            raise SbxError("sbx.demo_no_record", {"args": ["inspect", name]}, "no record")
        return info.model_copy(deep=True)

    def create_from_template(
        self,
        sandbox: str,
        reference: str,
        *,
        template_pull: str = "never",
        env_extra: dict[str, str] | None = None,
        on_output: object = None,
    ) -> None:
        del template_pull, env_extra, on_output
        self.create_calls.append((sandbox, reference))
        self.events.append("create_from_template")
        if self.wait_cancel:
            self.create_started.set()
            self._cancel_done.wait(timeout=5.0)
            if self._cancel_requested.is_set():
                raise SbxError("sbx.cancelled", {"args": ["create"]}, "fake create cancelled")
        if self.create_error is not None:
            raise self.create_error

    def stop_sandbox(self, name: str, *, on_output: object = None) -> None:
        del on_output
        self.stop_calls.append(name)
        self.events.append("stop_sandbox")

    def template_save(
        self,
        sandbox: str,
        tag: str,
        *,
        output: str | None = None,
        on_output: object = None,
    ) -> str:
        del on_output
        self.template_save_calls.append((sandbox, tag, output))
        self.events.append("template_save")
        if self.template_save_error is not None:
            raise self.template_save_error
        if output is not None and self.template_save_content is not None:
            path = Path(output)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(self.template_save_content)
        if self.wait_save_cancel:
            self.save_started.set()
            self._cancel_done.wait(timeout=5.0)
            if self._cancel_requested.is_set():
                raise SbxError("sbx.cancelled", {"args": ["template", "save"]}, "save cancelled")
        return f"docker.io/library/{tag}"

    def remove_sandbox(self, name: str, *, on_output: object = None) -> None:
        del on_output
        self.remove_calls.append(name)
        self.events.append("remove_sandbox")
        if callable(self.remove_callback):
            self.remove_callback(name)
        if self.remove_error is not None:
            raise self.remove_error

    def template_load(self, tar: str, *, on_output: object = None) -> None:
        del on_output
        self.template_load_calls.append(tar)
        self.events.append("template_load")
        if self.template_load_error is not None:
            raise self.template_load_error
        if self.load_adds_template is not None:
            self.templates.append(self.load_adds_template.model_copy(deep=True))

    def template_remove(self, reference: str, *, on_output: object = None) -> None:
        del on_output
        self.template_remove_calls.append(reference)
        self.events.append("template_remove")
        if self.template_remove_error is not None:
            raise self.template_remove_error
        if self.template_remove_applies:
            self.templates = [
                item for item in self.templates if f"{item.repository}:{item.tag}" != reference
            ]

    def cancel_active(self) -> int:
        self.cancel_active_calls += 1
        self._cancel_requested.set()
        self._cancel_done.set()
        return 1
