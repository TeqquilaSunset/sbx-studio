"""Заглушки тестов конвейера сборки: клиент sbx, сборщик, рендер, каталог кита."""

from __future__ import annotations

import asyncio
import hashlib
import json
import threading
from collections.abc import Mapping
from pathlib import Path
from typing import Any, cast

from sbx_studio.events.bus import EventBus
from sbx_studio.library.models import Image
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import StepStatus
from sbx_studio.platform.builder import BuilderState
from sbx_studio.platform.processes import OutputCallback
from sbx_studio.render.sources import SourceInputs
from sbx_studio.render.sources import source_inputs as build_source_inputs
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.build import BuildOutcome, CheckResult
from sbx_studio.sbx.models import SandboxInfo, TemplateImage
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, Issue
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized


def make_image(name: str = "demo", version: str = "1.0.0") -> Image:
    return Image.model_validate(
        {
            "schema_version": 1,
            "title": f"Image {name}",
            "version": version,
            "agent": {"kind": "shell"},
            "network": {"groups": []},
        }
    )


def make_engine(tmp_path: Path, cancel_grace: float = 2.0) -> OperationEngine:
    return OperationEngine(
        EventBus(),
        OperationLogs(tmp_path / "ops"),
        OperationHistory(tmp_path / "ops"),
        SecretScrubber(),
        cancel_grace=cancel_grace,
    )


class FakeRender:
    """Шлюз рендера-заглушка: пишет минимальные файлы кита и шаги рендера."""

    def __init__(
        self,
        studio_root: Path,
        *,
        image: Image | None = None,
        write_checks: bool = True,
        issues: list[Issue] | None = None,
        cached: set[str] | None = None,
    ) -> None:
        self.root = studio_root
        self.image = image or make_image()
        self.write_checks = write_checks
        self.issues = issues or []
        self.cached = cached or set()
        self.render_calls: list[str] = []
        self.render_overrides: list[dict[str, str] | None] = []
        self.ensure_calls: list[str] = []
        self.override_checks: list[tuple[str, dict[str, str]]] = []
        self.override_error: CodeError | None = None
        self.source_inputs_value: SourceInputs | None = None

    def ensure_image(self, name: str) -> Image:
        self.ensure_calls.append(name)
        return self.image.model_copy(update={"title": f"Image {name}"})

    def source_inputs(self, name: str) -> SourceInputs:
        del name
        if self.source_inputs_value is not None:
            return self.source_inputs_value
        return build_source_inputs(image=self.image, groups=[], provider=None, certificates=[])

    def validate_tool_overrides(self, name: str, overrides: Mapping[str, str]) -> None:
        self.override_checks.append((name, dict(overrides)))
        if self.override_error is not None:
            raise self.override_error

    def kit_dir(self, name: str) -> Path:
        return self.root / "images" / name / "kit"

    def report_path(self, name: str) -> Path:
        return self.kit_dir(name).parent / "report.json"

    def asset_cached(self, digest: str) -> bool:
        return digest in self.cached

    def asset_ready(self, name: str, target: str, digest: str, algorithm: str) -> bool:
        if digest in self.cached:
            return True
        placed = self.kit_dir(name) / target
        if not placed.is_file():
            return False
        return hashlib.sha256(placed.read_bytes()).hexdigest() == digest.lower()

    def validate_image(self, name: str) -> list[Issue]:
        return list(self.issues)

    async def run_in_operation(
        self,
        ctx: OperationContext,
        name: str,
        *,
        tool_overrides: Mapping[str, str] | None = None,
    ) -> None:
        self.render_calls.append(name)
        self.render_overrides.append(dict(tool_overrides) if tool_overrides else None)
        kit = self.kit_dir(name)
        kit.mkdir(parents=True, exist_ok=True)
        (kit / "kit.yaml").write_text("# kit\n", encoding="utf-8")
        if self.write_checks:
            (kit / "checks.sh").write_text("#!/bin/bash\n", encoding="utf-8")
        for step_id in ("load", "resolve", "render", "assets", "write", "verify"):
            ctx.step(step_id, Localized(code=f"step.render.{step_id}"), StepStatus.SUCCEEDED)
            await asyncio.sleep(0)

    def write_render_manifest(
        self,
        name: str,
        *,
        outputs: dict[str, str] | None = None,
        assets: list[dict[str, Any]] | None = None,
    ) -> None:
        kit = self.kit_dir(name)
        kit.mkdir(parents=True, exist_ok=True)
        manifest = {
            "schemaVersion": 1,
            "image": {"name": name},
            "inputs": {},
            "outputs": outputs if outputs is not None else {"kit.yaml": "sha"},
            "assets": assets or [],
        }
        (kit / "render.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )


class StubBuilder:
    """Сборщик-заглушка: поднимается или сразу возвращает ошибку состояния."""

    def __init__(self, state: BuilderState | None = None) -> None:
        self.state = state or BuilderState(
            name="sbx-studio",
            exists=True,
            running=True,
            driver="docker-container",
        )
        self.ensure_calls = 0
        self.env_calls = 0

    def ensure(self, *, on_output: OutputCallback | None = None) -> BuilderState:
        self.ensure_calls += 1
        if self.state.error is None and on_output is not None:
            on_output("stdout", "builder: docker buildx inspect --bootstrap")
        return self.state

    def builder_env(self) -> dict[str, str]:
        self.env_calls += 1
        return {"BUILDX_BUILDER": "sbx-studio"}


class StubClient:
    """Клиент-заглушка конвейера: записывает вызовы, управляет исходами."""

    def __init__(self) -> None:
        self.build_calls: list[tuple[str, str, dict[str, str] | None]] = []
        self.checks_calls: list[tuple[str, str]] = []
        self.stop_calls: list[str] = []
        self.remove_calls: list[str] = []
        self.template_save_calls: list[tuple[str, str, str | None]] = []
        self.create_from_template_calls: list[tuple[str, str]] = []
        self.inspect_calls: list[str] = []
        self.templates_calls = 0
        self.cancel_active_calls = 0
        self.build_outcome = BuildOutcome(kit_tag="kit-abcdef012345")
        self.checks: list[CheckResult] = [
            CheckResult(id="opencode-version", status="pass", detail="opencode v2.5.1")
        ]
        self.template_reference: str | None = None
        self.build_error: Exception | None = None
        self.checks_error: Exception | None = None
        self.create_from_template_error: Exception | None = None
        self.stop_error: Exception | None = None
        self.template_error: Exception | None = None
        self.remove_error: Exception | None = None
        self.inspect_error: Exception | None = None
        self.inspect_info = SandboxInfo(image_digest="sha256:digest")
        self.templates: list[TemplateImage] = []
        self.build_lines: list[tuple[str, str]] = []
        self.block_build = False
        self.build_started = threading.Event()
        self.build_release = threading.Event()
        self.wait_cancel = False
        self._cancel_done = threading.Event()
        self.events: list[str] = []

    def build_kit(
        self,
        sandbox: str,
        kit_dir: str,
        *,
        env_extra: dict[str, str] | None = None,
        on_output: OutputCallback | None = None,
        cancel: threading.Event | None = None,
    ) -> BuildOutcome:
        self.build_calls.append((sandbox, kit_dir, env_extra))
        self.events.append("build_kit")
        for stream, text in self.build_lines:
            if on_output is not None:
                on_output(stream, text)  # type: ignore[arg-type]
        if self.block_build:
            self.build_started.set()
            self.build_release.wait(timeout=5.0)
        if self.wait_cancel:
            self.build_started.set()
            self._cancel_done.wait(timeout=5.0)
            if cancel is not None and cancel.is_set():
                raise SbxError("sbx.cancelled", {"args": []}, "fake build cancelled")
        if self.build_error is not None:
            raise self.build_error
        return self.build_outcome

    def run_checks(
        self, sandbox: str, script: str, *, on_output: OutputCallback | None = None
    ) -> list[CheckResult]:
        self.checks_calls.append((sandbox, script))
        self.events.append("run_checks")
        if self.checks_error is not None:
            raise self.checks_error
        return [item.model_copy() for item in self.checks]

    def stop_sandbox(self, name: str, *, on_output: OutputCallback | None = None) -> None:
        self.stop_calls.append(name)
        self.events.append("stop_sandbox")
        if self.stop_error is not None:
            raise self.stop_error

    def remove_sandbox(self, name: str, *, on_output: OutputCallback | None = None) -> None:
        self.remove_calls.append(name)
        self.events.append("remove_sandbox")
        if self.remove_error is not None:
            raise self.remove_error

    def template_save(
        self,
        sandbox: str,
        tag: str,
        *,
        output: str | None = None,
        on_output: OutputCallback | None = None,
    ) -> str:
        self.template_save_calls.append((sandbox, tag, output))
        self.events.append("template_save")
        if self.template_error is not None:
            raise self.template_error
        return self.template_reference or f"docker.io/library/{tag}"

    def create_from_template(
        self,
        sandbox: str,
        reference: str,
        *,
        template_pull: str = "never",
        env_extra: dict[str, str] | None = None,
        on_output: OutputCallback | None = None,
    ) -> None:
        del template_pull, env_extra, on_output
        self.create_from_template_calls.append((sandbox, reference))
        self.events.append("create_from_template")
        if self.create_from_template_error is not None:
            raise self.create_from_template_error

    def template_load(self, tar: str, *, on_output: OutputCallback | None = None) -> None:
        del tar, on_output

    def inspect(self, name: str, *, on_output: OutputCallback | None = None) -> SandboxInfo:
        self.inspect_calls.append(name)
        if self.inspect_error is not None:
            raise self.inspect_error
        return self.inspect_info

    def list_all_templates(self, *, on_output: OutputCallback | None = None) -> list[TemplateImage]:
        self.templates_calls += 1
        return list(self.templates)

    def cancel_active(self) -> int:
        self.cancel_active_calls += 1
        self._cancel_done.set()
        return 1


def as_client(stub: StubClient) -> SbxApi:
    return cast(SbxApi, stub)
