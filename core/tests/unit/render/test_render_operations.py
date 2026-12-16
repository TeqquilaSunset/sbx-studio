"""Тесты операций рендера на настоящем двигателе операций (T-1.6.5).

`OperationEngine` из `ops.engine` — общий контракт (10.6.2): очередь, статусы,
журнал, отмена. Служба рендера работает на нём же; здесь проверяются шаги,
журнал, идемпотентность записи, проверка кита и разрешение метаданных.
"""

from __future__ import annotations

import asyncio
import time
from pathlib import Path
from typing import Any

import pytest

from sbx_studio.events.bus import EventBus
from sbx_studio.library.models import Image, ImageAgent, ImageNetwork, ImageServer, NetworkGroup
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.render.operations import RenderService, _checkpoint
from sbx_studio.render.ports import (
    AssetFetcher,
    AssetProgressCallback,
    AssetRef,
    LibraryChecker,
)
from sbx_studio.shared.problems import CodeError, Issue
from sbx_studio.shared.scrubber import SecretScrubber

from .fakes import (
    AGENT_ASSET_DIGEST,
    FAKE_ASSET_CONTENT,
    FAKE_ASSET_DIGEST,
    FakeFetcher,
    FakeLibrary,
    FakeMetadata,
    FakeStore,
    metadata_payload,
    mini_catalog,
)


def opencode_image(**extra: object) -> Image:
    fields: dict[str, object] = {
        "schema_version": 1,
        "title": "Ops test",
        "version": "1.0.0",
        "agent": ImageAgent(kind="opencode"),
        "tools": ["fake"],
        "network": ImageNetwork(groups=["net"]),
        "server": ImageServer(port=4096),
    }
    fields.update(extra)
    return Image.model_validate(fields)


def net_group() -> NetworkGroup:
    return NetworkGroup(schema_version=1, title="Net", hosts=["a.example.com:443"])


def make_engine(tmp_path: Path, cancel_grace: float = 0.3) -> OperationEngine:
    """Настоящий двигатель операций с журналом во временном каталоге."""
    return OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
        cancel_grace=cancel_grace,
    )


def make_service(
    tmp_path: Path,
    library: FakeLibrary | None = None,
    engine: OperationEngine | None = None,
    asset_store: FakeStore | None = None,
    asset_fetcher: AssetFetcher | None = None,
    metadata_fetcher: FakeMetadata | None = None,
    library_checker: LibraryChecker | None = None,
) -> RenderService:
    """Служба рендера: настоящий движок, каталог кита во временном каталоге."""
    return RenderService(
        engine=engine or make_engine(tmp_path),
        library=library
        or FakeLibrary(images={"ops": opencode_image()}, groups={"net": net_group()}),
        catalog=mini_catalog(),
        studio_dir=tmp_path / "studio",
        asset_store=asset_store,
        asset_fetcher=asset_fetcher,
        metadata_fetcher=metadata_fetcher,
        library_checker=library_checker,
    )


async def test_render_operation_steps_and_files(tmp_path: Path) -> None:
    """image.render: шаги load→resolve→render→assets→write→verify, файлы на диске."""
    engine = make_engine(tmp_path)
    service = make_service(tmp_path, engine=engine, asset_fetcher=FakeFetcher())
    operation = await service.submit_render("ops")
    assert operation.type == "image.render"
    assert operation.object == "ops"
    assert operation.queue_class == "render"  # класс из реестра типов (10.6.3)
    assert operation.cancellable is True
    final = await engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.SUCCEEDED
    assert [step.id for step in final.steps] == [
        "load",
        "resolve",
        "render",
        "assets",
        "write",
        "verify",
    ]
    kit_dir = tmp_path / "studio" / "images" / "ops" / "kit"
    assert (kit_dir / "kit.yaml").exists()
    assert (kit_dir / "render.json").exists()
    assert (kit_dir / "assets" / "fake-2.0.0-linux-x64.tar.gz").exists()
    log = engine.logs.read_text(operation.id)
    assert "downloaded" in log


async def test_render_twice_changes_nothing(tmp_path: Path) -> None:
    """Повторный рендер без правок: clean=True, в журнале «no file changed»."""
    engine = make_engine(tmp_path)
    service = make_service(tmp_path, engine=engine, asset_fetcher=FakeFetcher())
    first = await service.submit_render("ops")
    await engine.wait_terminal(first.id)
    second = await service.submit_render("ops")
    final = await engine.wait_terminal(second.id)
    assert final.status is OperationStatus.SUCCEEDED
    write_step = next(step for step in final.steps if step.id == "write")
    assert write_step.detail == {"written": 0, "unchanged": 5}
    verify_step = next(step for step in final.steps if step.id == "verify")
    assert verify_step.detail == {"unchanged": True}
    assert "no file changed" in engine.logs.read_text(second.id)


async def test_render_asset_from_store_cache(tmp_path: Path) -> None:
    """Ассет из кэша хоста копируется; ассет агента скачивается загрузчиком."""
    cached = tmp_path / "cache" / "fake.tar.gz"
    cached.parent.mkdir(parents=True)
    cached.write_bytes(FAKE_ASSET_CONTENT)
    engine = make_engine(tmp_path)
    service = make_service(
        tmp_path,
        engine=engine,
        asset_store=FakeStore({FAKE_ASSET_DIGEST: cached}),
        asset_fetcher=FakeFetcher(),
    )
    operation = await service.submit_render("ops")
    await engine.wait_terminal(operation.id)
    log = engine.logs.read_text(operation.id)
    assert "copied from cache" in log
    assert "downloaded" in log


async def test_render_corrupt_cache_file_is_reloaded(tmp_path: Path) -> None:
    """Битый файл в кэше не переиспользуется: удаляется, ассет скачивается заново.

    До правки кэш переиспользовался без проверки хеша — битая загрузка
    попадала в кит (ревью P2).
    """
    corrupt = tmp_path / "cache" / FAKE_ASSET_DIGEST
    corrupt.parent.mkdir(parents=True)
    corrupt.write_bytes(b"truncated download")
    engine = make_engine(tmp_path)
    service = make_service(
        tmp_path,
        engine=engine,
        asset_store=FakeStore({FAKE_ASSET_DIGEST: corrupt}),
        asset_fetcher=FakeFetcher(),
    )
    operation = await service.submit_render("ops")
    final = await engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.SUCCEEDED
    log = engine.logs.read_text(operation.id)
    assert "downloaded" in log
    assert "copied from cache" not in log
    assert not corrupt.exists()  # битый файл удалён из кэша
    kit_dir = tmp_path / "studio" / "images" / "ops" / "kit"
    target = kit_dir / "assets" / "fake-2.0.0-linux-x64.tar.gz"
    assert target.read_bytes() == FAKE_ASSET_CONTENT


CERT_CONTENT = b"-----BEGIN CERTIFICATE-----\ncorp\n-----END CERTIFICATE-----\n"


async def test_render_copies_certificate_from_library(tmp_path: Path) -> None:
    """Сертификат попадает в каталог кита: PEM копируется из библиотеки (ревью P1).

    До правки PEM никто не копировал в `kit/assets/certs/` — кит с сертификатом
    нельзя было собрать, хотя Dockerfile делает COPY.
    """
    import hashlib

    pem = tmp_path / "library" / "certs" / "corp-ca.pem"
    pem.parent.mkdir(parents=True)
    pem.write_bytes(CERT_CONTENT)
    engine = make_engine(tmp_path)
    library = FakeLibrary(
        images={"ops": opencode_image(certificates=["corp-ca"])},
        groups={"net": net_group()},
        certificates={"corp-ca": hashlib.sha256(CERT_CONTENT).hexdigest()},
        cert_paths={"corp-ca": pem},
    )
    service = make_service(tmp_path, library, engine=engine, asset_fetcher=FakeFetcher())
    operation = await service.submit_render("ops")
    final = await engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.SUCCEEDED
    kit_dir = tmp_path / "studio" / "images" / "ops" / "kit"
    placed = kit_dir / "assets" / "certs" / "corp-ca.pem"
    assert placed.read_bytes() == CERT_CONTENT
    log = engine.logs.read_text(operation.id)
    assert "copied from library" in log
    manifest = (kit_dir / "render.json").read_text(encoding="utf-8")
    assert "assets/certs/corp-ca.pem" in manifest
    assert "file:certs/corp-ca.pem" in manifest


async def test_validate_lists_certificate_and_passes(tmp_path: Path) -> None:
    """image.validate для образа с сертификатом проходит: цель объявлена ассетом."""
    import hashlib

    pem = tmp_path / "library" / "certs" / "corp-ca.pem"
    pem.parent.mkdir(parents=True)
    pem.write_bytes(CERT_CONTENT)
    engine = make_engine(tmp_path)
    library = FakeLibrary(
        images={"ops": opencode_image(certificates=["corp-ca"])},
        groups={"net": net_group()},
        certificates={"corp-ca": hashlib.sha256(CERT_CONTENT).hexdigest()},
        cert_paths={"corp-ca": pem},
    )
    service = make_service(tmp_path, library, engine=engine)
    operation = await service.submit_validate("ops")
    final = await engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.SUCCEEDED
    kit_step = next(step for step in final.steps if step.id == "kit")
    assert kit_step.detail == {"issues": 0}


async def test_render_without_fetcher_warns_missing(tmp_path: Path) -> None:
    """Нет ни кэша, ни загрузчика: предупреждение и счётчик missing в шаге."""
    engine = make_engine(tmp_path)
    service = make_service(tmp_path, engine=engine)
    operation = await service.submit_render("ops")
    final = await engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.SUCCEEDED
    assets_step = next(step for step in final.steps if step.id == "assets")
    detail = assets_step.detail
    assert detail is not None
    missing = detail["missing"]
    assert isinstance(missing, int) and missing >= 1
    assert "missing" in engine.logs.read_text(operation.id)


async def test_render_unknown_image(tmp_path: Path) -> None:
    """Рендер несуществующего образа — render.image_not_found до операции."""
    service = make_service(tmp_path)
    with pytest.raises(CodeError) as error:
        await service.submit_render("ghost")
    assert error.value.body.code == "render.image_not_found"


async def test_render_invalid_name_rejected(tmp_path: Path) -> None:
    """Имя с путём не проходит по шаблону — render.image_not_found."""
    service = make_service(tmp_path)
    with pytest.raises(CodeError) as error:
        await service.submit_render("../escape")
    assert error.value.body.code == "render.image_not_found"


async def test_render_missing_group_fails(tmp_path: Path) -> None:
    """Ссылка на отсутствующую группу — операция провалена с кодом библиотеки."""
    engine = make_engine(tmp_path)
    library = FakeLibrary(images={"ops": opencode_image()}, groups={})
    service = make_service(tmp_path, library, engine=engine)
    operation = await service.submit_render("ops")
    final = await engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "library.group_not_found"


async def test_validate_operation_lists_assets_and_passes_kit(tmp_path: Path) -> None:
    """image.validate: перечень ассетов с размером и кэшем, собственная проверка кита."""
    engine = make_engine(tmp_path)
    service = make_service(tmp_path, engine=engine)
    operation = await service.submit_validate("ops")
    assert operation.type == "image.validate"
    final = await engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.SUCCEEDED
    kit_step = next(step for step in final.steps if step.id == "kit")
    assert kit_step.detail == {"issues": 0}
    log = engine.logs.read_text(operation.id)
    assert "cached" in log or "to download" in log


async def test_validate_failed_on_broken_kit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Кит с дефектом — шаг kit провален, операция failed с Issue в подробностях."""
    import sbx_studio.render.operations as operations_module

    def broken(result: object) -> list[Issue]:
        return [Issue(file="kit.yaml", code="render.kit.missing_file", params={"path": "x"})]

    monkeypatch.setattr(operations_module, "validate_kit", broken)
    engine = make_engine(tmp_path)
    service = make_service(tmp_path, engine=engine)
    operation = await service.submit_validate("ops")
    final = await engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "render.kit_invalid"
    assert [issue.code for issue in final.error.details] == ["render.kit.missing_file"]
    kit_step = next(step for step in final.steps if step.id == "kit")
    assert kit_step.status is StepStatus.FAILED


async def test_metadata_resolution_through_fetcher(tmp_path: Path) -> None:
    """Метаданные выпусков запрашиваются через протокол и попадают в рендер."""
    payload = metadata_payload("9.9.9", "met-9.9.9-linux-x64.tar.gz", "cc" * 64)
    metadata = FakeMetadata({"https://example.com/met/9.9/releases.json": payload})
    library = FakeLibrary(
        images={"ops": opencode_image(tools=[{"met": {"sdk": "9.9.9"}}], network=ImageNetwork())},
        groups={},
    )
    engine = make_engine(tmp_path)
    service = make_service(tmp_path, library, engine=engine, metadata_fetcher=metadata)
    operation = await service.submit_render("ops")
    await engine.wait_terminal(operation.id)
    assert metadata.requested == ["https://example.com/met/9.9/releases.json"]
    kit_dir = tmp_path / "studio" / "images" / "ops" / "kit"
    dockerfile = (kit_dir / "kit.dockerfile").read_text(encoding="utf-8")
    assert "assets/met-9.9.9-linux-x64.tar.gz" in dockerfile


async def test_metadata_unavailable(tmp_path: Path) -> None:
    """Нет загрузчика метаданных при выпуске вне каталога — render.metadata_unavailable."""
    library = FakeLibrary(
        images={"ops": opencode_image(tools=[{"met": {"sdk": "9.9.9"}}], network=ImageNetwork())},
        groups={},
    )
    engine = make_engine(tmp_path)
    service = make_service(tmp_path, library, engine=engine)
    operation = await service.submit_render("ops")
    final = await engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "render.metadata_unavailable"


async def test_library_check_operation(tmp_path: Path) -> None:
    """library.check: делегирует обработчику библиотеки через протокол; issues — провал."""
    issues = [Issue(file="images/x.yaml", code="library.link_missing", params={"name": "x"})]

    async def checker(ctx: object) -> list[Issue]:
        return issues

    engine = make_engine(tmp_path)
    service = make_service(tmp_path, engine=engine, library_checker=checker)
    operation = await service.submit_library_check()
    assert operation.type == "library.check"
    final = await engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "render.library_invalid"
    assert final.error.details == issues
    assert [step.id for step in final.steps] == ["check", "report"]
    assert "library issue" in engine.logs.read_text(operation.id)


async def test_library_check_success(tmp_path: Path) -> None:
    """Библиотека без проблем — операция успешна."""

    async def checker(ctx: object) -> list[Issue]:
        return []

    engine = make_engine(tmp_path)
    service = make_service(tmp_path, engine=engine, library_checker=checker)
    operation = await service.submit_library_check()
    final = await engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.SUCCEEDED


async def test_library_check_unavailable(tmp_path: Path) -> None:
    """Без обработчика библиотеки — render.library_check_unavailable."""
    engine = make_engine(tmp_path)
    service = make_service(tmp_path, engine=engine)
    operation = await service.submit_library_check()
    final = await engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "render.library_check_unavailable"


async def test_cancel_marks_interrupted(tmp_path: Path) -> None:
    """Отмена из очереди — операция «прервано» с кодом op.cancelled (10.6.6)."""
    engine = make_engine(tmp_path)
    service = make_service(tmp_path, engine=engine, asset_fetcher=FakeFetcher())
    operation = await service.submit_render("ops")
    engine.cancel(operation.id)
    final = await engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.INTERRUPTED
    assert final.error is not None
    assert final.error.code == "op.cancelled"


class SlowFetcher:
    """Загрузчик, который об отмене операции не знает: «качает» долго."""

    def __init__(self) -> None:
        self.started = asyncio.Event()
        self.cancelled = False

    async def fetch(
        self,
        asset: AssetRef,
        destination: Path,
        *,
        on_progress: AssetProgressCallback | None = None,
    ) -> Path:
        self.started.set()
        try:
            await asyncio.sleep(30)
        except asyncio.CancelledError:
            self.cancelled = True
            raise
        return destination


async def test_cancel_during_asset_download_is_prompt(tmp_path: Path) -> None:
    """Отмена во время загрузки ассета вступает в силу сразу, не пощадой движка (NFR-REL-01).

    До правки: точка отмены стояла только между ассетами, и пока загрузчик
    «качал» (имитация демо-режима — 7 секунд на ассет), операция ждала; статус
    «прервано» появлялся, лишь когда движок по истечении льготного времени
    снимал задачу. Льгота здесь — настоящая (5 секунд), предел — втрое меньше.
    """
    engine = make_engine(tmp_path, cancel_grace=5.0)
    fetcher = SlowFetcher()
    service = make_service(tmp_path, engine=engine, asset_fetcher=fetcher)
    operation = await service.submit_render("ops")
    await asyncio.wait_for(fetcher.started.wait(), timeout=10)

    started = time.monotonic()
    engine.cancel(operation.id)
    final = await engine.wait_terminal(operation.id, timeout=15)
    elapsed = time.monotonic() - started

    assert final.status is OperationStatus.INTERRUPTED
    assert final.error is not None
    assert final.error.code == "op.cancelled"
    assert fetcher.cancelled is True  # «загрузка» снята, а не брошена
    assert elapsed < 2.0


async def test_checkpoint_raises_on_cancel() -> None:
    """Точка отмены: взведённое событие даёт CancelledError на границе шагов.

    Подложка повторяет единственное поле контекста, которое читает
    `_checkpoint`, — событие отмены; подставляется как `Any`.
    """
    ctx: Any = _CheckpointProbe()
    ctx.cancel.set()
    with pytest.raises(asyncio.CancelledError):
        await _checkpoint(ctx)
    ctx.cancel.clear()
    await _checkpoint(ctx)  # не взведено — просто проходит


class _CheckpointProbe:
    """Минимальная подложка точки отмены: только атрибут cancel."""

    def __init__(self) -> None:
        self.cancel = asyncio.Event()


class PacedFetcher(FakeFetcher):
    """Загрузчик с событиями прогресса — как настоящая загрузка по ходу операции."""

    def __init__(self, total: int = 2048, ticks: int = 4) -> None:
        super().__init__()
        self.total = total
        self.ticks = ticks

    async def fetch(
        self,
        asset: AssetRef,
        destination: Path,
        *,
        on_progress: AssetProgressCallback | None = None,
    ) -> Path:
        from sbx_studio.shared.models import DownloadProgress

        for index in range(1, self.ticks + 1):
            await asyncio.sleep(0.05)
            if on_progress is not None:
                on_progress(
                    DownloadProgress(
                        done=self.total * index // self.ticks, total=self.total, rate=1024.0
                    )
                )
        # Содержание — как у обычной заглушки: хеш совпадает с объявленным.
        return await super().fetch(asset, destination)


async def test_download_progress_reaches_operation_log(tmp_path: Path) -> None:
    """FR-IMG-10, FR-GEN-02: журнал операции получает строки о загрузке по ходу."""
    engine = make_engine(tmp_path)
    service = make_service(tmp_path, engine=engine, asset_fetcher=PacedFetcher())
    operation = await service.submit_render("ops")
    final = await engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.SUCCEEDED

    log = engine.logs.read_text(operation.id)
    assert "asset assets/fake-2.0.0-linux-x64.tar.gz: downloading from example.com" in log
    assert " - downloading, 1.0 KiB/s" in log
    assert "downloaded" in log


def test_progress_line_reports_stall_and_rate() -> None:
    """Строка состояния различает «качается» и «стоит» (FR-IMG-10)."""
    from sbx_studio.render.operations import _ProgressState
    from sbx_studio.shared.models import DownloadProgress

    state = _ProgressState(AssetRef("https://a.b/c", "d", "sha256", "assets/c.tgz", 100))
    first = state.update(DownloadProgress(done=10, total=100, rate=50.0))
    assert first == "asset assets/c.tgz: 10 B / 100 B (10%) - downloading, 50 B/s"
    # То же состояние раньше секунды — без новой строки.
    assert state.update(DownloadProgress(done=20, total=100, rate=50.0)) is None
    stalled = state.update(DownloadProgress(done=20, total=100, stalled=True))
    assert stalled == "asset assets/c.tgz: 20 B / 100 B (20%) - stalled, waiting for data"


async def test_downloaded_asset_fills_host_cache(tmp_path: Path) -> None:
    """Скачанный ассет попадает в кеш хоста; следующий рендер берёт из кеша."""
    engine = make_engine(tmp_path)
    store = FakeStore()
    service = make_service(tmp_path, engine=engine, asset_store=store, asset_fetcher=FakeFetcher())
    first = await service.submit_render("ops")
    assert (await engine.wait_terminal(first.id)).status is OperationStatus.SUCCEEDED
    assert {digest for digest, _ in store.stored} == {FAKE_ASSET_DIGEST, AGENT_ASSET_DIGEST}

    # Новый каталог кита (другая библиотека): файл не на месте — берётся из кеша, без загрузки.
    other = RenderService(
        engine=engine,
        library=FakeLibrary(images={"ops": opencode_image()}, groups={"net": net_group()}),
        catalog=mini_catalog(),
        studio_dir=tmp_path / "studio-2",
        asset_store=store,
        asset_fetcher=FakeFetcher(),
    )
    second = await other.submit_render("ops")
    assert (await engine.wait_terminal(second.id)).status is OperationStatus.SUCCEEDED
    log = engine.logs.read_text(second.id)
    assert "copied from cache" in log
    assert "downloaded" not in log


async def test_demo_assets_do_not_fill_host_cache(tmp_path: Path) -> None:
    """Ассеты демо — имитация с чужим содержанием: в настоящий кеш не пишутся."""
    engine = make_engine(tmp_path)
    store = FakeStore()
    service = RenderService(
        engine=engine,
        library=FakeLibrary(images={"ops": opencode_image()}, groups={"net": net_group()}),
        catalog=mini_catalog(),
        studio_dir=tmp_path / "studio",
        asset_store=store,
        asset_fetcher=FakeFetcher(),
        verify_assets=False,
    )
    operation = await service.submit_render("ops")
    assert (await engine.wait_terminal(operation.id)).status is OperationStatus.SUCCEEDED
    assert store.stored == []
