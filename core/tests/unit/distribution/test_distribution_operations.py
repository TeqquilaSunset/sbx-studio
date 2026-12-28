"""Операции раздачи: удаление шаблона, экспорт тара, импорт тара."""

from __future__ import annotations

import asyncio
import json
import os
import re
import time
from pathlib import Path

import pytest

from sbx_studio.distribution.passport import (
    checksum_path_for,
    file_sha256,
    passport_path_for,
)
from sbx_studio.distribution.service import DistributionService
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.sbx.models import SandboxInfo
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber

from .fakes import (
    StubClient,
    add_image,
    make_engine,
    make_library,
    sandbox_summary,
    template,
)


def make_service(
    tmp_path: Path, *, client: StubClient | None = None
) -> tuple[DistributionService, StubClient]:
    client = client if client is not None else StubClient()
    service = DistributionService(
        engine=make_engine(tmp_path),
        client=client.as_api(),
        library=make_library(tmp_path),
        scrubber=SecretScrubber(),
    )
    return service, client


async def wait_event(event: object, timeout: float = 4.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if event.is_set():  # type: ignore[attr-defined]
            return
        await asyncio.sleep(0.01)
    raise AssertionError("event was not set in time")


# --- удаление шаблона --------------------------------------------------------


async def test_remove_unused_template(tmp_path: Path) -> None:
    service, client = make_service(tmp_path)
    ref = "docker.io/library/opencode:0.1.0"
    client.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]

    operation = service.submit_remove(ref)

    assert operation.type == "template.remove"
    assert operation.object == ref
    assert operation.queue_class == "template"
    assert operation.title.code == "op.template.remove"
    assert operation.title.params == {"reference": ref}
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    assert [step.id for step in final.steps] == ["check", "remove", "verify"]
    assert all(step.status is StepStatus.SUCCEEDED for step in final.steps)
    assert [step.title.code for step in final.steps] == [
        "step.templates.check",
        "step.templates.remove",
        "step.templates.verify",
    ]
    assert client.template_remove_calls == [ref]
    assert client.templates == []


async def test_remove_template_in_use_fails(tmp_path: Path) -> None:
    service, client = make_service(tmp_path)
    ref = "docker.io/library/opencode:0.1.0"
    client.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    client.sandboxes = [sandbox_summary("sbx-one"), sandbox_summary("sbx-two")]
    client.infos = {
        "sbx-one": SandboxInfo(name="sbx-one", image_digest="sha256:aaa"),
        "sbx-two": SandboxInfo(name="sbx-two", image_digest="sha256:other"),
    }

    operation = service.submit_remove(ref)
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "template.in_use"
    assert final.error.params == {"reference": ref, "sandboxes": "sbx-one"}
    check_step = next(step for step in final.steps if step.id == "check")
    assert check_step.status is StepStatus.FAILED
    assert client.template_remove_calls == []


async def test_remove_missing_template_fails(tmp_path: Path) -> None:
    service, client = make_service(tmp_path)
    ref = "docker.io/library/opencode:0.1.0"

    operation = service.submit_remove(ref)
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "template.not_found"
    assert final.error.params == {"reference": ref}
    check_step = next(step for step in final.steps if step.id == "check")
    assert check_step.status is StepStatus.FAILED
    assert client.template_remove_calls == []


async def test_remove_template_still_present_fails(tmp_path: Path) -> None:
    service, client = make_service(tmp_path)
    ref = "docker.io/library/opencode:0.1.0"
    client.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    client.template_remove_applies = False

    operation = service.submit_remove(ref)
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "template.not_removed"
    verify = next(step for step in final.steps if step.id == "verify")
    assert verify.status is StepStatus.FAILED


# --- экспорт тара ------------------------------------------------------------


async def test_export_writes_tar_checksum_and_passport(tmp_path: Path) -> None:
    service, client = make_service(tmp_path)
    ref = "docker.io/library/opencode:0.1.0"
    client.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    tar_path = service.dist_dir() / "opencode-0.1.0.tar"
    observed: dict[str, bool] = {}
    client.remove_callback = lambda _name: observed.update(
        checksum=checksum_path_for(tar_path).is_file(),
        passport=passport_path_for(tar_path).is_file(),
    )

    operation = service.submit_export("opencode")

    assert operation.type == "image.export"
    assert operation.object == "opencode"
    assert operation.title.code == "op.image.export"
    assert operation.title.params == {"name": "opencode"}
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    assert [step.id for step in final.steps] == ["create", "stop", "save", "passport"]
    assert all(step.status is StepStatus.SUCCEEDED for step in final.steps)
    assert [step.title.code for step in final.steps] == [
        "step.distribution.create",
        "step.distribution.stop",
        "step.distribution.save",
        "step.distribution.passport",
    ]
    sandbox = client.create_calls[0][0]
    assert client.create_calls == [(sandbox, ref)]
    assert sandbox.startswith("sbxstudio-export-opencode-")
    assert len(sandbox) <= 63
    suffix = re.sub(r"[^a-z0-9]", "", operation.id.lower())[-6:]
    assert sandbox.endswith(f"-{suffix}")
    assert client.events == [
        "create_from_template",
        "stop_sandbox",
        "template_save",
        "remove_sandbox",
    ]
    save_sandbox, save_tag, save_output = client.template_save_calls[0]
    assert (save_sandbox, save_tag) == (sandbox, "opencode:0.1.0")
    assert save_output is not None
    save_temp = Path(save_output)
    assert save_temp != tar_path
    assert save_temp.parent == tar_path.parent
    assert save_temp.name.endswith(".tmp.tar")
    assert not save_temp.exists()
    saved_step = next(step for step in final.steps if step.id == "save")
    assert saved_step.detail == {"tar": "opencode-0.1.0.tar"}
    assert client.remove_calls == [sandbox]
    assert observed == {"checksum": True, "passport": True}

    assert tar_path.is_file()
    assert tar_path.read_bytes() == b"tar-payload"
    digest = file_sha256(tar_path)
    checksum_path = checksum_path_for(tar_path)
    assert checksum_path.read_text(encoding="utf-8") == f"{digest}  opencode-0.1.0.tar\n"
    assert file_sha256(tar_path) == digest
    passport_path = passport_path_for(tar_path)
    stored = json.loads(passport_path.read_text(encoding="utf-8"))
    assert stored["schema"] == 1
    assert stored["image"] == "opencode"
    assert stored["version"] == "0.1.0"
    assert stored["title"] == "OpenCode"
    assert stored["agentKind"] == "opencode"
    assert stored["agentRelease"] is None
    assert stored["serverPort"] == 4096
    assert stored["networkAllow"] == sorted(stored["networkAllow"])
    assert "opencode.ai:443" in stored["networkAllow"]
    assert stored["env"] == []
    assert stored["provider"] is None
    assert stored["certificates"] == []
    assert stored["sbxVersion"] == "v0.56.0"
    assert stored["librarySchema"] == 1
    assert stored["createdAt"].endswith("Z")
    assert stored["size"] == len(b"tar-payload")
    assert stored["sha256"] == digest
    assert stored["template"] == ref
    assert stored["tar"] == "opencode-0.1.0.tar"
    log = service.engine.logs.read_text(operation.id)
    assert f"sha256 {digest[:12]}…" in log


async def test_export_cancel_during_save_keeps_previous_release(tmp_path: Path) -> None:
    service, client = make_service(tmp_path)
    client.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    dist = service.dist_dir()
    dist.mkdir(parents=True, exist_ok=True)
    tar_path = dist / "opencode-0.1.0.tar"
    checksum_path = checksum_path_for(tar_path)
    passport_path = passport_path_for(tar_path)
    tar_path.write_bytes(b"old-tar")
    checksum_path.write_text("a" * 64 + "  opencode-0.1.0.tar\n", encoding="utf-8")
    passport_path.write_text('{"old": true}', encoding="utf-8")
    client.template_save_content = b"new-tar-content"
    client.wait_save_cancel = True

    operation = service.submit_export("opencode")
    await wait_event(client.save_started)
    service.engine.cancel(operation.id)
    final = await service.engine.wait_terminal(operation.id, timeout=5.0)

    assert final.status is OperationStatus.INTERRUPTED
    assert tar_path.read_bytes() == b"old-tar"
    assert checksum_path.read_text(encoding="utf-8") == "a" * 64 + "  opencode-0.1.0.tar\n"
    assert passport_path.read_text(encoding="utf-8") == '{"old": true}'
    assert sorted(path.name for path in dist.iterdir()) == sorted(
        [tar_path.name, checksum_path.name, passport_path.name]
    )
    save_output = client.template_save_calls[0][2]
    assert save_output is not None
    assert Path(save_output) != tar_path
    assert not Path(save_output).exists()


async def test_export_replace_failure_names_stage_and_cleans_temp(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service, client = make_service(tmp_path)
    client.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    original_replace = os.replace
    rejected = {"done": False}

    def selective_replace(source: str | os.PathLike[str], target: str | os.PathLike[str]) -> None:
        if not rejected["done"] and str(target).endswith(".tar.sha256"):
            rejected["done"] = True
            raise OSError("checksum target is locked")
        original_replace(source, target)

    monkeypatch.setattr(os, "replace", selective_replace)

    operation = service.submit_export("opencode")
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "tar.replace_failed"
    assert final.error.params == {"name": "opencode-0.1.0.tar", "stage": "checksum"}
    passport_step = next(step for step in final.steps if step.id == "passport")
    assert passport_step.status is StepStatus.FAILED
    log = service.engine.logs.read_text(operation.id)
    assert "cannot replace opencode-0.1.0.tar.sha256 at stage checksum" in log
    assert list(service.dist_dir().iterdir()) == []


@pytest.mark.parametrize(
    ("stage", "target_name"),
    [
        ("tar", "opencode-0.1.0.tar"),
        ("checksum", "opencode-0.1.0.tar.sha256"),
        ("passport", "opencode-0.1.0.txt"),
    ],
)
async def test_export_replace_failure_restores_previous_release(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    stage: str,
    target_name: str,
) -> None:
    service, client = make_service(tmp_path)
    client.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    dist = service.dist_dir()
    dist.mkdir(parents=True, exist_ok=True)
    tar_path = dist / "opencode-0.1.0.tar"
    checksum_path = checksum_path_for(tar_path)
    passport_path = passport_path_for(tar_path)
    tar_path.write_bytes(b"old-tar")
    checksum_path.write_text("old-checksum\n", encoding="utf-8")
    passport_path.write_text('{"old": true}', encoding="utf-8")
    client.template_save_content = b"new-tar-content"
    original_replace = os.replace
    locked = dist / target_name

    def failing_replace(source: str | os.PathLike[str], target: str | os.PathLike[str]) -> None:
        target_path = Path(target)
        if target_path == locked and ".tmp" in Path(source).name:
            raise OSError("target is locked")
        original_replace(source, target)

    monkeypatch.setattr(os, "replace", failing_replace)

    operation = service.submit_export("opencode")
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None and final.error.code == "tar.replace_failed"
    assert final.error.params == {"name": tar_path.name, "stage": stage}
    assert tar_path.read_bytes() == b"old-tar"
    assert checksum_path.read_text(encoding="utf-8") == "old-checksum\n"
    assert passport_path.read_text(encoding="utf-8") == '{"old": true}'
    assert sorted(path.name for path in dist.iterdir()) == sorted(
        [tar_path.name, checksum_path.name, passport_path.name]
    )


async def test_export_success_replaces_previous_release_and_removes_backups(
    tmp_path: Path,
) -> None:
    service, client = make_service(tmp_path)
    client.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    dist = service.dist_dir()
    dist.mkdir(parents=True, exist_ok=True)
    tar_path = dist / "opencode-0.1.0.tar"
    checksum_path = checksum_path_for(tar_path)
    passport_path = passport_path_for(tar_path)
    tar_path.write_bytes(b"old-tar")
    checksum_path.write_text("old-checksum\n", encoding="utf-8")
    passport_path.write_text('{"old": true}', encoding="utf-8")
    client.template_save_content = b"new-tar-content"

    operation = service.submit_export("opencode")
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    assert tar_path.read_bytes() == b"new-tar-content"
    digest = file_sha256(tar_path)
    assert checksum_path.read_text(encoding="utf-8") == f"{digest}  {tar_path.name}\n"
    assert json.loads(passport_path.read_text(encoding="utf-8"))["sha256"] == digest
    assert sorted(path.name for path in dist.iterdir()) == sorted(
        [tar_path.name, checksum_path.name, passport_path.name]
    )


async def test_export_passport_lists_env_names_only(tmp_path: Path) -> None:
    service, client = make_service(tmp_path)
    add_image(service.library, "secretimg", "1.0.0")
    image_path = service.library.current().root / "images" / "secretimg.yaml"
    image_path.write_text(
        image_path.read_text(encoding="utf-8") + 'env:\n  MY_TOKEN: "hidden-value-123"\n',
        encoding="utf-8",
    )
    ref = "docker.io/library/secretimg:1.0.0"
    client.templates = [template("docker.io/library/secretimg", "1.0.0", "sha256:sec")]

    operation = service.submit_export("secretimg")
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    passport_path = service.dist_dir() / "secretimg-1.0.0.txt"
    text = passport_path.read_text(encoding="utf-8")
    stored = json.loads(text)
    assert stored["env"] == ["MY_TOKEN"]
    assert "hidden-value-123" not in text
    assert stored["template"] == ref


async def test_export_without_template_points_to_build(tmp_path: Path) -> None:
    service, client = make_service(tmp_path)
    ref = "docker.io/library/opencode:0.1.0"

    operation = service.submit_export("opencode")
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "template.not_found"
    assert final.error.params == {"reference": ref, "name": "opencode"}
    assert final.error.hints == ["template.hint.build_first"]
    assert client.create_calls == []
    assert not (service.dist_dir() / "opencode-0.1.0.tar").exists()


def test_export_unknown_image_is_not_found(tmp_path: Path) -> None:
    service, _ = make_service(tmp_path)

    with pytest.raises(CodeError) as error:
        service.submit_export("ghost")

    assert error.value.body.code == "render.image_not_found"
    assert error.value.body.params == {"name": "ghost"}


async def test_cancel_during_create_cleans_up_sandbox(tmp_path: Path) -> None:
    service, client = make_service(tmp_path)
    client.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    client.wait_cancel = True

    operation = service.submit_export("opencode")
    await wait_event(client.create_started)
    service.engine.cancel(operation.id)
    final = await service.engine.wait_terminal(operation.id, timeout=5.0)

    assert final.status is OperationStatus.INTERRUPTED
    assert final.error is not None and final.error.code == "op.cancelled"
    assert client.cancel_active_calls >= 1
    assert len(client.create_calls) == 1
    assert client.remove_calls == [client.create_calls[0][0]]
    assert client.template_save_calls == []
    assert not (service.dist_dir() / "opencode-0.1.0.tar").exists()


async def test_export_cleanup_failure_logs_warning(tmp_path: Path) -> None:
    service, client = make_service(tmp_path)
    client.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    client.remove_error = RuntimeError("remove failed")

    operation = service.submit_export("opencode")
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    log = service.engine.logs.read_text(operation.id)
    assert "could not remove export sandbox" in log
    assert "warning" in log


# --- импорт тара -------------------------------------------------------------


def write_tar(tmp_path: Path, name: str = "demo-1.0.0.tar", content: bytes = b"tar-data") -> Path:
    path = tmp_path / name
    path.write_bytes(content)
    return path


async def test_import_checksum_matches_and_loads(tmp_path: Path) -> None:
    service, client = make_service(tmp_path)
    path = write_tar(tmp_path)
    digest = file_sha256(path)
    checksum_path_for(path).write_text(f"{digest}  {path.name}\n", encoding="utf-8")
    client.load_adds_template = template("docker.io/library/demo", "1.0.0", "sha256:loaded")

    operation = service.submit_import(str(path))

    assert operation.type == "template.load"
    assert operation.object == str(path)
    assert operation.queue_class == "template"
    assert operation.title.code == "op.template.load"
    assert operation.title.params == {"name": "demo-1.0.0.tar"}
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    assert [step.id for step in final.steps] == ["check", "load", "verify", "image"]
    assert [step.status for step in final.steps] == [
        StepStatus.SUCCEEDED,
        StepStatus.SUCCEEDED,
        StepStatus.SUCCEEDED,
        StepStatus.SKIPPED,
    ]
    assert [step.title.code for step in final.steps] == [
        "step.distribution.check",
        "step.distribution.load",
        "step.distribution.verify",
        "step.store.fetch.image",
    ]
    assert client.template_load_calls == [str(path)]
    verify = next(step for step in final.steps if step.id == "verify")
    assert verify.detail == {"template": "docker.io/library/demo:1.0.0"}
    image_step = next(step for step in final.steps if step.id == "image")
    assert image_step.detail == {
        "reason": "no_passport",
        "hint": "template.hint.create_image",
    }


def write_passport_files(
    tmp_path: Path,
    *,
    image: str = "restored",
    version: str = "2.1.0",
    title: str = "Restored",
    agent_kind: str = "opencode",
    agent_release: str | None = "1.2.3",
    server_port: int = 8080,
    network_allow: list[str] | None = None,
) -> Path:
    """Тар с паспортом выпуска для импорта в библиотеку."""
    path = write_tar(tmp_path, f"{image}-{version}.tar")
    passport = {
        "schema": 1,
        "image": image,
        "version": version,
        "title": title,
        "agentKind": agent_kind,
        "agentRelease": agent_release,
        "serverPort": server_port,
        "networkAllow": sorted(
            network_allow
            if network_allow is not None
            else ["*.example.test:443", "other.test:8443"]
        ),
        "env": ["RESTORED_TOKEN"],
        "provider": None,
        "certificates": ["corp-ca"],
        "sbxVersion": "v0.56.0",
        "librarySchema": 1,
        "createdAt": "2026-12-16T10:00:00.000Z",
        "size": path.stat().st_size,
        "sha256": file_sha256(path),
        "template": f"docker.io/library/{image}:{version}",
        "tar": path.name,
    }
    passport_path_for(path).write_text(json.dumps(passport), encoding="utf-8")
    return path


async def test_import_with_passport_creates_library_image(tmp_path: Path) -> None:
    service, client = make_service(tmp_path)
    path = write_passport_files(tmp_path)
    client.load_adds_template = template("docker.io/library/restored", "2.1.0", "sha256:rest")

    operation = service.submit_import(str(path))
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    assert [step.id for step in final.steps] == ["check", "load", "verify", "image"]
    image_step = next(step for step in final.steps if step.id == "image")
    assert image_step.title.code == "step.store.fetch.image"
    assert image_step.status is StepStatus.SUCCEEDED
    assert image_step.detail == {"image": "restored", "created": True}
    image = service.library.current().read_document("image", "restored").model
    assert image.title == "Restored"
    assert image.version == "2.1.0"
    assert image.agent.kind == "opencode"
    assert image.agent.release == "1.2.3"
    assert image.server.port == 8080
    assert image.network.allow == ["*.example.test:443", "other.test:8443"]
    assert service.library.current().validate().ok


async def test_import_existing_image_requires_replace(tmp_path: Path) -> None:
    service, client = make_service(tmp_path)
    add_image(service.library, "restored", "1.0.0")
    path = write_passport_files(tmp_path)
    client.load_adds_template = template("docker.io/library/restored", "2.1.0", "sha256:rest")

    operation = service.submit_import(str(path))
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "image.already_exists"
    assert final.error.params == {"name": "restored"}
    image_step = next(step for step in final.steps if step.id == "image")
    assert image_step.status is StepStatus.FAILED
    unchanged = service.library.current().read_document("image", "restored").model
    assert unchanged.version == "1.0.0"
    assert unchanged.title == "Image restored"

    replaced = service.submit_import(str(path), replace=True)
    final_replace = await service.engine.wait_terminal(replaced.id)

    assert final_replace.status is OperationStatus.SUCCEEDED
    image_step = next(step for step in final_replace.steps if step.id == "image")
    assert image_step.detail == {"image": "restored", "created": False}
    updated = service.library.current().read_document("image", "restored").model
    assert updated.version == "2.1.0"
    assert updated.title == "Restored"
    assert updated.agent.kind == "opencode"
    assert updated.server.port == 8080
    assert updated.network.allow == ["*.example.test:443", "other.test:8443"]


async def test_import_without_passport_logs_and_skips_image(tmp_path: Path) -> None:
    service, client = make_service(tmp_path)
    path = write_tar(tmp_path, "restored-2.1.0.tar")
    client.load_adds_template = template("docker.io/library/restored", "2.1.0", "sha256:rest")

    operation = service.submit_import(str(path))
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    image_step = next(step for step in final.steps if step.id == "image")
    assert image_step.status is StepStatus.SKIPPED
    assert image_step.detail == {"reason": "no_passport", "hint": "template.hint.create_image"}
    log = service.engine.logs.read_text(operation.id)
    assert "passport is not found in tar; image is not created" in log
    assert not (service.library.current().root / "images" / "restored.yaml").exists()


async def test_import_checksum_mismatch_stops_before_load(tmp_path: Path) -> None:
    service, client = make_service(tmp_path)
    path = write_tar(tmp_path)
    expected = "0" * 64
    checksum_path_for(path).write_text(f"{expected}  {path.name}\n", encoding="utf-8")
    actual = file_sha256(path)

    operation = service.submit_import(str(path))
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "tar.checksum_mismatch"
    assert final.error.params == {"path": str(path), "expected": expected, "actual": actual}
    check_step = next(step for step in final.steps if step.id == "check")
    assert check_step.status is StepStatus.FAILED
    assert client.template_load_calls == []


async def test_import_broken_passport_is_warning_not_error(tmp_path: Path) -> None:
    service, client = make_service(tmp_path)
    path = write_tar(tmp_path)
    (tmp_path / "demo-1.0.0.txt").write_text("{broken", encoding="utf-8")
    client.load_adds_template = template("docker.io/library/demo", "1.0.0", "sha256:loaded")

    operation = service.submit_import(str(path))
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    assert client.template_load_calls == [str(path)]
    log = service.engine.logs.read_text(operation.id)
    assert "passport" in log
    assert "unreadable" in log
    assert "warning" in log


async def test_import_template_load_error_keeps_output_exit_code_and_hint(
    tmp_path: Path,
) -> None:
    service, client = make_service(tmp_path)
    path = write_tar(tmp_path)
    client.template_load_error = SbxError(
        "sbx.command_failed",
        {"args": ["template", "load", str(path)], "exitCode": 7},
        "template load: sbx exited with code 7",
        raw="error: invalid artifact: spec.yaml (or spec.yml) is required",
        exit_code=7,
    )

    operation = service.submit_import(str(path))
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "sbx.command_failed"
    assert final.error.output == "error: invalid artifact: spec.yaml (or spec.yml) is required"
    assert final.error.params["exitCode"] == 7
    assert final.error.hints == ["cli.kit_format_unsupported.action"]
    assert final.error.details[0].code == "cli.kit_format_unsupported.cause"
    load_step = next(step for step in final.steps if step.id == "load")
    assert load_step.status is StepStatus.FAILED


async def test_import_missing_template_fails_not_loaded(tmp_path: Path) -> None:
    service, client = make_service(tmp_path)
    path = write_tar(tmp_path)
    ref = "docker.io/library/demo:1.0.0"

    operation = service.submit_import(str(path))
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "template.not_loaded"
    assert final.error.params == {"reference": ref}
    load_step = next(step for step in final.steps if step.id == "load")
    verify_step = next(step for step in final.steps if step.id == "verify")
    assert load_step.status is StepStatus.SUCCEEDED
    assert verify_step.status is StepStatus.FAILED
    assert client.template_load_calls == [str(path)]


async def test_import_missing_or_invalid_path_fails(tmp_path: Path) -> None:
    service, client = make_service(tmp_path)
    missing = tmp_path / "missing.tar"

    operation = service.submit_import(str(missing))
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "tar.not_found"
    assert final.error.params == {"path": str(missing)}
    assert client.template_load_calls == []

    not_tar = tmp_path / "demo.zip"
    not_tar.write_bytes(b"x")
    operation2 = service.submit_import(str(not_tar))
    final2 = await service.engine.wait_terminal(operation2.id)
    assert final2.error is not None and final2.error.code == "tar.not_found"

    operation3 = service.submit_import("demo-1.0.0.tar")
    final3 = await service.engine.wait_terminal(operation3.id)
    assert final3.error is not None and final3.error.code == "tar.not_found"


async def test_import_uses_passport_template_reference(tmp_path: Path) -> None:
    service, client = make_service(tmp_path)
    path = write_tar(tmp_path, "weird-name.tar")
    passport = {
        "schema": 1,
        "image": "custom",
        "version": "2.0.0",
        "title": "Custom",
        "agentKind": "shell",
        "agentRelease": None,
        "serverPort": 4096,
        "networkAllow": [],
        "env": [],
        "provider": None,
        "certificates": [],
        "sbxVersion": "v0.56.0",
        "librarySchema": 1,
        "createdAt": "2026-12-16T10:00:00.000Z",
        "size": 4,
        "sha256": "0" * 64,
        "template": "docker.io/library/custom:2.0.0",
        "tar": "weird-name.tar",
    }
    (tmp_path / "weird-name.txt").write_text(json.dumps(passport), encoding="utf-8")
    client.load_adds_template = template("docker.io/library/custom", "2.0.0", "sha256:loaded")

    operation = service.submit_import(str(path))
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    verify = next(step for step in final.steps if step.id == "verify")
    assert verify.detail == {"template": "docker.io/library/custom:2.0.0"}


async def test_import_unparsed_name_skips_verification(tmp_path: Path) -> None:
    service, client = make_service(tmp_path)
    path = write_tar(tmp_path, "weird.tar")
    client.load_adds_template = None

    operation = service.submit_import(str(path))
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    verify = next(step for step in final.steps if step.id == "verify")
    assert verify.status is StepStatus.SKIPPED
    assert client.template_load_calls == [str(path)]
