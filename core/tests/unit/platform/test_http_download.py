"""Тесты загрузки ассетов на respx: прогресс, простой, отмена, докачка, хеш."""

from __future__ import annotations

import asyncio
import hashlib
from collections.abc import AsyncIterator, Callable
from pathlib import Path

import httpx
import pytest
import respx

from sbx_studio.platform.http import STALL_TIMEOUT, DownloadProgress, download_asset
from sbx_studio.shared.problems import CodeError

CONTENT = b"asset-bytes-" * 500  # 6000 байт
DIGEST = hashlib.sha256(CONTENT).hexdigest()


def digest_of(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def collect_progress(events: list[DownloadProgress]) -> Callable[[DownloadProgress], None]:
    return events.append


async def paced_stream(step: int = 1024, delay: float = 0.03) -> AsyncIterator[bytes]:
    """Контент порциями с паузами — как настоящая сетевая загрузка."""
    for start in range(0, len(CONTENT), step):
        yield CONTENT[start : start + step]
        await asyncio.sleep(delay)


@respx.mock
async def test_download_writes_file_and_reports_progress(tmp_path: Path) -> None:
    """Потоковая загрузка: файл на месте, прогресс с итогом и скоростью, .part убран."""
    respx.get("https://example.com/asset.tgz").respond(
        200,
        content=paced_stream(),
        headers={"Content-Length": str(len(CONTENT))},
    )
    events: list[DownloadProgress] = []
    destination = tmp_path / "asset.tgz"

    async with httpx.AsyncClient() as client:
        result = await download_asset(
            client,
            "https://example.com/asset.tgz",
            destination,
            expected_digest=DIGEST,
            progress=collect_progress(events),
            chunk_size=1024,  # несколько чанков — несколько событий прогресса
        )

    assert result == destination
    assert destination.read_bytes() == CONTENT
    assert not destination.with_name("asset.tgz.part").exists()
    assert events, "no progress events"
    assert events[-1].done == len(CONTENT)
    assert events[-1].total == len(CONTENT)
    assert events[-1].stalled is False
    assert any(event.rate is not None and event.rate > 0 for event in events)


@respx.mock
async def test_progress_is_throttled_but_regular(tmp_path: Path) -> None:
    """FR-IMG-10: скорость видна вскоре после старта; события не на каждый чанк."""
    respx.get("https://example.com/asset.tgz").respond(
        200, content=paced_stream(step=512, delay=0.02)
    )
    events: list[DownloadProgress] = []
    async with httpx.AsyncClient() as client:
        await download_asset(
            client,
            "https://example.com/asset.tgz",
            tmp_path / "asset.tgz",
            expected_digest=DIGEST,
            progress=collect_progress(events),
            chunk_size=512,
        )
    # Двенадцать чанков; событий меньше, чем чанков (отдача прорежена)
    assert 0 < len(events) <= 13
    assert any(event.rate is not None and event.rate > 0 for event in events)


@respx.mock
async def test_stall_is_reported_without_abort(tmp_path: Path) -> None:
    """Состояние «стоит» включается при простое и снимается при возобновлении записи."""
    release = asyncio.Event()

    async def stalling_stream() -> AsyncIterator[bytes]:
        yield CONTENT[:100]
        await release.wait()
        yield CONTENT[100:]

    respx.get("https://example.com/stall.tgz").respond(200, content=stalling_stream())
    events: list[DownloadProgress] = []
    async with httpx.AsyncClient() as client:
        task = asyncio.ensure_future(
            download_asset(
                client,
                "https://example.com/stall.tgz",
                tmp_path / "stall.tgz",
                expected_digest=DIGEST,
                progress=collect_progress(events),
                stall_timeout=0.2,
            )
        )
        deadline = asyncio.get_running_loop().time() + 5.0
        while not any(event.stalled for event in events):
            assert asyncio.get_running_loop().time() < deadline, "stall was never reported"
            await asyncio.sleep(0.02)
        release.set()
        result = await task
    assert result.exists()
    assert events[-1].stalled is False
    assert events[-1].done == len(CONTENT)
    # Порог по умолчанию — 15 с (FR-IMG-10)
    assert STALL_TIMEOUT == 15.0


@respx.mock
async def test_cancel_keeps_partial_file(tmp_path: Path) -> None:
    """Отмена: задача снимается, .part остаётся для докачки, цели нет."""
    cancel_probe = asyncio.Event()

    async def endless_stream() -> AsyncIterator[bytes]:
        while True:
            yield CONTENT
            await cancel_probe.wait()

    respx.get("https://example.com/endless.tgz").respond(200, content=endless_stream())
    destination = tmp_path / "endless.tgz"
    async with httpx.AsyncClient() as client:
        task = asyncio.ensure_future(
            download_asset(
                client,
                "https://example.com/endless.tgz",
                destination,
                expected_digest=DIGEST,
            )
        )
        while not destination.with_name("endless.tgz.part").exists():
            await asyncio.sleep(0.01)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    cancel_probe.set()
    assert destination.with_name("endless.tgz.part").exists()
    assert not destination.exists()


@respx.mock
async def test_resume_sends_range_and_completes(tmp_path: Path) -> None:
    """Докачка: запрос Range с размером .part, ответ 206, файл собирается целиком."""
    prefix = CONTENT[: len(CONTENT) // 2]
    destination = tmp_path / "asset.tgz"
    destination.with_name("asset.tgz.part").write_bytes(prefix)
    seen_ranges: list[str | None] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_ranges.append(request.headers.get("Range"))
        rest = CONTENT[len(prefix) :]
        return httpx.Response(
            206,
            content=rest,
            headers={
                "Content-Length": str(len(rest)),
                "Content-Range": f"bytes {len(prefix)}-{len(CONTENT) - 1}/{len(CONTENT)}",
            },
        )

    respx.get("https://example.com/asset.tgz").mock(side_effect=handler)
    async with httpx.AsyncClient() as client:
        await download_asset(
            client,
            "https://example.com/asset.tgz",
            destination,
            expected_digest=DIGEST,  # хеш полного содержания
            progress=collect_progress([]),
        )
    assert seen_ranges == [f"bytes={len(prefix)}-"]
    assert destination.read_bytes() == CONTENT
    assert not destination.with_name("asset.tgz.part").exists()


@respx.mock
async def test_resume_without_range_support_restarts(tmp_path: Path) -> None:
    """Сервер без диапазонов (200 на Range): загрузка начинается заново и верна."""
    destination = tmp_path / "asset.tgz"
    destination.with_name("asset.tgz.part").write_bytes(CONTENT[:5])
    respx.get("https://example.com/asset.tgz").respond(200, content=CONTENT)
    async with httpx.AsyncClient() as client:
        await download_asset(
            client,
            "https://example.com/asset.tgz",
            destination,
            expected_digest=DIGEST,
        )
    assert destination.read_bytes() == CONTENT


@respx.mock
async def test_resume_with_foreign_range_restarts(tmp_path: Path) -> None:
    """206 с чужим Content-Range не пришивается к .part: загрузка начинается заново."""
    destination = tmp_path / "asset.tgz"
    destination.with_name("asset.tgz.part").write_bytes(CONTENT[:4])
    seen_ranges: list[str | None] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_ranges.append(request.headers.get("Range"))
        if request.headers.get("Range"):
            rest = CONTENT[100:]  # диапазон не с той позиции, что запрошен
            return httpx.Response(
                206, content=rest, headers={"Content-Range": "bytes 100-5999/6000"}
            )
        return httpx.Response(200, content=CONTENT)

    respx.get("https://example.com/asset.tgz").mock(side_effect=handler)
    async with httpx.AsyncClient() as client:
        await download_asset(
            client, "https://example.com/asset.tgz", destination, expected_digest=DIGEST
        )
    assert seen_ranges == ["bytes=4-", None]
    assert destination.read_bytes() == CONTENT


@respx.mock
async def test_resume_when_partial_is_too_long_restarts(tmp_path: Path) -> None:
    """416 на Range (.part длиннее ресурса): загрузка начинается заново."""
    destination = tmp_path / "asset.tgz"
    destination.with_name("asset.tgz.part").write_bytes(CONTENT + b"tail")
    seen_ranges: list[str | None] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_ranges.append(request.headers.get("Range"))
        if request.headers.get("Range"):
            return httpx.Response(416, headers={"Content-Range": "bytes */6000"})
        return httpx.Response(200, content=CONTENT)

    respx.get("https://example.com/asset.tgz").mock(side_effect=handler)
    async with httpx.AsyncClient() as client:
        await download_asset(
            client, "https://example.com/asset.tgz", destination, expected_digest=DIGEST
        )
    assert seen_ranges == [f"bytes={len(CONTENT) + 4}-", None]
    assert destination.read_bytes() == CONTENT
    assert not destination.with_name("asset.tgz.part").exists()


@respx.mock
async def test_wrong_hash_cleans_part_and_raises(tmp_path: Path) -> None:
    """Неверный хеш: CodeError, частичный файл убран, цель не создана, повтора нет."""
    route = respx.get("https://example.com/asset.tgz").respond(200, content=CONTENT)
    destination = tmp_path / "asset.tgz"
    async with httpx.AsyncClient() as client:
        with pytest.raises(CodeError) as caught:
            await download_asset(
                client,
                "https://example.com/asset.tgz",
                destination,
                expected_digest=digest_of(b"other"),
            )
    assert caught.value.body.code == "asset.hash.mismatch"
    assert caught.value.body.params["algorithm"] == "sha256"
    assert route.call_count == 1
    assert not destination.exists()
    assert not destination.with_name("asset.tgz.part").exists()


@respx.mock
async def test_resume_with_changed_resource_restarts_once(tmp_path: Path) -> None:
    """После докачки хеш не сошёлся (ресурс изменили): один повтор с нуля."""
    destination = tmp_path / "asset.tgz"
    destination.with_name("asset.tgz.part").write_bytes(b"old!")  # начало прежнего ресурса
    seen_ranges: list[str | None] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_ranges.append(request.headers.get("Range"))
        if request.headers.get("Range"):
            # Продолжение нового ресурса вместе с «old!» даёт неверный хеш.
            rest = CONTENT[4:]
            return httpx.Response(206, content=rest, headers={"Content-Length": str(len(rest))})
        return httpx.Response(200, content=CONTENT)

    respx.get("https://example.com/asset.tgz").mock(side_effect=handler)
    async with httpx.AsyncClient() as client:
        await download_asset(
            client,
            "https://example.com/asset.tgz",
            destination,
            expected_digest=DIGEST,
        )
    assert seen_ranges == ["bytes=4-", None]
    assert destination.read_bytes() == CONTENT
    assert not destination.with_name("asset.tgz.part").exists()


@respx.mock
async def test_stall_is_reported_while_waiting_for_headers(tmp_path: Path) -> None:
    """«Стоит» видно и до ответа сервера, не только между порциями данных."""

    async def slow_headers(_request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(0.5)
        return httpx.Response(200, content=CONTENT)

    respx.get("https://example.com/slow.tgz").mock(side_effect=slow_headers)
    events: list[DownloadProgress] = []
    async with httpx.AsyncClient() as client:
        await download_asset(
            client,
            "https://example.com/slow.tgz",
            tmp_path / "slow.tgz",
            expected_digest=DIGEST,
            progress=collect_progress(events),
            stall_timeout=0.1,
        )
    assert any(event.stalled for event in events)
    assert events[-1].stalled is False
    assert events[-1].done == len(CONTENT)


@respx.mock
async def test_sha512_algorithm_is_supported(tmp_path: Path) -> None:
    """Алгоритм хеша задаётся параметром (для dotnet — sha512 из метаданных)."""
    sha512 = hashlib.sha512(CONTENT).hexdigest()
    respx.get("https://example.com/asset.tgz").respond(200, content=CONTENT)
    destination = tmp_path / "asset.tgz"
    async with httpx.AsyncClient() as client:
        await download_asset(
            client,
            "https://example.com/asset.tgz",
            destination,
            expected_digest=sha512,
            algorithm="sha512",
        )
    assert destination.read_bytes() == CONTENT


@respx.mock
async def test_http_error_maps_to_code_error(tmp_path: Path) -> None:
    """Постоянная HTTP-ошибка превращается в CodeError с кодом и статусом — без повторов."""
    route = respx.get("https://example.com/asset.tgz").respond(404)
    async with httpx.AsyncClient() as client:
        with pytest.raises(CodeError) as caught:
            await download_asset(
                client,
                "https://example.com/asset.tgz",
                tmp_path / "asset.tgz",
                expected_digest=DIGEST,
            )
    assert caught.value.body.code == "asset.download.failed"
    assert caught.value.body.params["status"] == 404
    assert route.call_count == 1


@respx.mock
async def test_transient_status_is_retried(tmp_path: Path) -> None:
    """502 от прокси два раза подряд, затем успех: попытки повторяются, файл на месте."""
    route = respx.get("https://example.com/asset.tgz")
    route.side_effect = [
        httpx.Response(503),
        httpx.Response(502),
        httpx.Response(200, content=CONTENT, headers={"Content-Length": str(len(CONTENT))}),
    ]
    destination = tmp_path / "asset.tgz"
    async with httpx.AsyncClient() as client:
        result = await download_asset(
            client,
            "https://example.com/asset.tgz",
            destination,
            expected_digest=DIGEST,
            retry_delays=(0.0, 0.0),
        )
    assert result == destination
    assert destination.read_bytes() == CONTENT
    assert route.call_count == 3


@respx.mock
async def test_transient_status_exhausts_attempts(tmp_path: Path) -> None:
    """Временный ответ на каждую попытку: ошибка называет число попыток и статус."""
    route = respx.get("https://example.com/asset.tgz").respond(500)
    async with httpx.AsyncClient() as client:
        with pytest.raises(CodeError) as caught:
            await download_asset(
                client,
                "https://example.com/asset.tgz",
                tmp_path / "asset.tgz",
                expected_digest=DIGEST,
                retry_delays=(0.0, 0.0),
            )
    assert caught.value.body.code == "asset.download.failed"
    assert caught.value.body.params["status"] == 500
    assert caught.value.body.params["attempts"] == 3
    assert route.call_count == 3


@respx.mock
async def test_broken_connection_resumes_from_partial(tmp_path: Path) -> None:
    """Обрыв посреди ответа: повтор продолжает с `.part`, скачанное не теряется.

    Так произошло на настоящей сборке 16.12.2026: соединение оборвалось на
    206-й секунде, повторная сборка докачала остаток. Здесь то же — за один вызов.
    """
    prefix = CONTENT[: len(CONTENT) // 2]
    seen_ranges: list[str | None] = []

    async def broken_stream() -> AsyncIterator[bytes]:
        yield prefix
        raise httpx.ReadError("connection reset")

    def handler(request: httpx.Request) -> httpx.Response:
        seen_ranges.append(request.headers.get("Range"))
        if len(seen_ranges) == 1:
            return httpx.Response(200, content=broken_stream())
        # Сервер диапазонов: отдаёт остаток с затребованного смещения.
        offset = int(str(request.headers["Range"]).removeprefix("bytes=").rstrip("-"))
        rest = CONTENT[offset:]
        return httpx.Response(
            206,
            content=rest,
            headers={
                "Content-Length": str(len(rest)),
                "Content-Range": f"bytes {offset}-{len(CONTENT) - 1}/{len(CONTENT)}",
            },
        )

    respx.get("https://example.com/asset.tgz").mock(side_effect=handler)
    destination = tmp_path / "asset.tgz"
    async with httpx.AsyncClient() as client:
        await download_asset(
            client,
            "https://example.com/asset.tgz",
            destination,
            expected_digest=DIGEST,
            retry_delays=(0.0, 0.0),
            chunk_size=1024,  # куски меньше обрыва — на диске остаётся записанное
        )
    # Первый запрос без диапазона, второй — продолжает с записанного (не с нуля).
    assert seen_ranges[0] is None
    assert seen_ranges[1] is not None and seen_ranges[1].startswith("bytes=")
    assert seen_ranges[1] != "bytes=0-"
    assert len(seen_ranges) == 2
    assert destination.read_bytes() == CONTENT
    assert not destination.with_name("asset.tgz.part").exists()
