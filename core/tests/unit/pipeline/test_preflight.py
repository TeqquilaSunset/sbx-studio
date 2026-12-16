"""Предпроверка перед сборкой: манифест, ассеты и кэш, полнота файлов, проверка образа."""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any

from sbx_studio.pipeline.service import PipelineService
from sbx_studio.shared.problems import Issue
from sbx_studio.shared.scrubber import SecretScrubber

from .fakes import FakeRender, make_engine

DIGEST_A = "aa" * 32
DIGEST_B = "bb" * 32


def make_service(tmp_path: Path, render: FakeRender) -> PipelineService:
    return PipelineService(
        engine=make_engine(tmp_path),
        render=render,
        client=None,
        builder=None,
        scrubber=SecretScrubber(),
        demo=True,
    )


def prepare_kit(
    render: FakeRender,
    *,
    outputs: dict[str, str] | None = None,
    assets: list[dict[str, Any]] | None = None,
    files: tuple[str, ...] = ("kit.yaml", "checks.sh"),
) -> Path:
    kit = render.kit_dir("demo")
    kit.mkdir(parents=True, exist_ok=True)
    for relative in files:
        (kit / relative).parent.mkdir(parents=True, exist_ok=True)
        (kit / relative).write_text("content\n", encoding="utf-8")
    render.write_render_manifest("demo", outputs=outputs, assets=assets)
    return kit


def test_preflight_without_manifest_reports_not_rendered(tmp_path: Path) -> None:
    render = FakeRender(tmp_path / "studio")
    service = make_service(tmp_path, render)

    report = service.preflight("demo")

    assert report.image == "demo"
    assert report.version == "1.0.0"
    assert report.rendered is False
    assert report.checks_script is False
    assert report.assets == []
    assert report.download_count == 0
    assert report.download_bytes == 0
    assert [issue.code for issue in report.problems] == ["render.not_rendered"]
    assert report.problems[0].params == {"name": "demo"}
    assert report.ready is False


def test_preflight_ready_counts_downloads_and_cache(tmp_path: Path) -> None:
    render = FakeRender(tmp_path / "studio")
    render.cached = {DIGEST_A}
    prepare_kit(
        render,
        outputs={"kit.yaml": "sha"},
        assets=[
            {
                "target": "assets/a.bin",
                "url": "https://example.com/a.bin",
                "digest": DIGEST_A,
                "algorithm": "sha256",
                "size": 100,
            },
            {
                "target": "assets/b.bin",
                "url": "https://example.com/b.bin",
                "digest": DIGEST_B,
                "algorithm": "sha512",
                "size": 250,
            },
        ],
        files=("kit.yaml", "checks.sh", "assets/a.bin"),
    )
    service = make_service(tmp_path, render)

    report = service.preflight("demo")

    assert report.rendered is True
    assert report.checks_script is True
    assert report.ready is True
    assert report.problems == []
    assert [(a.target, a.digest, a.algorithm, a.size, a.cached) for a in report.assets] == [
        ("assets/a.bin", DIGEST_A, "sha256", 100, True),
        ("assets/b.bin", DIGEST_B, "sha512", 250, False),
    ]
    assert report.download_count == 1
    assert report.download_bytes == 250


def test_preflight_download_bytes_null_when_size_unknown(tmp_path: Path) -> None:
    render = FakeRender(tmp_path / "studio")
    prepare_kit(
        render,
        assets=[
            {
                "target": "assets/b.bin",
                "url": "https://example.com/b.bin",
                "digest": DIGEST_B,
                "algorithm": "sha256",
                "size": None,
            }
        ],
    )
    service = make_service(tmp_path, render)

    report = service.preflight("demo")

    assert report.download_count == 1
    assert report.download_bytes is None
    assert report.ready is True


def test_preflight_reports_missing_manifest_files(tmp_path: Path) -> None:
    render = FakeRender(tmp_path / "studio")
    prepare_kit(render, outputs={"kit.yaml": "sha", "missing.txt": "sha"})
    service = make_service(tmp_path, render)

    report = service.preflight("demo")

    assert report.ready is False
    assert [(issue.file, issue.code, issue.params) for issue in report.problems] == [
        ("missing.txt", "render.kit.missing_file", {"path": "missing.txt"})
    ]


def test_preflight_reports_missing_cached_asset_but_skips_uncached(tmp_path: Path) -> None:
    render = FakeRender(tmp_path / "studio")
    render.cached = {DIGEST_A}
    prepare_kit(
        render,
        assets=[
            {
                "target": "assets/a.bin",
                "digest": DIGEST_A,
                "algorithm": "sha256",
                "size": 10,
            },
            {
                "target": "assets/b.bin",
                "digest": DIGEST_B,
                "algorithm": "sha256",
                "size": 20,
            },
        ],
    )
    service = make_service(tmp_path, render)

    report = service.preflight("demo")

    assert report.ready is False
    assert [issue.file for issue in report.problems] == ["assets/a.bin"]
    assert report.problems[0].code == "render.kit.missing_file"
    assert report.download_count == 1
    assert report.download_bytes == 20


def test_preflight_counts_asset_already_in_kit_as_cached(tmp_path: Path) -> None:
    """Ассет уже лежит в ките с нужным хешем: загрузки не будет, хотя кеша хоста нет.

    Так бывает после успешной сборки: настоящая проба 16.12.2026 показала
    `cached: false` для скачанного ассета, пока предпроверка смотрела только в кеш.
    """
    content = b"asset-bytes-in-kit"
    digest = hashlib.sha256(content).hexdigest()
    render = FakeRender(tmp_path / "studio")
    kit = prepare_kit(
        render,
        assets=[{"target": "assets/a.bin", "digest": digest, "algorithm": "sha256", "size": 18}],
    )
    (kit / "assets").mkdir(exist_ok=True)
    (kit / "assets" / "a.bin").write_bytes(content)
    service = make_service(tmp_path, render)

    report = service.preflight("demo")

    assert [(asset.target, asset.cached) for asset in report.assets] == [("assets/a.bin", True)]
    assert report.download_count == 0
    assert report.ready is True


def test_preflight_includes_library_validation_issues(tmp_path: Path) -> None:
    issue = Issue(
        file="images/demo.yaml",
        key="network.allow[0]",
        code="host.scheme",
        params={"value": "https://broken.demo"},
    )
    render = FakeRender(tmp_path / "studio", issues=[issue])
    prepare_kit(render)
    service = make_service(tmp_path, render)

    report = service.preflight("demo")

    assert report.ready is False
    assert report.problems == [issue]


def test_preflight_missing_checks_script_not_ready(tmp_path: Path) -> None:
    render = FakeRender(tmp_path / "studio")
    prepare_kit(render, files=("kit.yaml",))
    service = make_service(tmp_path, render)

    report = service.preflight("demo")

    assert report.rendered is True
    assert report.checks_script is False
    assert report.ready is False
