"""Контракт маршрута публикации кита v3: POST /api/v1/images/{image_id}/kit/publish.

Маршрут подаёт операцию `dist.push` (очередь `store:<id>`); сборщик и OCI-клиент
подменены заглушками, чтобы не запускать Docker и не ходить в сеть.
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any, cast

from fastapi import APIRouter
from fastapi.testclient import TestClient
from unit.distribution.fakes import (
    StubClient,
    add_image,
    make_engine,
    make_library,
)
from unit.profiles.fakes import FakeCredentials

from sbx_studio.api.app import create_app
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.config import AppConfig
from sbx_studio.app.distribution_part import build_distribution_part
from sbx_studio.app.state import AppState
from sbx_studio.app.stores_part import build_stores_part
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.pipeline.ports import BuilderPort
from sbx_studio.platform.builder import BuilderState
from sbx_studio.registry.oci import PublishResult
from sbx_studio.registry.oci_layout import OCI_MANIFEST_MEDIA_TYPE
from sbx_studio.registry.publications import PublicationStore
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

BOOTSTRAP = "b" * 43
PORT = 8123
PREFIX = "/api/v1"
STATE_HEADER_ONLY = {STATE_HEADER: STATE_HEADER_VALUE}
BOOTSTRAP_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}
DIGEST = "sha256:" + "c" * 64


class ContractKitBuilder:
    """Сборщик-заглушка: поднимается и пишет OCI-layout тар кита."""

    def __init__(self) -> None:
        self.ensure_calls = 0
        self.build_calls: list[tuple[Path, str, Path]] = []

    def ensure(self, *, on_output: Any = None) -> BuilderState:
        del on_output
        self.ensure_calls += 1
        return BuilderState(
            name="sbx-studio",
            exists=True,
            running=True,
            driver="docker-container",
        )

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
        del on_output, is_cancelled
        self.build_calls.append((kit_dir, tag, dest))
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(b"oci-kit")
        return dest


class ContractOciClient:
    """OCI-клиент-заглушка: тег, публикация и digest манифеста."""

    def __init__(self) -> None:
        self.exists = False
        self.tag_calls: list[tuple[str, str]] = []
        self.publish_calls: list[dict[str, Any]] = []
        self.manifest_calls: list[tuple[str, str]] = []

    async def aclose(self) -> None:
        return None

    async def tag_exists(self, image: str, version: str, *, namespace: Any = None) -> bool:
        del namespace
        self.tag_calls.append((image, version))
        return self.exists

    async def publish(self, layout_tar_path: Path, image: str, version: str, **kwargs: Any) -> Any:
        del kwargs
        tar = Path(layout_tar_path)
        self.publish_calls.append(
            {
                "image": image,
                "version": version,
                "tar": tar,
                "tar_exists": tar.is_file(),
            }
        )
        return PublishResult(
            image=image,
            version=version,
            tag=version,
            repository=f"sbx/{image}",
            digest=DIGEST,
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
        return DIGEST


class Harness:
    """Каркас API: служба хранилищ с поддельным OCI-клиентом и часть раздачи."""

    def __init__(
        self,
        tmp_path: Path,
        *,
        with_builder: bool = True,
        demo: bool = False,
    ) -> None:
        self.data_dir = tmp_path / "data"
        self.library = make_library(tmp_path)
        self.engine = make_engine(tmp_path)
        self.oci = ContractOciClient()
        self.builder = ContractKitBuilder() if with_builder else None
        scrubber = SecretScrubber()
        self.state = AppState(
            version="0.1.0.dev0",
            config=AppConfig.create(data_dir=self.data_dir, demo=demo, port=PORT),
            settings=SettingsStore(self.data_dir / "settings.json"),
            auth=AuthService(BOOTSTRAP, scrubber=scrubber),
            scrubber=scrubber,
            policy=SecurityPolicy(port=PORT),
            port=PORT,
            started_at=utcnow(),
            webui_dir=self.data_dir / "webui",
        )

        def kit_dir(name: str) -> Path:
            return self.library.current().root / ".studio" / "images" / name / "kit"

        self.kit_dir = kit_dir
        credentials = FakeCredentials()
        stores = build_stores_part(
            self.library,
            engine=self.engine,
            data_dir=self.data_dir,
            publications=PublicationStore(self.data_dir),
            credentials=credentials.as_store(),
            client_provider=lambda: None,
            scrubber=scrubber,
            demo=demo,
            store_client_factory=lambda _store, _password, _ca: self.oci,
            kit_dir=kit_dir,
            builder=cast(BuilderPort | None, self.builder),
        )
        self.stores = stores
        self.dist = build_distribution_part(
            self.state,
            engine=self.engine,
            client=StubClient().as_api(),
            library=self.library,
            kit_dir=kit_dir,
            publish_kit=(
                stores.operations.submit_publish_kit if stores.operations is not None else None
            ),
        )
        versioned = APIRouter()
        versioned.include_router(self.dist.router, prefix=PREFIX)
        self._client = TestClient(
            create_app(self.state, extra_routers=[versioned]),
            base_url=f"http://127.0.0.1:{PORT}",
        )
        self.http: TestClient = self._client

    def __enter__(self) -> Harness:
        self.http = self._client.__enter__()
        ticket = self.http.post(f"{PREFIX}/auth/tickets", headers=BOOTSTRAP_HEADERS).json()[
            "ticket"
        ]
        exchanged = self.http.post(
            f"{PREFIX}/auth/session",
            json={"ticket": ticket},
            headers=STATE_HEADER_ONLY,
        )
        assert exchanged.status_code == 204
        return self

    def __exit__(self, *exc: object) -> None:
        self._client.__exit__(*exc)

    def seed_store(self, name: str = "corp", kind: str = "oci") -> None:
        if kind == "oci":
            document: dict[str, Any] = {
                "schema": 1,
                "title": "Corp Nexus",
                "kind": "oci",
                "endpoint": "nexus.corp.local:8443",
                "namespace": "sbx",
                "auth": {"method": "anonymous"},
            }
        else:
            document = {
                "schema": 1,
                "title": "Резервные тары",
                "kind": "file",
                "endpoint": "https://nexus.corp.local",
                "namespace": "sbx-images",
                "auth": {"method": "anonymous"},
                "file": {"type": "nexus-raw", "repository": "templates"},
            }
        self.library.current().write_document("store", name, document, None)

    def seed_image(self, name: str = "dotnet10", *, rendered: bool = True) -> None:
        add_image(self.library, name, "1.0.0")
        if not rendered:
            return
        kit = self.kit_dir(name)
        kit.mkdir(parents=True, exist_ok=True)
        (kit / "kit.yaml").write_text("name: demo\n", encoding="utf-8")


def wait_operation(h: Harness, operation_id: str, timeout: float = 5.0) -> Any:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        operation = h.engine.get(operation_id)
        if operation is not None and operation.status.value in {
            "succeeded",
            "failed",
            "interrupted",
        }:
            return operation
        time.sleep(0.02)
    raise AssertionError("operation never reached a terminal state")


def test_publish_kit_route_202_operation_and_result(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        h.seed_store()
        h.seed_image()

        response = h.http.post(
            f"{PREFIX}/images/dotnet10/kit/publish",
            json={"store": "corp"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 202
        body = response.json()
        assert body["type"] == "dist.push"
        assert body["object"] == "corp"
        assert body["queueClass"] == "store:corp"
        assert body["params"] is None
        assert body["title"] == {
            "code": "op.dist.push",
            "params": {"store": "Corp Nexus", "image": "dotnet10", "version": "1.0.0"},
        }
        final = wait_operation(h, body["id"])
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
        push = next(step for step in final.steps if step.id == "push")
        assert push.detail == {
            "reference": "nexus.corp.local:8443/sbx/dotnet10-kit:1.0.0",
            "digest": DIGEST,
            "size": 42,
        }
        assert h.builder is not None
        assert h.builder.ensure_calls == 1
        assert len(h.builder.build_calls) == 1
        assert h.builder.build_calls[0][1] == "dotnet10-kit:1.0.0"
        assert len(h.oci.publish_calls) == 1
        assert h.oci.publish_calls[0]["image"] == "dotnet10-kit"
        assert h.oci.publish_calls[0]["version"] == "1.0.0"
        assert h.oci.publish_calls[0]["tar_exists"] is True
        assert h.oci.manifest_calls == [("dotnet10-kit", "1.0.0")]


def test_publish_kit_route_validation_statuses(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        h.seed_store()
        h.seed_store("files", kind="file")
        h.seed_image()
        h.seed_image("bare", rendered=False)

        unconfirmed = h.http.post(
            f"{PREFIX}/images/dotnet10/kit/publish",
            json={"store": "corp", "replace": True},
            headers=STATE_HEADER_ONLY,
        )
        assert unconfirmed.status_code == 400
        assert unconfirmed.json()["error"]["code"] == "store.replace_unconfirmed"
        assert unconfirmed.json()["error"]["params"] == {
            "image": "dotnet10-kit",
            "version": "1.0.0",
        }

        h.oci.exists = True
        exists = h.http.post(
            f"{PREFIX}/images/dotnet10/kit/publish",
            json={"store": "corp"},
            headers=STATE_HEADER_ONLY,
        )
        assert exists.status_code == 409
        error = exists.json()["error"]
        assert error["code"] == "store.tag_exists"
        assert error["params"] == {"image": "dotnet10-kit", "version": "1.0.0"}
        h.oci.exists = False

        missing_store = h.http.post(
            f"{PREFIX}/images/dotnet10/kit/publish",
            json={"store": "ghost"},
            headers=STATE_HEADER_ONLY,
        )
        assert missing_store.status_code == 404
        assert missing_store.json()["error"]["code"] == "store.not_found"

        missing_image = h.http.post(
            f"{PREFIX}/images/ghost/kit/publish",
            json={"store": "corp"},
            headers=STATE_HEADER_ONLY,
        )
        assert missing_image.status_code == 404
        assert missing_image.json()["error"]["code"] == "render.image_not_found"

        not_rendered = h.http.post(
            f"{PREFIX}/images/bare/kit/publish",
            json={"store": "corp"},
            headers=STATE_HEADER_ONLY,
        )
        assert not_rendered.status_code == 409
        error = not_rendered.json()["error"]
        assert error["code"] == "render.not_rendered"
        assert error["hints"] == ["render.hint.render_first"]

        unsupported = h.http.post(
            f"{PREFIX}/images/dotnet10/kit/publish",
            json={"store": "files"},
            headers=STATE_HEADER_ONLY,
        )
        assert unsupported.status_code == 400
        error = unsupported.json()["error"]
        assert error["code"] == "store.kind_unsupported"
        assert error["params"] == {"kind": "file"}

        invalid = h.http.post(
            f"{PREFIX}/images/dotnet10/kit/publish",
            json={},
            headers=STATE_HEADER_ONLY,
        )
        assert invalid.status_code == 400
        assert invalid.json()["error"]["code"] == "request.invalid"


def test_publish_kit_route_without_builder_is_503(tmp_path: Path) -> None:
    with Harness(tmp_path, with_builder=False) as h:
        h.seed_store()
        h.seed_image()

        response = h.http.post(
            f"{PREFIX}/images/dotnet10/kit/publish",
            json={"store": "corp"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 503
        error = response.json()["error"]
        assert error["code"] == "builder.docker_missing"
        assert error["hints"] == ["builder.hint.install_docker"]
        assert h.oci.publish_calls == []


def test_publish_kit_route_demo_is_409(tmp_path: Path) -> None:
    with Harness(tmp_path, demo=True) as h:
        h.seed_store()
        h.seed_image()

        response = h.http.post(
            f"{PREFIX}/images/dotnet10/kit/publish",
            json={"store": "corp"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 409
        assert response.json()["error"]["code"] == "system.demo"
        assert h.oci.publish_calls == []
