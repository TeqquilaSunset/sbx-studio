"""Параметры повтора, которые службы сохраняют в операциях (T-3.10.4, FR-OPS-05).

Каждая служба из перечня подаёт операцию через настоящий метод с заглушкой
двигателя: проверяются коды типов и точный состав `params` (без секретов).
"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

from sbx_studio.certificates.service import CertificateService
from sbx_studio.distribution.service import DistributionService
from sbx_studio.launch.service import LaunchService
from sbx_studio.ops.models import Operation, OperationStatus
from sbx_studio.pipeline.service import PipelineService
from sbx_studio.render.operations import RenderService
from sbx_studio.sandboxes.service import SandboxService
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized
from sbx_studio.store.settings import SettingsStore


class CaptureEngine:
    """Заглушка двигателя: записывает kwargs submit и возвращает операцию."""

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    def submit(
        self,
        handler: Any,
        *,
        type: str,  # noqa: A002 — имя параметра контракта двигателя
        title: Localized,
        object: str | None = None,  # noqa: A002
        queue_class: str | None = None,
        cancellable: bool = True,
        params: Any = None,
    ) -> Operation:
        del handler
        self.calls.append(
            {
                "type": type,
                "title": title,
                "object": object,
                "queue_class": queue_class,
                "cancellable": cancellable,
                "params": params,
            }
        )
        return Operation(
            id=f"op_{len(self.calls)}",
            type=type,
            status=OperationStatus.QUEUED,
            title=title,
            object=object,
            queue_class=queue_class,
            created_at=utcnow(),
            cancellable=cancellable,
            params=params,
        )


async def test_render_service_submits_params(tmp_path: Path) -> None:
    engine = CaptureEngine()
    library = SimpleNamespace(image=lambda name: object())
    service = RenderService(
        engine=cast(Any, engine),
        library=cast(Any, library),
        catalog=cast(Any, None),
        studio_dir=tmp_path,
    )

    await service.submit_render("demo")
    assert engine.calls[-1]["type"] == "image.render"
    assert engine.calls[-1]["params"] == {"name": "demo"}

    await service.submit_validate("demo")
    assert engine.calls[-1]["type"] == "image.validate"
    assert engine.calls[-1]["params"] == {"name": "demo"}

    await service.submit_library_check()
    assert engine.calls[-1]["type"] == "library.check"
    assert engine.calls[-1]["params"] == {}


async def test_pipeline_service_submits_build_params() -> None:
    engine = CaptureEngine()
    render = SimpleNamespace(
        ensure_image=lambda name: object(),
        validate_tool_overrides=lambda name, overrides: None,
    )
    service = PipelineService(
        engine=cast(Any, engine),
        render=cast(Any, render),
        client=cast(Any, object()),
        builder=None,
        scrubber=SecretScrubber(),
    )

    await service.submit_build("demo")
    assert engine.calls[-1]["type"] == "image.build"
    assert engine.calls[-1]["params"] == {
        "name": "demo",
        "template": True,
        "tool_overrides": {},
    }

    await service.submit_build("demo", template=False, tool_overrides={"opencode": "1.2.3"})
    assert engine.calls[-1]["type"] == "image.build"
    assert engine.calls[-1]["params"] == {
        "name": "demo",
        "template": False,
        "tool_overrides": {"opencode": "1.2.3"},
    }


def test_distribution_service_submits_params(tmp_path: Path) -> None:
    engine = CaptureEngine()

    class Bound:
        def __init__(self, root: Path) -> None:
            self.root = root

        def read_document(self, kind: str, name: str) -> Any:
            del kind, name
            return SimpleNamespace(model=object())

    class Library:
        def current(self) -> Bound:
            return Bound(tmp_path)

    service = DistributionService(
        engine=cast(Any, engine),
        client=cast(Any, object()),
        library=cast(Any, Library()),
        scrubber=SecretScrubber(),
    )

    service.submit_remove("docker.io/library/demo:1.0")
    assert engine.calls[-1]["type"] == "template.remove"
    assert engine.calls[-1]["params"] == {"reference": "docker.io/library/demo:1.0"}

    service.submit_export("demo")
    assert engine.calls[-1]["type"] == "image.export"
    assert engine.calls[-1]["params"] == {"name": "demo"}

    path = str(tmp_path / "demo.tar")
    service.submit_import(path)
    assert engine.calls[-1]["type"] == "template.load"
    assert engine.calls[-1]["params"] == {"path": path}

    dist = tmp_path / ".studio" / "dist"
    dist.mkdir(parents=True)
    tar = dist / "demo-1.0.0.tar"
    tar.write_bytes(b"tar")
    destination = tmp_path / "out"
    destination.mkdir()
    service.submit_copy(tar.name, str(destination), confirmed=True)
    assert engine.calls[-1]["type"] == "dist.copy"
    assert engine.calls[-1]["params"] == {
        "name": tar.name,
        "destination": str(destination),
        "confirmed": True,
    }

    service.submit_publish(
        names=[tar.name],
        repository="owner/repo",
        tag="v1.0.0",
        title="Demo",
        notes="Notes",
        replace=True,
        confirmed_tag="v1.0.0",
    )
    assert engine.calls[-1]["type"] == "dist.publish"
    # Замена релиза в историю не пишется: повтор публикации её не повторяет.
    assert engine.calls[-1]["params"] == {
        "names": [tar.name],
        "repository": "owner/repo",
        "tag": "v1.0.0",
        "title": "Demo",
        "notes": "Notes",
    }


def test_sandbox_service_submits_params(tmp_path: Path) -> None:
    engine = CaptureEngine()
    service = SandboxService(
        client=cast(Any, object()),
        engine=cast(Any, engine),
        settings=SettingsStore(tmp_path / "settings.json"),
    )

    service.submit_create(
        "demo",
        template="docker.io/library/demo:1.0",
        agent="opencode",
        workspaces=("/a", "/b"),
        env={"K": "V"},
        cpus=2,
        memory="4g",
        publish=("8080:80",),
    )
    assert engine.calls[-1]["type"] == "sandbox.create"
    assert engine.calls[-1]["params"] is None

    service.submit_start("demo")
    assert engine.calls[-1]["type"] == "sandbox.start"
    assert engine.calls[-1]["params"] == {"name": "demo"}

    service.submit_stop("demo", restart=True)
    assert engine.calls[-1]["type"] == "sandbox.stop"
    assert engine.calls[-1]["params"] == {"name": "demo", "restart": True}

    service.submit_remove("demo", confirm_name="demo", force=True)
    assert engine.calls[-1]["type"] == "sandbox.remove"
    assert engine.calls[-1]["params"] == {"name": "demo", "force": True}


def test_launch_service_submits_params() -> None:
    engine = CaptureEngine()
    profile = SimpleNamespace(
        id="prof-1",
        title="Демо",
        sandbox=SimpleNamespace(name="sbx-demo"),
        image="demo",
    )
    profiles = SimpleNamespace(require_profile=lambda profile_id: profile)
    service = LaunchService(
        profiles=cast(Any, profiles),
        client=cast(Any, object()),
        engine=cast(Any, engine),
        library=cast(Any, None),
    )

    service.submit("prof-1")
    assert engine.calls[-1]["type"] == "profile.launch"
    assert engine.calls[-1]["params"] == {"profile_id": "prof-1"}


def test_certificate_service_submits_tls_check_params() -> None:
    engine = CaptureEngine()
    service = CertificateService(
        engine=cast(Any, engine),
        library=cast(Any, None),
        client=cast(Any, object()),
    )
    cast(Any, service).find_provider = lambda name: None

    service.submit_tls_check("demo", "provider")
    assert engine.calls[-1]["type"] == "cert.tls_check"
    assert engine.calls[-1]["params"] == {"sandbox": "demo", "provider_name": "provider"}
