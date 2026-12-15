"""Тесты привязки службы рендера к библиотеке: входы и каталог кита согласованы.

Смена текущей библиотеки на ходу не должна разъединять входы рендера и каталог
кита: операция из очереди читает образ той библиотеки, для которой была подана,
и пишет кит в её `.studio` (ревью P2).
"""

from __future__ import annotations

import asyncio
import os
from pathlib import Path

import pytest

from sbx_studio.app.composition import RenderGateway
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized
from sbx_studio.store.settings import SettingsStore

# Образ стартового набора в двух библиотеках: имена файлов одинаковы, содержание разное.
IMAGE_TEMPLATE = """\
schema: 1
title: "{title}"
version: "0.1.0"
agent:
  kind: opencode
network:
  groups:
    - opencode
server:
  autostart: true
  port: 4096
"""


def _write_image(library_root: Path, title: str) -> None:
    path = library_root / "images" / "opencode.yaml"
    path.write_text(IMAGE_TEMPLATE.format(title=title), encoding="utf-8", newline="\n")


async def test_queued_render_stays_bound_to_submitted_library(tmp_path: Path) -> None:
    """Смена текущей библиотеки при операции в очереди: входы и кит из одной библиотеки."""
    settings = SettingsStore(tmp_path / "settings.json")
    service = LibraryService(settings)
    alpha = service.create_library(tmp_path / "alpha", "Alpha")
    _write_image(tmp_path / "alpha", "Alpha image")
    beta = service.create_library(tmp_path / "beta", "Beta")
    _write_image(tmp_path / "beta", "Beta image")
    service.set_current(alpha.id)

    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path / "data"),
        OperationHistory(tmp_path / "data"),
        SecretScrubber(),
    )
    gateway = RenderGateway(
        engine=engine,
        library=service,
        data_dir=tmp_path / "data",
        asset_fetcher=None,
        metadata_fetcher=None,
        scrubber=SecretScrubber(),
    )

    # Занимаем класс очереди render: поданная операция подождёт в очереди.
    release = asyncio.Event()

    async def holder(ctx: OperationContext) -> None:
        await release.wait()

    blocker = engine.submit(
        holder, type="image.validate", title=Localized(code="op.title.render"), queue_class="render"
    )
    operation = await gateway.submit_render("opencode")
    assert operation.status is OperationStatus.QUEUED

    # Смена текущей библиотеки, пока операция ждёт очереди.
    service.set_current(beta.id)
    release.set()
    await engine.wait_terminal(blocker.id)
    final = await engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    # Кит написан в библиотеку Alpha и из её образа: displayName и каталог.
    kit_alpha = tmp_path / "alpha" / ".studio" / "images" / "opencode" / "kit" / "kit.yaml"
    kit_text = kit_alpha.read_text(encoding="utf-8")
    assert "Alpha image" in kit_text
    assert not (tmp_path / "beta" / ".studio" / "images").exists()


async def test_gateway_reserves_new_service_for_new_library(tmp_path: Path) -> None:
    """После смены библиотеки новая подача читает новую библиотеку и её каталог кита."""
    settings = SettingsStore(tmp_path / "settings.json")
    service = LibraryService(settings)
    alpha = service.create_library(tmp_path / "alpha", "Alpha")
    _write_image(tmp_path / "alpha", "Alpha image")
    beta = service.create_library(tmp_path / "beta", "Beta")
    _write_image(tmp_path / "beta", "Beta image")
    service.set_current(alpha.id)

    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path / "data"),
        OperationHistory(tmp_path / "data"),
        SecretScrubber(),
    )
    gateway = RenderGateway(
        engine=engine,
        library=service,
        data_dir=tmp_path / "data",
        asset_fetcher=None,
        metadata_fetcher=None,
        scrubber=SecretScrubber(),
    )

    first = await gateway.submit_render("opencode")
    await engine.wait_terminal(first.id)
    assert (tmp_path / "alpha" / ".studio" / "images" / "opencode" / "kit" / "kit.yaml").exists()

    service.set_current(beta.id)
    second = await gateway.submit_render("opencode")
    await engine.wait_terminal(second.id)
    kit_beta = tmp_path / "beta" / ".studio" / "images" / "opencode" / "kit" / "kit.yaml"
    assert "Beta image" in kit_beta.read_text(encoding="utf-8")


@pytest.mark.skipif(os.name != "nt", reason="предел 260 символов актуален только на Windows")
def test_gateway_passes_extended_length_studio_root(tmp_path: Path) -> None:
    """Шлюз передаёт службе каталог `.studio` с префиксом длинных путей (NFR-CMP-04)."""
    settings = SettingsStore(tmp_path / "settings.json")
    service = LibraryService(settings)
    alpha = service.create_library(tmp_path / "alpha", "Alpha")
    service.set_current(alpha.id)

    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path / "data"),
        OperationHistory(tmp_path / "data"),
        SecretScrubber(),
    )
    gateway = RenderGateway(
        engine=engine,
        library=service,
        data_dir=tmp_path / "data",
        asset_fetcher=None,
        metadata_fetcher=None,
        scrubber=SecretScrubber(),
    )

    studio_root = gateway._service()._studio_dir
    # pathlib нормализует префикс к форме `//?/...`: то же расширение длины.
    assert str(studio_root).replace("/", "\\").startswith("\\\\?\\")
