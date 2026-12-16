"""Порты ассетов рендера: кеш хоста и загрузчик с докачкой (T-2.3.4, FR-IMG-10)."""

from __future__ import annotations

import hashlib
from pathlib import Path

import pytest

from sbx_studio.app import render_ports
from sbx_studio.render.ports import AssetRef
from sbx_studio.shared.models import DownloadProgress
from sbx_studio.shared.problems import CodeError, ErrorBody

DIGEST = hashlib.sha256(b"asset-content").hexdigest()


def asset() -> AssetRef:
    return AssetRef(
        url="https://example.com/a.tgz", digest=DIGEST, algorithm="sha256", target="assets/a.tgz"
    )


def test_store_puts_file_under_digest_and_keeps_existing(tmp_path: Path) -> None:
    """Скачанный файл попадает в кеш по хешу; существующая запись не перезаписывается."""
    store = render_ports.HttpAssetStore(tmp_path / "assets")
    source = tmp_path / "kit" / "a.tgz"
    source.parent.mkdir(parents=True)
    source.write_bytes(b"asset-content")

    store.store(DIGEST.upper(), source)

    cached = store.locate(DIGEST)
    assert cached is not None and cached.read_bytes() == b"asset-content"
    assert not cached.with_name(f"{DIGEST}.part").exists()
    # Более поздняя запись того же ассета кеш не меняет.
    source.write_bytes(b"other-content")
    store.store(DIGEST, source)
    assert cached.read_bytes() == b"asset-content"


@pytest.mark.asyncio
async def test_fetcher_passes_progress_and_adds_retry_hint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Прогресс уходит вызывающему; сбой загрузки получает подсказку «повторить»."""
    seen: dict[str, object] = {}

    async def fake_download(client, url, destination, **kwargs):  # type: ignore[no-untyped-def]
        seen.update(kwargs)
        callback = kwargs["progress"]
        assert callback is not None
        callback(DownloadProgress(done=10, total=20, rate=5.0))
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(b"asset-content")
        return destination

    monkeypatch.setattr(render_ports, "download_asset", fake_download)
    events: list[object] = []
    destination = tmp_path / "kit" / "a.tgz"
    result = await render_ports.HttpAssetFetcher().fetch(
        asset(), destination, on_progress=events.append
    )
    assert result == destination
    assert seen["progress"] is not None and events
    assert seen["expected_digest"] == DIGEST

    async def failing_download(client, url, destination, **kwargs):  # type: ignore[no-untyped-def]
        raise CodeError(
            ErrorBody(code="asset.download.failed", params={"url": url, "reason": "ReadError"})
        )

    monkeypatch.setattr(render_ports, "download_asset", failing_download)
    with pytest.raises(CodeError) as caught:
        await render_ports.HttpAssetFetcher().fetch(asset(), destination)
    assert caught.value.body.code == "asset.download.failed"
    assert caught.value.body.hints == ["asset.hint.retry"]
    assert caught.value.body.params == {"url": "https://example.com/a.tgz", "reason": "ReadError"}
