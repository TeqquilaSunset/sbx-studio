"""Тесты операций рендера: шаги, журнал, идемпотентность, проверка (T-1.6.5)."""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest

from sbx_studio.library.models import Image, ImageAgent, ImageNetwork, ImageServer, NetworkGroup
from sbx_studio.ops.models import LogLevel
from sbx_studio.render.operations import RenderService
from sbx_studio.render.ports import LibraryChecker, OperationEngine
from sbx_studio.shared.problems import CodeError, Issue

from .fakes import (
    FAKE_ASSET_CONTENT,
    FAKE_ASSET_DIGEST,
    FakeContext,
    FakeEngine,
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


def make_service(
    tmp_path: Path,
    library: FakeLibrary | None = None,
    engine: OperationEngine | None = None,
    asset_store: FakeStore | None = None,
    asset_fetcher: FakeFetcher | None = None,
    metadata_fetcher: FakeMetadata | None = None,
    library_checker: LibraryChecker | None = None,
) -> RenderService:
    """Служба рендера на подложках; каталог кита — во временном каталоге."""
    return RenderService(
        engine=engine or FakeEngine(),
        library=library
        or FakeLibrary(images={"ops": opencode_image()}, groups={"net": net_group()}),
        catalog=mini_catalog(),
        studio_dir=tmp_path / "studio",
        asset_store=asset_store,
        asset_fetcher=asset_fetcher,
        metadata_fetcher=metadata_fetcher,
        library_checker=library_checker,
    )


def test_render_operation_steps_and_files(tmp_path: Path) -> None:
    """image.render: шаги load→resolve→render→assets→write→verify, файлы на диске."""
    engine = FakeEngine()
    service = make_service(tmp_path, engine=engine, asset_fetcher=FakeFetcher())
    operation = asyncio.run(service.submit_render("ops"))
    assert operation.type == "image.render"
    assert operation.object == "ops"
    assert engine.submitted[0]["queue_class"] == "image:ops"
    assert engine.submitted[0]["cancellable"] is True
    ctx = FakeContext()
    asyncio.run(engine.run_last(ctx))
    running = [step_id for step_id, status, _detail in ctx.steps if status == "running"]
    assert running == ["load", "resolve", "render", "assets", "write", "verify"]
    kit_dir = tmp_path / "studio" / "images" / "ops" / "kit"
    assert (kit_dir / "kit.yaml").exists()
    assert (kit_dir / "render.json").exists()
    assert (kit_dir / "assets" / "fake-2.0.0-linux-x64.tar.gz").exists()
    assert any("downloaded" in text for text, _level in ctx.logs)


def test_render_twice_changes_nothing(tmp_path: Path) -> None:
    """Повторный рендер без правок: clean=True, в журнале «no file changed»."""
    engine = FakeEngine()
    service = make_service(tmp_path, engine=engine, asset_fetcher=FakeFetcher())
    asyncio.run(service.submit_render("ops"))
    asyncio.run(engine.run_last(FakeContext()))
    second_ctx = FakeContext()
    asyncio.run(engine.run_last(second_ctx))
    write_details = [
        detail
        for step_id, status, detail in second_ctx.steps
        if step_id == "write" and status == "succeeded"
    ]
    assert write_details[-1] == {"written": 0, "unchanged": 5}
    verify_details = [
        detail
        for step_id, status, detail in second_ctx.steps
        if step_id == "verify" and status == "succeeded"
    ]
    assert verify_details[-1] == {"unchanged": True}
    assert any("no file changed" in text for text, _level in second_ctx.logs)


def test_render_asset_from_store_cache(tmp_path: Path) -> None:
    """Ассет из кэша хоста копируется; скачивание не вызывается."""
    cached = tmp_path / "cache" / "fake.tar.gz"
    cached.parent.mkdir(parents=True)
    cached.write_bytes(FAKE_ASSET_CONTENT)
    engine = FakeEngine()
    service = make_service(
        tmp_path,
        engine=engine,
        asset_store=FakeStore({FAKE_ASSET_DIGEST: cached}),
        asset_fetcher=FakeFetcher(),
    )
    asyncio.run(service.submit_render("ops"))
    ctx = FakeContext()
    asyncio.run(engine.run_last(ctx))
    assert any("copied from cache" in text for text, _level in ctx.logs)
    # Ассет агента в кэше отсутствует — он скачивается загрузчиком.
    assert any("downloaded" in text for text, _level in ctx.logs)


def test_render_without_fetcher_warns_missing(tmp_path: Path) -> None:
    """Нет ни кэша, ни загрузчика: предупреждение и счётчик missing в шаге."""
    engine = FakeEngine()
    service = make_service(tmp_path, engine=engine)
    asyncio.run(service.submit_render("ops"))
    ctx = FakeContext()
    asyncio.run(engine.run_last(ctx))
    assets_step = [
        detail
        for step_id, status, detail in ctx.steps
        if step_id == "assets" and status == "succeeded"
    ]
    last_detail = assets_step[-1]
    assert isinstance(last_detail, dict)
    missing = last_detail.get("missing")
    assert isinstance(missing, int) and missing >= 1
    assert any(level == LogLevel.WARNING and "missing" in text for text, level in ctx.logs)


def test_render_unknown_image(tmp_path: Path) -> None:
    """Рендер несуществующего образа — render.image_not_found до операции."""
    service = make_service(tmp_path)
    with pytest.raises(CodeError) as error:
        asyncio.run(service.submit_render("ghost"))
    assert error.value.body.code == "render.image_not_found"


def test_render_invalid_name_rejected(tmp_path: Path) -> None:
    """Имя с путём не проходит по шаблону — render.image_not_found."""
    service = make_service(tmp_path)
    with pytest.raises(CodeError) as error:
        asyncio.run(service.submit_render("../escape"))
    assert error.value.body.code == "render.image_not_found"


def test_render_missing_group_fails(tmp_path: Path) -> None:
    """Ссылка на отсутствующую группу — ошибка операции с кодом библиотеки."""
    engine = FakeEngine()
    service = make_service(
        tmp_path, FakeLibrary(images={"ops": opencode_image()}, groups={}), engine=engine
    )
    asyncio.run(service.submit_render("ops"))
    ctx = FakeContext()
    with pytest.raises(CodeError) as error:
        asyncio.run(engine.run_last(ctx))
    assert error.value.body.code == "library.group_not_found"


def test_validate_operation_lists_assets_and_passes_kit(tmp_path: Path) -> None:
    """image.validate: перечень ассетов с размером и кэшем, собственная проверка кита."""
    engine = FakeEngine()
    service = make_service(tmp_path, engine=engine)
    asyncio.run(service.submit_validate("ops"))
    ctx = FakeContext()
    asyncio.run(engine.run_last(ctx))
    assert "kit" in ctx.step_ids()
    assert any("cached" in text or "to download" in text for text, _level in ctx.logs)
    kit_step = [
        detail
        for step_id, status, detail in ctx.steps
        if step_id == "kit" and status == "succeeded"
    ]
    assert kit_step[-1] == {"issues": 0}


def test_validate_failed_on_broken_kit(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Кит с дефектом — шаг kit провален, CodeError render.kit_invalid с Issue."""
    engine = FakeEngine()
    service = make_service(tmp_path, engine=engine)
    import sbx_studio.render.operations as operations_module

    def broken(result: object) -> list[Issue]:
        return [Issue(file="kit.yaml", code="render.kit.missing_file", params={"path": "x"})]

    monkeypatch.setattr(operations_module, "validate_kit", broken)
    asyncio.run(service.submit_validate("ops"))
    ctx = FakeContext()
    with pytest.raises(CodeError) as error:
        asyncio.run(engine.run_last(ctx))
    assert error.value.body.code == "render.kit_invalid"
    assert [issue.code for issue in error.value.body.details] == ["render.kit.missing_file"]
    assert ("kit", "failed", {"issues": 1}) in ctx.steps


def test_metadata_resolution_through_fetcher(tmp_path: Path) -> None:
    """Метаданные выпусков запрашиваются через протокол и попадают в рендер."""
    engine = FakeEngine()
    payload = metadata_payload("9.9.9", "met-9.9.9-linux-x64.tar.gz", "cc" * 64)
    metadata = FakeMetadata({"https://example.com/met/9.9/releases.json": payload})
    library = FakeLibrary(
        images={"ops": opencode_image(tools=[{"met": {"sdk": "9.9.9"}}], network=ImageNetwork())},
        groups={},
    )
    service = make_service(tmp_path, library, engine=engine, metadata_fetcher=metadata)
    asyncio.run(service.submit_render("ops"))
    ctx = FakeContext()
    asyncio.run(engine.run_last(ctx))
    assert metadata.requested == ["https://example.com/met/9.9/releases.json"]
    kit_dir = tmp_path / "studio" / "images" / "ops" / "kit"
    dockerfile = (kit_dir / "kit.dockerfile").read_text(encoding="utf-8")
    assert "assets/met-9.9.9-linux-x64.tar.gz" in dockerfile


def test_metadata_unavailable(tmp_path: Path) -> None:
    """Нет загрузчика метаданных при выпуске вне каталога — render.metadata_unavailable."""
    engine = FakeEngine()
    library = FakeLibrary(
        images={"ops": opencode_image(tools=[{"met": {"sdk": "9.9.9"}}], network=ImageNetwork())},
        groups={},
    )
    service = make_service(tmp_path, library, engine=engine)
    asyncio.run(service.submit_render("ops"))
    ctx = FakeContext()
    with pytest.raises(CodeError) as error:
        asyncio.run(engine.run_last(ctx))
    assert error.value.body.code == "render.metadata_unavailable"


def test_library_check_operation(tmp_path: Path) -> None:
    """library.check: делегирует обработчику библиотеки через протокол."""
    engine = FakeEngine()
    issues = [Issue(file="images/x.yaml", code="library.link_missing", params={"name": "x"})]

    async def checker(ctx: object) -> list[Issue]:
        return issues

    service = make_service(tmp_path, engine=engine, library_checker=checker)
    operation = asyncio.run(service.submit_library_check())
    assert operation.type == "library.check"
    ctx = FakeContext()
    with pytest.raises(CodeError) as error:
        asyncio.run(engine.run_last(ctx))
    assert error.value.body.code == "render.library_invalid"
    assert error.value.body.details == issues
    assert "check" in ctx.step_ids() and "report" in ctx.step_ids()
    assert any("library issue" in text for text, _level in ctx.logs)


def test_library_check_unavailable(tmp_path: Path) -> None:
    """Без обработчика библиотеки — render.library_check_unavailable."""
    engine = FakeEngine()
    service = make_service(tmp_path, engine=engine)
    asyncio.run(service.submit_library_check())
    ctx = FakeContext()
    with pytest.raises(CodeError) as error:
        asyncio.run(engine.run_last(ctx))
    assert error.value.body.code == "render.library_check_unavailable"


def test_cancel_event_interrupts_handler(tmp_path: Path) -> None:
    """Событие отмены: обработчик завершается CancelledError на границе шагов."""
    engine = FakeEngine()
    service = make_service(tmp_path, engine=engine, asset_fetcher=FakeFetcher())
    asyncio.run(service.submit_render("ops"))
    ctx = FakeContext()
    ctx.cancel.set()
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(engine.run_last(ctx))
    assert ctx.step_ids() == []


def test_provider_and_certificates_resolved(tmp_path: Path) -> None:
    """Провайдер и сертификаты разрешаются через библиотеку и попадают в кит."""
    from sbx_studio.library.models import (
        AuthSecret,
        OpencodeAgentOptions,
        Provider,
        ProviderAgent,
        ProviderAuth,
        ProviderNetwork,
    )

    provider = Provider(
        schema_version=1,
        title="Corp",
        endpoint="https://ai.example.local/api/v1",
        auth=ProviderAuth(secret=AuthSecret(env="CORP_KEY")),
        network=ProviderNetwork(groups=["net"]),
        certificates=["corp-ca"],
        agent=ProviderAgent(opencode=OpencodeAgentOptions(name="Corp")),
    )
    engine = FakeEngine()
    library = FakeLibrary(
        images={"ops": opencode_image(provider="corp", certificates=["corp-ca"])},
        groups={"net": net_group()},
    )
    library.providers = {"corp": provider}
    library.certificates = {"corp-ca": "ab" * 32}
    service = make_service(tmp_path, library, engine=engine, asset_fetcher=FakeFetcher())
    asyncio.run(service.submit_render("ops"))
    ctx = FakeContext()
    asyncio.run(engine.run_last(ctx))
    kit_dir = tmp_path / "studio" / "images" / "ops" / "kit"
    config = (kit_dir / "agent" / "opencode.json").read_text(encoding="utf-8")
    assert '"apiKey": "{env:CORP_KEY}"' in config
    dockerfile = (kit_dir / "kit.dockerfile").read_text(encoding="utf-8")
    assert "COPY assets/certs/corp-ca.pem" in dockerfile
