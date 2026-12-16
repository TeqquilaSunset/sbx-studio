"""`DemoAssetFetcher` (10.12): имитация загрузки без сети, отмена, сценарий сбоя.

Отмена вступает в силу между шагами «скачивания» мгновенно — ожиданием на
цикле событий; потоков и таймеров имитация не создаёт, после отмены осиротевших
задач не остаётся. Сбой по сценарию — образ из `DEMO_FAILING_IMAGES`.
"""

from __future__ import annotations

import asyncio
import threading
import time
from pathlib import Path

import pytest

from sbx_studio.app.demo import (
    DEMO_ASSET_FAIL_CODE,
    DEMO_ASSET_FILL_BYTES,
    DEMO_ASSET_WHY_CODE,
    DEMO_FAILING_IMAGES,
    DemoAssetFetcher,
    _image_of,
)
from sbx_studio.render.ports import AssetRef
from sbx_studio.shared.models import DownloadProgress
from sbx_studio.shared.problems import CodeError


def _asset(target: str = "assets/node-v26.15.0-linux-x64.tar.gz") -> AssetRef:
    return AssetRef(
        url="https://demo.invalid/node.tar.gz",
        digest="a" * 64,
        algorithm="sha256",
        target=target,
    )


def _kit_path(image: str, target: str, tmp_path: Path) -> Path:
    return tmp_path / "lib" / ".studio" / "images" / image / "kit" / target


async def test_fetch_writes_deterministic_content(tmp_path: Path) -> None:
    """«Скачанный» файл детерминирован: два фетчера дают одинаковые байты."""
    first = DemoAssetFetcher(seconds_per_asset=0.01, steps=2)
    second = DemoAssetFetcher(seconds_per_asset=0.01, steps=2)
    destination = _kit_path("demo-shell", _asset().target, tmp_path)

    await first.fetch(_asset(), destination)
    content = destination.read_bytes()

    second_destination = _kit_path("demo-shell", _asset().target, tmp_path / "other")
    await second.fetch(_asset(), second_destination)
    assert second_destination.read_bytes() == content
    assert content.startswith(b"sbx-studio demo asset ")
    assert b"a" * 64 in content  # хеш ассета в шапке файла


async def test_fetch_takes_configured_time(tmp_path: Path) -> None:
    """Несколько секунд на ассет: длительность управляется параметром."""
    fetcher = DemoAssetFetcher(seconds_per_asset=0.3, steps=3)
    started = time.monotonic()
    await fetcher.fetch(_asset(), _kit_path("demo-shell", _asset().target, tmp_path))
    elapsed = time.monotonic() - started
    assert 0.25 <= elapsed < 2.0


async def test_fetch_reports_progress_by_steps(tmp_path: Path) -> None:
    """Имитация кормит прогресс событиями, как настоящая загрузка (FR-IMG-10)."""
    fetcher = DemoAssetFetcher(seconds_per_asset=0.08, steps=4, fill_bytes=1000)
    events: list[DownloadProgress] = []

    await fetcher.fetch(
        _asset(), _kit_path("demo-shell", _asset().target, tmp_path), on_progress=events.append
    )

    assert [event.done for event in events] == [250, 500, 750, 1000]
    assert events[-1].total == 1000
    assert all(event.rate is not None and event.rate > 0 for event in events)
    assert DEMO_ASSET_FILL_BYTES > 0


async def test_fetch_fails_by_scenario_for_marked_image(tmp_path: Path) -> None:
    """Сценарий сбоя: помеченный образ падает закодированной ошибкой."""
    assert frozenset({"demo-asset-fail"}) == DEMO_FAILING_IMAGES
    fetcher = DemoAssetFetcher(seconds_per_asset=0.02, steps=2)
    destination = _kit_path("demo-asset-fail", _asset().target, tmp_path)

    with pytest.raises(CodeError) as raised:
        await fetcher.fetch(_asset(), destination)
    body = raised.value.body
    assert body.code == DEMO_ASSET_FAIL_CODE
    assert body.params["image"] == "demo-asset-fail"
    assert body.params["asset"] == _asset().target
    assert not destination.exists()  # файл сбоя не оставляет

    # Карточка из трёх частей (12.13): причина и действия — кодами для словаря
    assert [detail.code for detail in body.details] == [DEMO_ASSET_WHY_CODE]
    assert body.details[0].params == {"host": "demo.invalid"}
    assert body.hints == ["demo.hint.retry_render", "demo.hint.try_another_image"]


async def test_fetch_succeeds_for_unmarked_image_with_same_path(tmp_path: Path) -> None:
    """Сбой привязан к имени образа: тот же ассет в другом образе «качается»."""
    fetcher = DemoAssetFetcher(seconds_per_asset=0.01, steps=1)
    destination = _kit_path("demo-agent-tools", _asset().target, tmp_path)
    assert await fetcher.fetch(_asset(), destination) == destination
    assert destination.is_file()


async def test_cancel_stops_fetch_without_orphans(tmp_path: Path) -> None:
    """Отмена отзывчива: задача завершается CancelledError, сирот и потоков нет."""
    fetcher = DemoAssetFetcher(seconds_per_asset=30.0, steps=100)
    destination = _kit_path("demo-shell", _asset().target, tmp_path)
    threads_before = threading.active_count()
    task = asyncio.ensure_future(fetcher.fetch(_asset(), destination))
    await asyncio.sleep(0.05)  # «скачивание» идёт
    assert not task.done()
    assert threading.active_count() == threads_before  # потоков имитация не создаёт

    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task, timeout=1.0)
    assert not destination.exists()

    # Осиротевших задач цикла после отмены нет.
    await asyncio.sleep(0)
    pending = [item for item in asyncio.all_tasks() if item is not asyncio.current_task()]
    assert not pending


def test_image_of_ignores_images_in_data_dir_path() -> None:
    """Маркер сбоя ищется после `.studio`, а не по первому `images` в пути."""
    destination = Path("C:/data/images/x/demo-library/.studio/images/demo-asset-fail/kit/a.tgz")
    assert _image_of(destination) == "demo-asset-fail"
    assert _image_of(Path("C:/plain/library/groups/pypi.yaml")) is None
