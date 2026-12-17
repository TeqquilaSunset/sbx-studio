"""Публикация релиза GitHub (T-3.5.2, FR-DST-05, NFR-PRV-01, NFR-SEC-11)."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Callable, Sequence
from pathlib import Path
from typing import Any, cast

import httpx
import pytest

from sbx_studio.distribution import github as github_module
from sbx_studio.distribution.service import DistributionService
from sbx_studio.ops.engine import OperationContext
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.platform.processes import ProcessResult, ProcessRunner
from sbx_studio.shared.problems import CodeError

from .fakes import make_engine, make_library

TOKEN = "gho_test-secret-token-1234567890"
TITLE_CODE = "op.dist.publish"
STEP_TITLES = [
    "step.distribution.gh",
    "step.distribution.token",
    "step.distribution.release",
    "step.distribution.upload",
    "step.distribution.publish",
    "step.distribution.verify",
]


class FakeRunner:
    """Заглушка ProcessRunner: отвечает на `gh auth status` и `gh auth token`."""

    def __init__(
        self,
        *,
        status_exit: int = 0,
        status_out: str = "Logged in to github.com account octocat (keyring)\n",
        status_err: str = "",
        token_exit: int = 0,
        token_out: str = TOKEN + "\n",
        token_err: str = "",
    ) -> None:
        self.status_exit = status_exit
        self.status_out = status_out
        self.status_err = status_err
        self.token_exit = token_exit
        self.token_out = token_out
        self.token_err = token_err
        self.calls: list[list[str]] = []

    def run(self, args: Sequence[str], **_kwargs: object) -> ProcessResult:
        command = list(args)
        self.calls.append(command)
        if command == ["gh", "auth", "status"]:
            return ProcessResult(
                exit_code=self.status_exit,
                stdout=self.status_out,
                stderr=self.status_err,
                duration_ms=1,
            )
        if command == ["gh", "auth", "token"]:
            return ProcessResult(
                exit_code=self.token_exit,
                stdout=self.token_out,
                stderr=self.token_err,
                duration_ms=1,
            )
        raise AssertionError(f"unexpected gh call: {command}")


def make_publish_service(tmp_path: Path, runner: FakeRunner | None = None) -> DistributionService:
    engine = make_engine(tmp_path)
    return DistributionService(
        engine=engine,
        client=None,
        library=make_library(tmp_path),
        scrubber=engine.scrubber,
        runner=cast(ProcessRunner, runner if runner is not None else FakeRunner()),
    )


def write_tar(
    service: DistributionService, name: str = "demo-1.0.0.tar", content: bytes = b"tar-data"
) -> Path:
    dist = service.dist_dir()
    dist.mkdir(parents=True, exist_ok=True)
    path = dist / name
    path.write_bytes(content)
    return path


def install_http(monkeypatch: pytest.MonkeyPatch, handler: Callable[[httpx.Request], Any]) -> None:
    def factory(**_kwargs: object) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(handler))

    monkeypatch.setattr(github_module, "create_client", factory)


class ReleaseApi:
    """Поддельный API GitHub на MockTransport: релизы, ресурсы, удаление, черновик."""

    def __init__(
        self,
        *,
        existing: dict[str, Any] | None = None,
        upload_size_delta: int = 0,
        cancel_hook: Callable[[int, str], None] | None = None,
        create_status: int = 201,
        create_body: str = "",
        verify_size_delta: int = 0,
        verify_draft: bool = False,
    ) -> None:
        self.requests: list[httpx.Request] = []
        self.releases: dict[str, dict[str, Any]] = {}
        self.by_id: dict[str, dict[str, Any]] = {}
        self.assets: dict[str, list[dict[str, Any]]] = {}
        self.uploads: dict[str, bytes] = {}
        self.deleted: list[str] = []
        self.cancel_hook = cancel_hook
        self.upload_size_delta = upload_size_delta
        self.create_status = create_status
        self.create_body = create_body
        self.verify_size_delta = verify_size_delta
        self.verify_draft = verify_draft
        self._next_id = 100
        if existing is not None:
            tag = str(existing["tag_name"])
            self.releases[tag] = existing
            self.by_id[str(existing["id"])] = existing
            self.assets[str(existing["id"])] = list(existing.get("assets", []))

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        method = request.method
        path = request.url.path
        if method == "POST" and path.endswith("/assets"):
            name = request.url.params["name"]
            chunks: list[bytes] = []
            index = 0
            async for chunk in cast(AsyncIterator[bytes], request.stream):
                chunks.append(chunk)
                index += 1
                if self.cancel_hook is not None:
                    self.cancel_hook(index, name)
            data = b"".join(chunks)
            self.uploads[name] = data
            asset_release_id = path.rsplit("/", 2)[-2]
            asset = {"name": name, "size": len(data) + self.upload_size_delta}
            self.assets.setdefault(asset_release_id, []).append(asset)
            return httpx.Response(201, json=asset)
        data = await request.aread()
        if method == "GET" and "/releases/tags/" in path:
            tag = path.rsplit("/tags/", 1)[1]
            release = self.releases.get(tag)
            if release is None:
                return httpx.Response(404, json={"message": "Not Found"})
            payload = dict(release)
            assets = [dict(item) for item in self.assets.get(str(release.get("id")), [])]
            if self.verify_size_delta and not release.get("draft"):
                assets = [
                    {**item, "size": int(item["size"]) + self.verify_size_delta} for item in assets
                ]
            payload["assets"] = assets
            if self.verify_draft and not release.get("draft"):
                payload["draft"] = True
            return httpx.Response(200, json=payload)
        if method == "POST" and path.endswith("/releases"):
            if not 200 <= self.create_status < 300:
                return httpx.Response(self.create_status, text=self.create_body)
            body = json.loads(data.decode("utf-8")) if data else {}
            tag = str(body.get("tag_name", ""))
            new_id = self._next_id
            self._next_id += 1
            release = {
                "id": new_id,
                "tag_name": tag,
                "name": str(body.get("name", "")),
                "body": str(body.get("body", "")),
                "draft": bool(body.get("draft", False)),
                "html_url": f"https://github.com/owner/repo/releases/tag/{tag}",
            }
            self.releases[tag] = release
            self.by_id[str(new_id)] = release
            self.assets[str(new_id)] = []
            return httpx.Response(201, json=release)
        if method == "PATCH" and "/releases/" in path:
            release_id = path.rsplit("/", 1)[1]
            release = self.by_id.get(release_id)
            if release is None:
                return httpx.Response(404, json={"message": "Not Found"})
            body = json.loads(data.decode("utf-8") or "{}")
            release["draft"] = bool(body.get("draft", release.get("draft", False)))
            return httpx.Response(200, json=release)
        if method == "DELETE" and "/releases/" in path:
            release_id = path.rsplit("/", 1)[1]
            release = self.by_id.pop(release_id, None)
            if release is None:
                return httpx.Response(404, json={"message": "Not Found"})
            self.deleted.append(release_id)
            self.releases.pop(str(release.get("tag_name")), None)
            self.assets.pop(release_id, None)
            return httpx.Response(204)
        raise AssertionError(f"unexpected GitHub API call: {method} {path}")


def assert_token_scrubbed(service: DistributionService, operation_id: str, tmp_path: Path) -> None:
    assert TOKEN not in service.engine.logs.read_text(operation_id)
    for path in (tmp_path / "ops").rglob("*"):
        if path.is_file():
            assert TOKEN not in path.read_text(encoding="utf-8", errors="replace")
    assert not service.engine.scrubber.contains_registered(TOKEN)


async def test_publish_full_flow_draft_uploads_publish_and_verify(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runner = FakeRunner()
    service = make_publish_service(tmp_path, runner)
    tar1 = write_tar(service, "demo-1.0.0.tar", b"a" * (2 * 1024 * 1024 + 5))
    tar2 = write_tar(service, "other-2.0.0.tar", b"b" * 100)
    api = ReleaseApi()
    install_http(monkeypatch, api)
    subscription = service.engine.bus.subscribe(topics={"op.updated"})

    operation = service.submit_publish(
        names=[tar1.name, tar2.name],
        repository="owner/repo",
        tag="v1.0.0",
        title="Release 1",
        notes="Notes",
        replace=False,
        confirmed_tag=None,
    )

    assert operation.type == "dist.publish"
    assert operation.object == f"{tar1.name}, {tar2.name}"
    assert operation.queue_class is None
    assert operation.title.code == TITLE_CODE
    assert operation.title.params == {"repository": "owner/repo", "tag": "v1.0.0"}
    final = await service.engine.wait_terminal(operation.id, timeout=10.0)

    assert final.status is OperationStatus.SUCCEEDED, final.error
    assert [step.id for step in final.steps] == [
        "gh",
        "token",
        "release",
        "upload",
        "publish",
        "verify",
    ]
    assert all(step.status is StepStatus.SUCCEEDED for step in final.steps)
    assert [step.title.code for step in final.steps] == STEP_TITLES
    assert runner.calls == [["gh", "auth", "status"], ["gh", "auth", "token"]]

    methods = [(request.method, request.url.path) for request in api.requests]
    assert methods[0] == ("GET", "/repos/owner/repo/releases/tags/v1.0.0")
    assert methods[1] == ("POST", "/repos/owner/repo/releases")
    uploads = [request for request in api.requests if request.url.path.endswith("/assets")]
    assert [request.url.params["name"] for request in uploads] == [tar1.name, tar2.name]
    assert all(request.url.host == "uploads.github.com" for request in uploads)
    assert all(request.headers["content-type"] == "application/octet-stream" for request in uploads)
    assert api.uploads[tar1.name] == tar1.read_bytes()
    assert api.uploads[tar2.name] == tar2.read_bytes()
    for request in api.requests:
        assert request.headers["authorization"] == f"Bearer {TOKEN}"
        assert request.headers["accept"] == "application/vnd.github+json"
        assert request.headers["x-github-api-version"] == "2022-11-28"
    assert methods[-2] == ("PATCH", "/repos/owner/repo/releases/100")
    assert methods[-1] == ("GET", "/repos/owner/repo/releases/tags/v1.0.0")
    assert sum(1 for method, path in methods if method == "GET" and "/tags/" in path) == 2
    create_request = next(
        request
        for request in api.requests
        if request.method == "POST" and request.url.path.endswith("/releases")
    )
    assert json.loads(create_request.content) == {
        "tag_name": "v1.0.0",
        "name": "Release 1",
        "body": "Notes",
        "draft": True,
    }
    publish_request = next(request for request in api.requests if request.method == "PATCH")
    assert json.loads(publish_request.content) == {"draft": False}
    assert api.releases["v1.0.0"]["draft"] is False
    verify_step = next(step for step in final.steps if step.id == "verify")
    assert verify_step.detail == {
        "htmlUrl": "https://github.com/owner/repo/releases/tag/v1.0.0",
        "assets": 2,
    }

    snapshots: list[dict[str, Any]] = []
    while not subscription.queue.empty():
        envelope = subscription.queue.get_nowait()
        data = envelope.data.get("operation")
        if isinstance(data, dict):
            progress = data.get("progress")
            if isinstance(progress, dict):
                snapshots.append(cast(dict[str, Any], progress))
    subscription.close()
    size1 = tar1.stat().st_size
    assert any(item.get("total") == size1 and item.get("unit") == "bytes" for item in snapshots)
    assert any(
        item.get("total") == size1
        and isinstance(item.get("done"), int)
        and 0 < cast(int, item["done"]) < size1
        for item in snapshots
    )
    assert final.progress is not None
    assert final.progress.unit == "bytes"
    assert final.progress.done == final.progress.total == tar2.stat().st_size

    log = service.engine.logs.read_text(operation.id)
    assert f"uploaded release asset {tar1.name}" in log
    assert f"uploaded release asset {tar2.name}" in log
    assert "published release owner/repo@v1.0.0" in log
    assert_token_scrubbed(service, operation.id, tmp_path)


async def test_publish_direct_call_accepts_client_and_returns_html_url(tmp_path: Path) -> None:
    service = make_publish_service(tmp_path)
    tar = write_tar(service, content=b"payload")
    api = ReleaseApi()

    class StubContext:
        def __init__(self) -> None:
            self.cancel = asyncio.Event()
            self.progress_calls: list[tuple[int, int | None]] = []
            self.logs: list[str] = []

        def progress(
            self,
            done: int,
            total: int | None = None,
            unit: str | None = None,
            rate: float | None = None,
        ) -> None:
            del unit, rate
            self.progress_calls.append((done, total))

        async def log(self, text: str, level: object = None, stream: str = "stdout") -> None:
            del level, stream
            self.logs.append(text)

    ctx = StubContext()
    async with httpx.AsyncClient(transport=httpx.MockTransport(api)) as client:
        html_url = await github_module.publish_release(
            cast(OperationContext, ctx),
            token=TOKEN,
            repository="owner/repo",
            tag="v0.1.0",
            title="Draft title",
            notes="Draft notes",
            assets=[tar],
            replace=False,
            client=client,
        )

    assert html_url == "https://github.com/owner/repo/releases/tag/v0.1.0"
    assert api.releases["v0.1.0"]["draft"] is False
    assert ctx.progress_calls[-1] == (tar.stat().st_size, tar.stat().st_size)


async def test_publish_existing_tag_without_replace_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = make_publish_service(tmp_path, FakeRunner())
    tar = write_tar(service)
    api = ReleaseApi(
        existing={
            "id": 7,
            "tag_name": "v1.0.0",
            "name": "Old",
            "body": "",
            "draft": False,
            "html_url": "https://github.com/owner/repo/releases/tag/v1.0.0",
        }
    )
    install_http(monkeypatch, api)

    operation = service.submit_publish(names=[tar.name], repository="owner/repo", tag="v1.0.0")
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "release.tag_exists"
    assert final.error.params == {"tag": "v1.0.0"}
    assert not any(request.method == "DELETE" for request in api.requests)
    assert not any(
        request.method == "POST" and request.url.path.endswith("/releases")
        for request in api.requests
    )
    release_step = next(step for step in final.steps if step.id == "release")
    assert release_step.status is StepStatus.FAILED
    assert_token_scrubbed(service, operation.id, tmp_path)


async def test_publish_existing_tag_with_replace_deletes_old_release(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = make_publish_service(tmp_path, FakeRunner())
    tar = write_tar(service)
    api = ReleaseApi(
        existing={
            "id": 7,
            "tag_name": "v1.0.0",
            "name": "Old",
            "body": "",
            "draft": False,
            "html_url": "https://github.com/owner/repo/releases/tag/v1.0.0",
        }
    )
    install_http(monkeypatch, api)

    operation = service.submit_publish(
        names=[tar.name],
        repository="owner/repo",
        tag="v1.0.0",
        replace=True,
        confirmed_tag="v1.0.0",
    )
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED, final.error
    assert api.deleted == ["7"]
    methods = [(request.method, request.url.path) for request in api.requests]
    delete_index = next(index for index, item in enumerate(methods) if item[0] == "DELETE")
    create_index = next(
        index
        for index, item in enumerate(methods)
        if item[0] == "POST" and item[1].endswith("/releases")
    )
    assert delete_index < create_index
    assert methods[delete_index] == ("DELETE", "/repos/owner/repo/releases/7")
    log = service.engine.logs.read_text(operation.id)
    assert "deleted existing release 7 for tag v1.0.0" in log
    assert_token_scrubbed(service, operation.id, tmp_path)


async def test_publish_upload_size_mismatch_deletes_draft(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = make_publish_service(tmp_path, FakeRunner())
    tar = write_tar(service)
    api = ReleaseApi(upload_size_delta=-1)
    install_http(monkeypatch, api)

    operation = service.submit_publish(names=[tar.name], repository="owner/repo", tag="v1.0.0")
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "release.asset_mismatch"
    assert final.error.params == {"name": tar.name}
    assert api.deleted == ["100"]
    assert not any(request.method == "PATCH" for request in api.requests)
    assert (
        sum(
            1
            for request in api.requests
            if request.method == "GET" and "/tags/" in request.url.path
        )
        == 1
    )
    upload_step = next(step for step in final.steps if step.id == "upload")
    assert upload_step.status is StepStatus.FAILED
    assert_token_scrubbed(service, operation.id, tmp_path)


async def test_publish_verify_draft_fails(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    service = make_publish_service(tmp_path, FakeRunner())
    tar = write_tar(service)
    api = ReleaseApi(verify_draft=True)
    install_http(monkeypatch, api)

    operation = service.submit_publish(names=[tar.name], repository="owner/repo", tag="v1.0.0")
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "release.not_published"
    assert final.error.params == {"tag": "v1.0.0"}
    verify_step = next(step for step in final.steps if step.id == "verify")
    assert verify_step.status is StepStatus.FAILED


async def test_publish_verify_asset_size_mismatch_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = make_publish_service(tmp_path, FakeRunner())
    tar = write_tar(service)
    api = ReleaseApi(verify_size_delta=1)
    install_http(monkeypatch, api)

    operation = service.submit_publish(names=[tar.name], repository="owner/repo", tag="v1.0.0")
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "release.asset_mismatch"
    assert final.error.params == {"name": tar.name}
    verify_step = next(step for step in final.steps if step.id == "verify")
    assert verify_step.status is StepStatus.FAILED


@pytest.mark.parametrize(
    ("status", "code"),
    [
        (401, "release.gh_not_logged_in"),
        (403, "release.gh_not_logged_in"),
        (429, "release.rate_limited"),
        (500, "release.request_failed"),
    ],
)
async def test_publish_http_status_mapping(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, status: int, code: str
) -> None:
    service = make_publish_service(tmp_path, FakeRunner())
    tar = write_tar(service)
    body = "failure-body-" + "x" * 500
    api = ReleaseApi(create_status=status, create_body=body)
    install_http(monkeypatch, api)

    operation = service.submit_publish(names=[tar.name], repository="owner/repo", tag="v1.0.0")
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == code
    assert len(final.error.technical) <= 200
    if code == "release.request_failed":
        assert final.error.params == {"operation": "create_release", "status": status}
    assert api.deleted == []


async def test_publish_cancel_during_upload_deletes_draft(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = make_publish_service(tmp_path, FakeRunner())
    tar = write_tar(service, content=b"z" * (3 * 1024 * 1024))
    state: dict[str, str | None] = {"op_id": None}

    def cancel_after_first_chunk(index: int, _name: str) -> None:
        if index == 1 and state["op_id"] is not None:
            service.engine.cancel(state["op_id"])

    api = ReleaseApi(cancel_hook=cancel_after_first_chunk)
    install_http(monkeypatch, api)

    operation = service.submit_publish(names=[tar.name], repository="owner/repo", tag="v1.0.0")
    state["op_id"] = operation.id
    final = await service.engine.wait_terminal(operation.id, timeout=5.0)

    assert final.status is OperationStatus.INTERRUPTED
    assert final.error is not None
    assert final.error.code == "op.cancelled"
    assert api.deleted == ["100"]
    assert not any(request.method == "PATCH" for request in api.requests)
    assert (
        sum(
            1
            for request in api.requests
            if request.method == "GET" and "/tags/" in request.url.path
        )
        == 1
    )
    assert_token_scrubbed(service, operation.id, tmp_path)


async def test_publish_without_gh_fails_with_install_hint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = make_publish_service(tmp_path, FakeRunner())
    tar = write_tar(service)
    monkeypatch.setattr(github_module, "find_gh", lambda: None)

    operation = service.submit_publish(names=[tar.name], repository="owner/repo", tag="v1.0.0")
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "release.gh_missing"
    assert final.error.hints == ["release.hint.install_gh"]
    assert [step.id for step in final.steps] == ["gh"]
    gh_step = final.steps[0]
    assert gh_step.status is StepStatus.FAILED


async def test_publish_not_logged_in_fails_with_login_hint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runner = FakeRunner(
        status_exit=1,
        status_out="",
        status_err="You are not logged into any GitHub hosts.\nsecond line\n",
    )
    service = make_publish_service(tmp_path, runner)
    tar = write_tar(service)
    monkeypatch.setattr(github_module, "find_gh", lambda: "gh")

    operation = service.submit_publish(names=[tar.name], repository="owner/repo", tag="v1.0.0")
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "release.gh_not_logged_in"
    assert final.error.hints == ["release.hint.login"]
    assert "second line" in final.error.technical
    assert runner.calls == [["gh", "auth", "status"]]
    assert [step.id for step in final.steps] == ["gh"]


async def test_publish_validation_names(tmp_path: Path) -> None:
    service = make_publish_service(tmp_path)
    tar = write_tar(service)

    with pytest.raises(CodeError) as error:
        service.submit_publish(names=[], repository="owner/repo", tag="v1.0.0")
    assert error.value.body.code == "tar.not_found"

    for name in ("missing.tar", "../demo-1.0.0.tar", "demo-1.0.0.zip"):
        with pytest.raises(CodeError) as error:
            service.submit_publish(names=[name], repository="owner/repo", tag="v1.0.0")
        assert error.value.body.code == "tar.not_found"
        assert error.value.body.params == {"path": name}

    with pytest.raises(CodeError) as error:
        service.submit_publish(names=[tar.name] * 21, repository="owner/repo", tag="v1.0.0")
    assert error.value.body.code == "tar.not_found"


@pytest.mark.parametrize(
    "repository",
    ["owner", "a/b/c", " owner/repo", "owner/repo ", "owner/repo:tag", "", "owner/"],
)
def test_publish_validation_repository(tmp_path: Path, repository: str) -> None:
    service = make_publish_service(tmp_path)
    tar = write_tar(service)

    with pytest.raises(CodeError) as error:
        service.submit_publish(names=[tar.name], repository=repository, tag="v1.0.0")
    assert error.value.body.code == "release.repository_invalid"
    assert error.value.body.params == {"repository": repository}


@pytest.mark.parametrize("tag", ["", ".hidden", "v1/2", "v1 2", "a" * 256])
def test_publish_validation_tag(tmp_path: Path, tag: str) -> None:
    service = make_publish_service(tmp_path)
    tar = write_tar(service)

    with pytest.raises(CodeError) as error:
        service.submit_publish(names=[tar.name], repository="owner/repo", tag=tag)
    assert error.value.body.code == "release.tag_invalid"
    assert error.value.body.params == {"tag": tag}


async def test_publish_replace_requires_confirmed_tag(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = make_publish_service(tmp_path)
    tar = write_tar(service)

    for confirmed in (None, "other-tag"):
        with pytest.raises(CodeError) as error:
            service.submit_publish(
                names=[tar.name],
                repository="owner/repo",
                tag="v1.0.0",
                replace=True,
                confirmed_tag=confirmed,
            )
        assert error.value.body.code == "release.replace_unconfirmed"
        assert error.value.body.params == {"tag": "v1.0.0"}

    monkeypatch.setattr(github_module, "find_gh", lambda: None)
    operation = service.submit_publish(
        names=[tar.name],
        repository="owner/repo",
        tag="v1.0.0",
        replace=True,
        confirmed_tag="v1.0.0",
    )
    final = await service.engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "release.gh_missing"


def test_gh_helpers_parse_status_and_token() -> None:
    runner = FakeRunner(
        status_out="",
        status_err="Logged in to github.com account tester (keyring)\nline two\n",
    )
    ok, tail = github_module.gh_logged_in(cast(ProcessRunner, runner))
    assert ok is True
    assert "Logged in to github.com account tester" in tail
    assert "line two" in tail
    assert github_module.parse_account(tail) == "tester"
    assert runner.calls == [["gh", "auth", "status"]]

    token_runner = FakeRunner(token_out="gho_abc123\n")
    assert github_module.gh_token(cast(ProcessRunner, token_runner)) == "gho_abc123"
    assert token_runner.calls == [["gh", "auth", "token"]]

    failed = FakeRunner(status_exit=1, status_out="", status_err="no login\n")
    ok_failed, tail_failed = github_module.gh_logged_in(cast(ProcessRunner, failed))
    assert ok_failed is False
    assert tail_failed == "no login"

    no_token = FakeRunner(token_exit=1, token_out="", token_err="no token")
    with pytest.raises(CodeError) as error:
        github_module.gh_token(cast(ProcessRunner, no_token))
    assert error.value.body.code == "release.gh_not_logged_in"


def test_release_status_reports_gh_availability_and_account(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runner = FakeRunner()
    service = make_publish_service(tmp_path, runner)

    monkeypatch.setattr(github_module, "find_gh", lambda: None)
    missing = service.release_status()
    assert missing.available is False
    assert missing.logged_in is False
    assert missing.account is None
    assert runner.calls == []

    monkeypatch.setattr(github_module, "find_gh", lambda: "gh")
    ready = service.release_status()
    assert ready.available is True
    assert ready.logged_in is True
    assert ready.account == "octocat"
    assert runner.calls == [["gh", "auth", "status"]]

    runner.status_exit = 1
    runner.status_out = ""
    runner.status_err = "no login"
    anonymous = service.release_status()
    assert anonymous.available is True
    assert anonymous.logged_in is False
    assert anonymous.account is None
