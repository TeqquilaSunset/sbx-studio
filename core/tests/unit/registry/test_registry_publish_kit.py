"""Публикация кита v3 в OCI-хранилище: операция dist.push (T-3.1.10, CH-25)."""

from __future__ import annotations

import asyncio
import threading
import time
from pathlib import Path
from typing import Any, cast

from sbx_studio.library.models import Store
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.pipeline.ports import BuilderPort
from sbx_studio.platform.builder import BuilderState
from sbx_studio.platform.credentials import registry_password_key
from sbx_studio.registry.oci import PublishResult
from sbx_studio.registry.oci_layout import OCI_MANIFEST_MEDIA_TYPE
from sbx_studio.registry.operations import RegistryOperations
from sbx_studio.registry.publications import PublicationStore
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized
from unit.distribution.fakes import add_image, make_engine, make_library
from unit.profiles.fakes import FakeCredentials

DIGEST = "sha256:" + "a" * 64
OTHER_DIGEST = "sha256:" + "b" * 64
KIT_BYTES = b"oci-kit-tar"


def _store_document(
    kind: str = "oci",
    *,
    anonymous: bool = True,
    **overrides: Any,
) -> dict[str, Any]:
    if kind == "oci":
        document: dict[str, Any] = {
            "schema": 1,
            "title": "Corp Nexus",
            "kind": "oci",
            "endpoint": "nexus.corp.local:8443",
            "namespace": "sbx",
            "auth": {"method": "anonymous"}
            if anonymous
            else {"method": "credentials", "username": "deploy"},
        }
    else:
        document = {
            "schema": 1,
            "title": "Backup files",
            "kind": "file",
            "endpoint": "https://files.example.test",
            "namespace": "team",
            "auth": {"method": "anonymous"},
            "file": {"type": "nexus-raw", "repository": "sbx-raw"},
        }
    document.update(overrides)
    return document


class FakeKitBuilder:
    """Сборщик-заглушка: поднимает состояние и пишет OCI-layout тар кита."""

    def __init__(self) -> None:
        self.state = BuilderState(
            name="sbx-studio",
            exists=True,
            running=True,
            driver="docker-container",
        )
        self.ensure_calls = 0
        self.build_calls: list[dict[str, Any]] = []
        self.build_error: BaseException | None = None
        self.output = KIT_BYTES
        self.build_started = threading.Event()
        self.wait_for_cancel = False

    def ensure(self, *, on_output: Any = None) -> BuilderState:
        self.ensure_calls += 1
        if self.state.error is None and on_output is not None:
            on_output("stdout", "builder: docker buildx inspect --bootstrap")
        return self.state

    def builder_env(self) -> dict[str, str]:
        return {"BUILDX_BUILDER": "sbx-studio"}

    def build_kit_oci(
        self,
        kit_dir: Path,
        tag: str,
        dest: Path,
        *,
        on_output: Any = None,
        is_cancelled: Any = None,
    ) -> Path:
        self.build_calls.append({"kit_dir": Path(kit_dir), "tag": tag, "dest": Path(dest)})
        if self.wait_for_cancel:
            self.build_started.set()
            while is_cancelled is None or not is_cancelled():
                time.sleep(0.01)
            raise CodeError(
                ErrorBody(
                    code="builder.build_failed",
                    params={"exitCode": None, "reason": "cancelled"},
                    technical="kit build cancelled",
                )
            )
        if self.build_error is not None:
            raise self.build_error
        if on_output is not None:
            on_output("stderr", "#1 building kit")
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(self.output)
        return dest


class KitOciClient:
    """Подделка OCI-клиента для публикации кита."""

    def __init__(self) -> None:
        self.exists = False
        self.tag_calls: list[tuple[str, str]] = []
        self.publish_calls: list[dict[str, Any]] = []
        self.publish_error: BaseException | None = None
        self.publish_digest = DIGEST
        self.manifest_digest: str | None = DIGEST
        self.manifest_calls: list[tuple[str, str]] = []
        self.closed = 0
        self.publish_started: asyncio.Event | None = None

    async def aclose(self) -> None:
        self.closed += 1

    async def tag_exists(self, image: str, version: str, *, namespace: Any = None) -> bool:
        del namespace
        self.tag_calls.append((image, version))
        return self.exists

    async def publish(self, layout_tar_path: Path, image: str, version: str, **kwargs: Any) -> Any:
        tar = Path(layout_tar_path)
        self.publish_calls.append(
            {
                "image": image,
                "version": version,
                "tar": tar,
                "tar_exists": tar.is_file(),
                "tar_size": tar.stat().st_size if tar.is_file() else None,
                "namespace": kwargs.get("namespace"),
                "progress": callable(kwargs.get("progress")),
                "is_cancelled": callable(kwargs.get("is_cancelled")),
            }
        )
        progress = kwargs.get("progress")
        if progress is not None:
            progress(5, 10)
        if self.publish_error is not None:
            raise self.publish_error
        return PublishResult(
            image=image,
            version=version,
            tag=version,
            repository=f"sbx/{image}",
            digest=self.publish_digest,
            size=42,
            url=f"nexus.corp.local:8443/sbx/{image}:{version}",
            manifest_media_type=OCI_MANIFEST_MEDIA_TYPE,
            uploaded_blobs=1,
            skipped_blobs=0,
        )

    async def get_manifest_digest(
        self, image: str, version: str, *, namespace: Any = None
    ) -> str | None:
        del namespace
        self.manifest_calls.append((image, version))
        return self.manifest_digest


class ClientFactory:
    """Фабрика клиента хранилища: запоминает аргументы вызова."""

    def __init__(self, client: Any) -> None:
        self.client = client
        self.calls: list[tuple[Any, str | None, Path | None]] = []

    def __call__(self, store: Any, password: str | None, ca_file: Path | None) -> Any:
        self.calls.append((store, password, ca_file))
        return self.client


def _setup(
    tmp_path: Path,
    *,
    kind: str = "oci",
    anonymous: bool = True,
    credentials: FakeCredentials | None = None,
    client: Any = None,
    builder: Any = None,
    demo: bool = False,
    kit_dir: Any = None,
) -> tuple[RegistryOperations, Any, LibraryService, PublicationStore, Path, ClientFactory]:
    tmp_path.mkdir(parents=True, exist_ok=True)
    library = make_library(tmp_path)
    engine = make_engine(tmp_path)
    bound = library.current()
    bound.write_document("store", "corp", _store_document(kind, anonymous=anonymous), None)
    data_dir = tmp_path / "data"
    publications = PublicationStore(data_dir)
    resolved_client = client if client is not None else KitOciClient()
    factory = ClientFactory(resolved_client)
    operations = RegistryOperations(
        engine,
        library,
        object(),
        publications,
        credentials.as_store() if credentials is not None else None,
        client_provider=lambda: None,
        scrubber=engine.scrubber,
        demo=demo,
        data_dir=data_dir,
        store_client_factory=factory,
        kit_dir=kit_dir,
        builder=cast(BuilderPort | None, builder),
    )
    return operations, engine, library, publications, bound.root, factory


def _write_kit(library: LibraryService, image: str) -> Path:
    kit = library.current().root / ".studio" / "images" / image / "kit"
    kit.mkdir(parents=True, exist_ok=True)
    (kit / "kit.yaml").write_text("name: demo\n", encoding="utf-8")
    return kit


def _caught(action: Any) -> CodeError:
    try:
        action()
    except CodeError as error:
        return error
    raise AssertionError("expected CodeError")


async def _caught_async(action: Any) -> CodeError:
    try:
        await action()
    except CodeError as error:
        return error
    raise AssertionError("expected CodeError")


async def test_publish_kit_success_builds_pushes_verifies_and_cleans_up(tmp_path: Path) -> None:
    client = KitOciClient()
    builder = FakeKitBuilder()
    ops, engine, library, publications, root, factory = _setup(
        tmp_path, client=client, builder=builder
    )
    add_image(library, "dotnet10", "1.0.0")
    kit = _write_kit(library, "dotnet10")

    operation = await ops.submit_publish_kit("dotnet10", "corp")

    assert operation.type == "dist.push"
    assert operation.object == "corp"
    assert operation.queue_class == "store:corp"
    assert operation.title == Localized(
        code="op.dist.push",
        params={"store": "Corp Nexus", "image": "dotnet10", "version": "1.0.0"},
    )
    assert operation.params is None
    final = await engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    assert final.error is None
    assert [step.id for step in final.steps] == ["builder", "build", "push", "verify"]
    assert [step.title.code for step in final.steps] == [
        "step.dist.push.builder",
        "step.dist.push.build",
        "step.dist.push.push",
        "step.dist.push.verify",
    ]
    assert all(step.status is StepStatus.SUCCEEDED for step in final.steps)
    builder_step, build_step, push_step, verify_step = final.steps
    assert builder_step.detail == {"builder": "sbx-studio", "driver": "docker-container"}
    assert build_step.detail["tag"] == "dotnet10-kit:1.0.0"
    assert build_step.detail["size"] == len(KIT_BYTES)
    result = {
        "reference": "nexus.corp.local:8443/sbx/dotnet10-kit:1.0.0",
        "digest": DIGEST,
        "size": 42,
    }
    assert push_step.detail == result
    assert verify_step.detail == result
    assert final.progress is not None
    assert final.progress.unit == "bytes"
    assert final.progress.done == 5
    assert final.progress.total == 10
    assert final.progress.rate is not None

    assert builder.ensure_calls == 1
    assert len(builder.build_calls) == 1
    build_call = builder.build_calls[0]
    assert build_call["kit_dir"] == kit
    assert build_call["tag"] == "dotnet10-kit:1.0.0"
    assert build_call["dest"].name == "dotnet10-kit-1.0.0.oci.tar"
    assert not build_call["dest"].exists()  # временный тар удалён после операции

    assert client.tag_calls == [
        ("dotnet10-kit", "1.0.0"),
        ("dotnet10-kit", "1.0.0"),
    ]
    assert len(client.publish_calls) == 1
    published = client.publish_calls[0]
    assert published["image"] == "dotnet10-kit"
    assert published["version"] == "1.0.0"
    assert published["tar_exists"] is True
    assert published["tar_size"] == len(KIT_BYTES)
    assert published["progress"] is True
    assert published["is_cancelled"] is True
    assert client.manifest_calls == [("dotnet10-kit", "1.0.0")]

    records = publications.list_records(library_id=library.current().id)
    assert records == []

    log = engine.logs.read_text(operation.id)
    assert "builder: docker buildx inspect --bootstrap" in log
    assert "[stderr] #1 building kit" in log
    assert "building kit image dotnet10-kit:1.0.0 from rendered kit" in log
    assert "built kit image dotnet10-kit:1.0.0 in " in log
    assert "uploaded kit image dotnet10-kit:1.0.0 to store corp" in log
    assert "published kit image dotnet10-kit:1.0.0 to store corp" in log
    assert str(root) not in log
    assert len(factory.calls) == 2
    assert not (root.parent / "data" / "registry" / "tmp").exists() or (
        list((root.parent / "data" / "registry" / "tmp").iterdir()) == []
    )


async def test_publish_kit_uses_injected_kit_dir(tmp_path: Path) -> None:
    client = KitOciClient()
    builder = FakeKitBuilder()
    kits_root = tmp_path / "kits"
    kit = kits_root / "dotnet10" / "kit"
    kit.mkdir(parents=True)
    (kit / "kit.yaml").write_text("name: demo\n", encoding="utf-8")
    ops, engine, library, _publications, _root, _factory = _setup(
        tmp_path,
        client=client,
        builder=builder,
        kit_dir=lambda name: kits_root / name / "kit",
    )
    add_image(library, "dotnet10", "1.0.0")

    operation = await ops.submit_publish_kit("dotnet10", "corp")
    final = await engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    assert builder.build_calls[0]["kit_dir"] == kit


async def test_publish_kit_validations_and_errors(tmp_path: Path) -> None:
    client = KitOciClient()
    builder = FakeKitBuilder()
    ops, _engine, library, _publications, _root, _factory = _setup(
        tmp_path, client=client, builder=builder
    )
    add_image(library, "dotnet10", "1.0.0")

    missing_store = await _caught_async(lambda: ops.submit_publish_kit("dotnet10", "ghost"))
    assert missing_store.body.code == "store.not_found"
    assert missing_store.body.params == {"value": "ghost"}

    missing_image = await _caught_async(lambda: ops.submit_publish_kit("ghost", "corp"))
    assert missing_image.body.code == "render.image_not_found"
    assert missing_image.body.params == {"name": "ghost"}

    not_rendered = await _caught_async(lambda: ops.submit_publish_kit("dotnet10", "corp"))
    assert not_rendered.body.code == "render.not_rendered"
    assert not_rendered.body.params == {"name": "dotnet10"}
    assert not_rendered.body.hints == ["render.hint.render_first"]

    _write_kit(library, "dotnet10")
    unconfirmed = await _caught_async(
        lambda: ops.submit_publish_kit("dotnet10", "corp", replace=True)
    )
    assert unconfirmed.body.code == "store.replace_unconfirmed"
    assert unconfirmed.body.params == {"image": "dotnet10-kit", "version": "1.0.0"}
    assert unconfirmed.body.hints == ["store.hint.replace_unconfirmed"]
    wrong_confirm = await _caught_async(
        lambda: ops.submit_publish_kit("dotnet10", "corp", replace=True, confirmed_tag="2.0.0")
    )
    assert wrong_confirm.body.code == "store.replace_unconfirmed"

    client.exists = True
    exists = await _caught_async(lambda: ops.submit_publish_kit("dotnet10", "corp"))
    assert exists.body.code == "store.tag_exists"
    assert exists.body.params == {"image": "dotnet10-kit", "version": "1.0.0"}
    assert exists.body.hints == ["store.hint.tag_exists"]

    file_ops, _engine2, file_library, _pubs2, _root2, _factory2 = _setup(
        tmp_path / "file", kind="file", client=KitOciClient(), builder=FakeKitBuilder()
    )
    add_image(file_library, "dotnet10", "1.0.0")
    _write_kit(file_library, "dotnet10")
    unsupported = await _caught_async(lambda: file_ops.submit_publish_kit("dotnet10", "corp"))
    assert unsupported.body.code == "store.kind_unsupported"
    assert unsupported.body.params == {"kind": "file"}

    no_builder_ops, _engine3, no_builder_library, _pubs3, _root3, _factory3 = _setup(
        tmp_path / "nobuilder", client=KitOciClient(), builder=None
    )
    add_image(no_builder_library, "dotnet10", "1.0.0")
    _write_kit(no_builder_library, "dotnet10")
    no_builder = await _caught_async(lambda: no_builder_ops.submit_publish_kit("dotnet10", "corp"))
    assert no_builder.body.code == "builder.docker_missing"
    assert no_builder.body.hints == ["builder.hint.install_docker"]

    demo_ops, _engine4, demo_library, _pubs4, _root4, _factory4 = _setup(
        tmp_path / "demo", client=KitOciClient(), builder=FakeKitBuilder(), demo=True
    )
    add_image(demo_library, "dotnet10", "1.0.0")
    _write_kit(demo_library, "dotnet10")
    demo = await _caught_async(lambda: demo_ops.submit_publish_kit("dotnet10", "corp"))
    assert demo.body.code == "system.demo"

    assert builder.build_calls == []


async def test_publish_kit_replace_skips_tag_check_and_publishes(tmp_path: Path) -> None:
    client = KitOciClient()
    client.exists = True
    builder = FakeKitBuilder()
    ops, engine, library, _publications, _root, _factory = _setup(
        tmp_path, client=client, builder=builder
    )
    add_image(library, "dotnet10", "1.0.0")
    _write_kit(library, "dotnet10")

    operation = await ops.submit_publish_kit(
        "dotnet10", "corp", replace=True, confirmed_tag="1.0.0"
    )
    final = await engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    assert client.tag_calls == []
    assert len(client.publish_calls) == 1


async def test_publish_kit_builder_state_error_fails_with_hint(tmp_path: Path) -> None:
    client = KitOciClient()
    builder = FakeKitBuilder()
    builder.state = BuilderState(
        name="sbx-studio",
        exists=False,
        running=False,
        driver=None,
        error=Localized(code="builder.daemon_unreachable"),
    )
    ops, engine, library, _publications, root, _factory = _setup(
        tmp_path, client=client, builder=builder
    )
    add_image(library, "dotnet10", "1.0.0")
    _write_kit(library, "dotnet10")

    operation = await ops.submit_publish_kit("dotnet10", "corp")
    final = await engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "builder.daemon_unreachable"
    assert final.error.hints == ["builder.hint.start_docker"]
    builder_step = next(step for step in final.steps if step.id == "builder")
    assert builder_step.status is StepStatus.FAILED
    assert builder.build_calls == []
    assert client.publish_calls == []
    assert not (root.parent / "data" / "registry" / "tmp").exists() or (
        list((root.parent / "data" / "registry" / "tmp").iterdir()) == []
    )


async def test_publish_kit_build_error_fails_and_cleans_temp(tmp_path: Path) -> None:
    client = KitOciClient()
    builder = FakeKitBuilder()
    builder.build_error = CodeError(
        ErrorBody(
            code="builder.build_failed",
            params={"exitCode": 1, "reason": "unknown"},
            technical="docker buildx build failed: exit=1",
        )
    )
    ops, engine, library, _publications, root, _factory = _setup(
        tmp_path, client=client, builder=builder
    )
    add_image(library, "dotnet10", "1.0.0")
    _write_kit(library, "dotnet10")

    operation = await ops.submit_publish_kit("dotnet10", "corp")
    final = await engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "builder.build_failed"
    build_step = next(step for step in final.steps if step.id == "build")
    assert build_step.status is StepStatus.FAILED
    assert client.publish_calls == []
    assert list((root.parent / "data" / "registry" / "tmp").glob("*")) == []


async def test_publish_kit_publish_error_and_verify_mismatch(tmp_path: Path) -> None:
    client = KitOciClient()
    client.publish_error = CodeError(
        ErrorBody(code="store.transfer_failed", technical="upload failed")
    )
    builder = FakeKitBuilder()
    ops, engine, library, _publications, _root, _factory = _setup(
        tmp_path, client=client, builder=builder
    )
    add_image(library, "dotnet10", "1.0.0")
    _write_kit(library, "dotnet10")

    operation = await ops.submit_publish_kit("dotnet10", "corp")
    final = await engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "store.transfer_failed"
    push_step = next(step for step in final.steps if step.id == "push")
    assert push_step.status is StepStatus.FAILED

    mismatch_client = KitOciClient()
    mismatch_client.manifest_digest = OTHER_DIGEST
    mismatch_ops, mismatch_engine, mismatch_library, _pubs, _root, _factory = _setup(
        tmp_path / "mismatch", client=mismatch_client, builder=FakeKitBuilder()
    )
    add_image(mismatch_library, "dotnet10", "1.0.0")
    _write_kit(mismatch_library, "dotnet10")

    mismatch_op = await mismatch_ops.submit_publish_kit("dotnet10", "corp")
    mismatch_final = await mismatch_engine.wait_terminal(mismatch_op.id)

    assert mismatch_final.status is OperationStatus.FAILED
    assert mismatch_final.error is not None
    assert mismatch_final.error.code == "store.digest_mismatch"
    assert mismatch_final.error.params == {"expected": DIGEST, "actual": OTHER_DIGEST}
    statuses = {step.id: step.status for step in mismatch_final.steps}
    assert statuses["push"] is StepStatus.SUCCEEDED
    assert statuses["verify"] is StepStatus.FAILED

    missing_client = KitOciClient()
    missing_client.manifest_digest = None
    missing_ops, missing_engine, missing_library, _pubs2, _root2, _factory2 = _setup(
        tmp_path / "missing", client=missing_client, builder=FakeKitBuilder()
    )
    add_image(missing_library, "dotnet10", "1.0.0")
    _write_kit(missing_library, "dotnet10")

    missing_op = await missing_ops.submit_publish_kit("dotnet10", "corp")
    missing_final = await missing_engine.wait_terminal(missing_op.id)

    assert missing_final.status is OperationStatus.FAILED
    assert missing_final.error is not None
    assert missing_final.error.code == "store.transfer_failed"
    assert missing_final.error.params == {"operation": "verify"}


async def test_publish_kit_cancel_during_build_interrupts_and_cleans(tmp_path: Path) -> None:
    client = KitOciClient()
    builder = FakeKitBuilder()
    builder.wait_for_cancel = True
    ops, engine, library, _publications, root, _factory = _setup(
        tmp_path, client=client, builder=builder
    )
    add_image(library, "dotnet10", "1.0.0")
    _write_kit(library, "dotnet10")

    operation = await ops.submit_publish_kit("dotnet10", "corp")
    deadline = time.monotonic() + 4.0
    while not builder.build_started.is_set():
        if time.monotonic() > deadline:
            raise AssertionError("build did not start")
        await asyncio.sleep(0.01)
    engine.cancel(operation.id)
    final = await engine.wait_terminal(operation.id, timeout=5.0)

    assert final.status is OperationStatus.INTERRUPTED
    assert final.error is not None and final.error.code == "op.cancelled"
    assert builder.build_calls
    assert client.publish_calls == []
    assert list((root.parent / "data" / "registry" / "tmp").glob("*")) == []


async def test_publish_kit_cancel_during_push_interrupts_and_cleans(tmp_path: Path) -> None:
    client = KitOciClient()
    builder = FakeKitBuilder()
    publish_started = asyncio.Event()

    async def publish_wait(*args: Any, **kwargs: Any) -> Any:
        tar = Path(args[0])
        client.publish_calls.append(
            {"image": args[1], "version": args[2], "tar": tar, "tar_exists": tar.is_file()}
        )
        publish_started.set()
        is_cancelled = kwargs.get("is_cancelled")
        while is_cancelled is not None and not is_cancelled():
            await asyncio.sleep(0.01)
        raise CodeError(ErrorBody(code="store.transfer_cancelled", technical="cancelled"))

    client.publish = publish_wait  # type: ignore[method-assign]
    ops, engine, library, _publications, root, _factory = _setup(
        tmp_path, client=client, builder=builder
    )
    add_image(library, "dotnet10", "1.0.0")
    _write_kit(library, "dotnet10")

    operation = await ops.submit_publish_kit("dotnet10", "corp")
    await asyncio.wait_for(publish_started.wait(), timeout=4.0)
    engine.cancel(operation.id)
    final = await engine.wait_terminal(operation.id, timeout=5.0)

    assert final.status is OperationStatus.INTERRUPTED
    assert final.error is not None and final.error.code == "op.cancelled"
    assert len(client.publish_calls) == 1
    assert list((root.parent / "data" / "registry" / "tmp").glob("*")) == []


async def test_publish_kit_secret_is_not_leaked(tmp_path: Path) -> None:
    marker = "kit-publish-secret-MARKER-9876543210"
    credentials = FakeCredentials()
    credentials.data[registry_password_key("corp")] = marker
    client = KitOciClient()
    client.publish_error = CodeError(
        ErrorBody(
            code="store.transfer_failed",
            params={"token": marker, "operation": "upload"},
            technical=f"upload failed for password {marker}",
            hints=["store.hint.check_credentials"],
        )
    )
    builder = FakeKitBuilder()
    ops, engine, library, _publications, _root, factory = _setup(
        tmp_path,
        anonymous=False,
        credentials=credentials,
        client=client,
        builder=builder,
    )
    add_image(library, "dotnet10", "1.0.0")
    _write_kit(library, "dotnet10")

    operation = await ops.submit_publish_kit("dotnet10", "corp")
    final = await engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "store.transfer_failed"
    assert marker not in final.error.technical
    assert all(marker not in str(value) for value in final.error.params.values())
    assert final.params is None
    log = engine.logs.read_text(operation.id)
    assert marker not in log
    assert factory.calls
    assert all(call[1] == marker for call in factory.calls)
    assert isinstance(factory.calls[0][0], Store)
    assert ops._scrubber.contains_registered(marker) is False


async def test_publish_kit_docker_missing_state_adds_install_hint(tmp_path: Path) -> None:
    client = KitOciClient()
    builder = FakeKitBuilder()
    builder.state = BuilderState(
        name="sbx-studio",
        exists=False,
        running=False,
        driver=None,
        error=Localized(code="builder.docker_missing"),
    )
    ops, engine, library, _publications, _root, _factory = _setup(
        tmp_path, client=client, builder=builder
    )
    add_image(library, "dotnet10", "1.0.0")
    _write_kit(library, "dotnet10")

    operation = await ops.submit_publish_kit("dotnet10", "corp")
    final = await engine.wait_terminal(operation.id)

    assert final.error is not None
    assert final.error.code == "builder.docker_missing"
    assert final.error.hints == ["builder.hint.install_docker"]
