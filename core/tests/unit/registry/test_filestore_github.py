"""GitHub Release: публикация, каталог по релизам, HEAD, скачивание, тег и токен."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlsplit

import httpx
import pytest

from sbx_studio.library.models import Store
from sbx_studio.registry.files import FileStoreClient
from sbx_studio.shared.problems import CodeError

from .support import (
    SeenRequest,
    capture,
    make_manifest,
    make_store,
    mock_http,
)

API = "https://api.github.example.test"
UPLOADS = "https://uploads.github.example.test"
DOWNLOADS = "https://downloads.github.example.test"
IMAGE = "dotnet10"
VERSION = "1.0.0"
TAR_NAME = "dotnet10-1.0.0.tar"
CONTENT = b"github-release-tar-" * 120
DIGEST = hashlib.sha256(CONTENT).hexdigest()
TOKEN = "ghp_secret_token_12345"


def _json_response(status: int, data: Any) -> httpx.Response:
    return httpx.Response(
        status,
        content=json.dumps(data).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )


class FakeGitHub:
    """Мини-стенд REST API GitHub Release на MockTransport."""

    def __init__(self) -> None:
        self.releases: dict[int, dict[str, Any]] = {}
        self.assets: dict[int, bytes] = {}
        self.browser_assets: dict[str, bytes] = {}
        self.seen: list[SeenRequest] = []
        self._next_release = 1
        self._next_asset = 1

    def add_release(
        self,
        tag: str,
        *,
        title: str = "",
        draft: bool = False,
        assets: dict[str, bytes] | None = None,
        browser_only: bool = False,
    ) -> int:
        rid = self._next_release
        self._next_release += 1
        release: dict[str, Any] = {
            "id": rid,
            "tag_name": tag,
            "name": title or tag,
            "body": "",
            "draft": draft,
            "html_url": f"https://github.example.test/owner/repo/releases/tag/{tag}",
            "upload_url": f"{UPLOADS}/repos/owner/repo/releases/{rid}/assets{{?name,label}}",
            "created_at": "2026-12-18T10:00:00Z",
            "published_at": None if draft else "2026-12-18T10:00:00Z",
            "assets": [],
        }
        self.releases[rid] = release
        for name, data in (assets or {}).items():
            self._add_asset(rid, name, data, browser_only=browser_only)
        return rid

    def _add_asset(self, rid: int, name: str, data: bytes, *, browser_only: bool = False) -> None:
        aid = self._next_asset
        self._next_asset += 1
        self.assets[aid] = data
        browser_url = f"{DOWNLOADS}/{rid}/{name}"
        self.browser_assets[f"/{rid}/{name}"] = data
        asset: dict[str, Any] = {
            "id": aid,
            "name": name,
            "size": len(data),
            "browser_download_url": browser_url,
        }
        if not browser_only:
            asset["url"] = f"{API}/repos/owner/repo/releases/assets/{aid}"
        self.releases[rid]["assets"].append(asset)

    def _release_payload(self, rid: int) -> dict[str, Any]:
        release = self.releases[rid]
        return {
            **release,
            "assets": [dict(asset) for asset in release["assets"]],
        }

    def _find_by_tag(self, tag: str, *, published_only: bool = True) -> dict[str, Any] | None:
        for release in self.releases.values():
            if release["tag_name"] != tag:
                continue
            if published_only and release["draft"]:
                continue
            return release
        return None

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        item = await capture(request)
        self.seen.append(item)
        parsed = urlsplit(item.url)
        path = unquote(parsed.path)
        host = parsed.hostname or ""
        repo_prefix = "/repos/owner/repo"

        if host == urlsplit(UPLOADS).hostname:
            return self._handle_upload(item, path)
        if host == urlsplit(DOWNLOADS).hostname:
            data = self.browser_assets.get(path)
            if data is None:
                return httpx.Response(404)
            return httpx.Response(200, content=data, headers={"Content-Length": str(len(data))})
        if host != urlsplit(API).hostname:
            return httpx.Response(404)

        if path == f"{repo_prefix}/releases":
            if request.method == "GET":
                return _json_response(200, [self._release_payload(rid) for rid in self.releases])
            if request.method == "POST":
                body = json.loads(item.body.decode("utf-8"))
                rid = self.add_release(
                    str(body["tag_name"]),
                    title=str(body.get("name") or ""),
                    draft=bool(body.get("draft", False)),
                )
                return _json_response(201, self._release_payload(rid))
            return httpx.Response(405)

        tags_prefix = f"{repo_prefix}/releases/tags/"
        if request.method == "GET" and path.startswith(tags_prefix):
            tag = path[len(tags_prefix) :]
            release = self._find_by_tag(tag)
            if release is None:
                return httpx.Response(404)
            return _json_response(200, self._release_payload(int(release["id"])))

        if request.method == "GET" and path.startswith(f"{repo_prefix}/releases/assets/"):
            aid = int(path.rsplit("/", 1)[1])
            data = self.assets.get(aid)
            if data is None:
                return httpx.Response(404)
            return httpx.Response(200, content=data, headers={"Content-Length": str(len(data))})

        releases_prefix = f"{repo_prefix}/releases/"
        if path.startswith(releases_prefix):
            tail = path[len(releases_prefix) :]
            parts = tail.split("/")
            if len(parts) == 1 and parts[0].isdigit():
                rid = int(parts[0])
                release = self.releases.get(rid)
                if release is None:
                    return httpx.Response(404)
                if request.method == "GET":
                    return _json_response(200, self._release_payload(rid))
                if request.method == "PATCH":
                    body = json.loads(item.body.decode("utf-8"))
                    if "draft" in body:
                        release["draft"] = bool(body["draft"])
                        if not release["draft"] and not release["published_at"]:
                            release["published_at"] = "2026-12-18T10:05:00Z"
                    return _json_response(200, self._release_payload(rid))
                if request.method == "DELETE":
                    del self.releases[rid]
                    return httpx.Response(204)
            if (
                len(parts) == 2
                and parts[0].isdigit()
                and parts[1] == "assets"
                and request.method == "POST"
            ):
                return self._handle_upload(item, path)
        return httpx.Response(404)

    def _handle_upload(self, item: SeenRequest, path: str) -> httpx.Response:
        prefix = "/repos/owner/repo/releases/"
        if not path.startswith(prefix) or not path.endswith("/assets"):
            return httpx.Response(404)
        rid_text = path[len(prefix) : -len("/assets")]
        if not rid_text.isdigit() or int(rid_text) not in self.releases:
            return httpx.Response(404)
        rid = int(rid_text)
        query = parse_qs(urlsplit(item.url).query)
        names = query.get("name")
        if not names:
            return httpx.Response(422)
        name = names[0]
        self._add_asset(rid, name, item.body)
        aid = self._next_asset - 1
        asset = next(a for a in self.releases[rid]["assets"] if a["id"] == aid)
        return _json_response(201, asset)


def _gh_store(*, anonymous: bool = False) -> Store:
    return make_store(
        "github-release",
        endpoint=API,
        repository="owner/repo",
        namespace="team",
        username=None,
        anonymous=anonymous,
    )


async def test_github_publish_list_head_fetch(tmp_path: Path) -> None:
    """Публикация черновиком с загрузкой ресурсов, каталог по релизам, HEAD и fetch."""
    state = FakeGitHub()
    tar = tmp_path / TAR_NAME
    tar.write_bytes(CONTENT)
    manifest = make_manifest(CONTENT, title="GitHub release")
    http = mock_http(state)
    client = FileStoreClient(_gh_store(), password=TOKEN, client=http)
    try:
        result = await client.publish(IMAGE, VERSION, tar, manifest)

        tag = f"team/{IMAGE}-{VERSION}"
        assert result.url == f"https://github.example.test/owner/repo/releases/tag/{tag}"
        assert result.size == len(CONTENT)
        assert result.sha256 == DIGEST

        releases = list(state.releases.values())
        assert len(releases) == 1
        release = releases[0]
        assert release["tag_name"] == tag
        assert release["draft"] is False
        assets = {asset["name"]: asset for asset in release["assets"]}
        assert set(assets) == {TAR_NAME, "manifest.json", f"{TAR_NAME}.sha256"}
        tar_asset_id = assets[TAR_NAME]["id"]
        assert state.assets[tar_asset_id] == CONTENT
        assert json.loads(state.assets[assets["manifest.json"]["id"]].decode("utf-8")) == manifest
        assert state.assets[assets[f"{TAR_NAME}.sha256"]["id"]] == (
            f"{DIGEST}  {TAR_NAME}\n".encode()
        )

        # Все запросы с Bearer-токеном; тег в пути к API закодирован.
        assert all(item.headers.get("authorization") == f"Bearer {TOKEN}" for item in state.seen)
        tags_lookup = [
            item
            for item in state.seen
            if item.method == "GET" and "/releases/tags/" in item.raw_path
        ]
        assert tags_lookup
        assert "tags/team%2Fdotnet10-1.0.0" in tags_lookup[0].raw_path
        create = next(
            item for item in state.seen if item.method == "POST" and item.url.endswith("/releases")
        )
        assert json.loads(create.body.decode("utf-8"))["draft"] is True
        patch = next(item for item in state.seen if item.method == "PATCH")
        assert json.loads(patch.body.decode("utf-8")) == {"draft": False}

        # Чужие теги и черновики в каталог не попадают.
        other_manifest = make_manifest(b"other", image="other", version="1.0.0")
        state.add_release(
            "other/other-1.0.0",
            title="Other namespace",
            assets={
                "other-1.0.0.tar": b"other",
                "manifest.json": json.dumps(other_manifest).encode(),
            },
        )
        draft_manifest = make_manifest(b"draft", image=IMAGE, version="2.0.0")
        state.add_release(
            f"team/{IMAGE}-2.0.0",
            title="Draft",
            draft=True,
            assets={
                "dotnet10-2.0.0.tar": b"draft",
                "manifest.json": json.dumps(draft_manifest).encode(),
            },
        )

        listed = await client.list_releases()
        assert len(listed) == 1
        entry = listed[0]
        assert (entry.image, entry.version, entry.size, entry.sha256) == (
            IMAGE,
            VERSION,
            len(CONTENT),
            DIGEST,
        )
        assert entry.title == "GitHub release"
        assert entry.created_at is not None
        assert entry.created_at.isoformat() == "2026-12-18T10:00:00+00:00"

        head = await client.head(IMAGE, VERSION)
        assert head.exists is True
        assert head.size == len(CONTENT)
        assert head.sha256 == DIGEST
        assert (await client.head(IMAGE, "9.9.9")).exists is False

        release_info = await client.get_release(IMAGE, VERSION)
        assert release_info is not None
        assert release_info.sha256 == DIGEST
        assert release_info.title == "GitHub release"
        assert await client.get_release(IMAGE, "9.9.9") is None

        destination = tmp_path / "fetched" / TAR_NAME
        fetched = await client.fetch(IMAGE, VERSION, destination)
        assert destination.read_bytes() == CONTENT
        assert fetched.size == len(CONTENT)
        assert fetched.sha256 == DIGEST
        assert fetched.manifest == manifest
    finally:
        await http.aclose()


async def test_github_existing_tag_requires_overwrite(tmp_path: Path) -> None:
    """Существующий тег: без overwrite — `store.tag_exists`; с overwrite старый удаляется."""
    state = FakeGitHub()
    tag = f"team/{IMAGE}-{VERSION}"
    old_content = b"old-release"
    state.add_release(
        tag,
        title="Old",
        assets={
            TAR_NAME: old_content,
            "manifest.json": json.dumps(make_manifest(old_content)).encode(),
            f"{TAR_NAME}.sha256": b"0" * 64 + f"  {TAR_NAME}\n".encode(),
        },
    )
    state.seen.clear()
    tar = tmp_path / TAR_NAME
    tar.write_bytes(CONTENT)
    manifest = make_manifest(CONTENT, title="New")
    http = mock_http(state)
    client = FileStoreClient(_gh_store(), password=TOKEN, client=http)
    try:
        with pytest.raises(CodeError) as error_info:
            await client.publish(IMAGE, VERSION, tar, manifest)
        assert error_info.value.body.code == "store.tag_exists"
        assert not any(
            item.method == "POST" and item.url.endswith("/releases") for item in state.seen
        )

        state.seen.clear()
        result = await client.publish(IMAGE, VERSION, tar, manifest, overwrite=True)
        assert result.sha256 == DIGEST
        assert len(state.releases) == 1
        remaining = next(iter(state.releases.values()))
        assert remaining["tag_name"] == tag
        assert remaining["draft"] is False
        assert any(
            item.method == "DELETE" and item.url.endswith("/releases/1") for item in state.seen
        )
        assert any(item.method == "PATCH" for item in state.seen)
    finally:
        await http.aclose()


async def test_github_anonymous_and_browser_download_fallback(tmp_path: Path) -> None:
    """Анонимный GitHub: без Authorization; ресурс без API url качается по browser URL."""
    manifest = make_manifest(CONTENT, title="Public")
    sidecar = f"{DIGEST}  {TAR_NAME}\n".encode()
    state = FakeGitHub()
    state.add_release(
        f"team/{IMAGE}-{VERSION}",
        title="Public",
        browser_only=True,
        assets={
            TAR_NAME: CONTENT,
            "manifest.json": json.dumps(manifest).encode(),
            f"{TAR_NAME}.sha256": sidecar,
        },
    )
    destination = tmp_path / TAR_NAME
    http = mock_http(state)
    client = FileStoreClient(_gh_store(anonymous=True), password=TOKEN, client=http)
    try:
        assert client.anonymous is True
        fetched = await client.fetch(IMAGE, VERSION, destination)
        head = await client.head(IMAGE, VERSION)
    finally:
        await http.aclose()
    assert destination.read_bytes() == CONTENT
    assert fetched.manifest == manifest
    assert head.exists is True and head.sha256 == DIGEST
    assert state.seen
    assert all("authorization" not in item.headers for item in state.seen)
    assert any(item.url.startswith(DOWNLOADS) for item in state.seen)


async def test_github_missing_release_and_invalid_manifest(tmp_path: Path) -> None:
    """Отсутствующий релиз — `store.not_found`; битый manifest.json — `manifest_invalid`."""
    state = FakeGitHub()
    http = mock_http(state)
    client = FileStoreClient(_gh_store(), password=TOKEN, client=http)
    try:
        with pytest.raises(CodeError) as missing:
            await client.fetch(IMAGE, VERSION, tmp_path / TAR_NAME)
        assert missing.value.body.code == "store.release_not_found"
        assert await client.list_releases() == []

        state.add_release(
            f"team/{IMAGE}-{VERSION}",
            title="Broken",
            assets={
                TAR_NAME: CONTENT,
                "manifest.json": b"{not-json",
                f"{TAR_NAME}.sha256": f"{DIGEST}  {TAR_NAME}\n".encode(),
            },
        )
        with pytest.raises(CodeError) as broken:
            await client.fetch(IMAGE, VERSION, tmp_path / "broken.tar")
        assert broken.value.body.code == "store.manifest_invalid"
    finally:
        await http.aclose()
