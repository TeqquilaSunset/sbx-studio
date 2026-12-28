"""Тесты чистой функции рендера: `render_image` на мини-каталоге (T-1.6.2)."""

from __future__ import annotations

import pytest

from sbx_studio.catalogs.models import AssetArch
from sbx_studio.library.models import Image, ImageAgent, ImageNetwork, ImageServer, NetworkGroup
from sbx_studio.render.ports import CertificateSource, GroupSource, ProviderSource
from sbx_studio.render.render import render_image
from sbx_studio.render.versions import parse_dotnet_metadata
from sbx_studio.shared.problems import CodeError

from .fakes import (
    FAKE_ASSET_DIGEST,
    metadata_payload,
    mini_catalog,
    resolved_release,
)


def make_image(**overrides: object) -> Image:
    """Образ на мини-каталоге: агент opencode без инструментов."""
    fields: dict[str, object] = {
        "schema_version": 1,
        "title": "Mini test",
        "version": "1.0.0",
        "agent": ImageAgent(kind="opencode"),
        "tools": [],
        "network": ImageNetwork(),
        "server": ImageServer(port=4096),
    }
    fields.update(overrides)
    return Image.model_validate(fields)


def test_render_files_and_assets() -> None:
    """Агент с выпуском и инструмент: файлы кита, ассеты, provides."""
    result = render_image(
        name="mini",
        image=make_image(tools=["fake"]),
        catalog=mini_catalog(),
        groups=[],
        provider=None,
        certificates=[],
    )

    assert list(result.files) == ["kit.yaml", "kit.dockerfile", "checks.sh", "instructions.md"]
    assert [asset.target for asset in result.assets] == [
        "assets/fake-2.0.0-linux-x64.tar.gz",
        "assets/opencode-1.0.0-linux-x64.tar.gz",
    ]
    assert result.assets[0].digest == FAKE_ASSET_DIGEST
    descriptor = result.files["kit.yaml"]
    assert descriptor.startswith("# syntax=docker/sandbox-kit:3\n")
    assert "provides: [opencode@1.0.0, fake@2.0.0]" in descriptor
    assert "FROM example/opencode:tag@sha256:" in result.files["kit.dockerfile"]
    assert (
        "COPY assets/opencode-1.0.0-linux-x64.tar.gz /tmp/opencode.tgz"
        in result.files["kit.dockerfile"]
    )
    assert "RUN echo opencode-1.0.0-4096" in result.files["kit.dockerfile"]
    assert 'ENV FAKE_HOME="/opt/fake"' in result.files["kit.dockerfile"]
    assert result.files["kit.dockerfile"].endswith("USER agent\n")
    assert "run-check opencode-version" in result.files["checks.sh"]
    assert "Opencode agent 1.0.0." in result.files["instructions.md"]


def test_render_pinned_release_and_arch() -> None:
    """Закреплённый выпуск и архитектура берутся из входов рендера."""
    result = render_image(
        name="mini",
        image=make_image(agent=ImageAgent(kind="opencode", release="0.9.0")),
        catalog=mini_catalog(),
        groups=[],
        provider=None,
        certificates=[],
        arch=AssetArch.ARM64,
    )
    assert "assets/opencode-0.9.0-linux-arm64.tar.gz" in result.files["kit.dockerfile"]
    assert [asset.target for asset in result.assets] == ["assets/opencode-0.9.0-linux-arm64.tar.gz"]


def test_render_deterministic() -> None:
    """Повторный рендер тех же входов даёт те же файлы байт в байт (10.8)."""
    image = make_image(tools=["fake"])
    first = render_image(
        name="mini",
        image=image,
        catalog=mini_catalog(),
        groups=[],
        provider=None,
        certificates=[],
    )
    second = render_image(
        name="mini",
        image=image,
        catalog=mini_catalog(),
        groups=[],
        provider=None,
        certificates=[],
    )
    assert first == second
    for content in first.files.values():
        assert "\r" not in content
        assert content.endswith("\n")


def test_render_env_of_tool_precedes_its_build_steps() -> None:
    """Переменные инструмента стоят до его строк — действуют на шагах сборки
    (CH-26: `dotnet --version` падал, пока переменная была только в конце);
    переменные образа — в конце и перекрывают рецепты (10.8)."""
    result = render_image(
        name="mini",
        image=make_image(tools=["fake"], env={"FAKE_HOME": "/opt/overridden", "NOTE": "x"}),
        catalog=mini_catalog(),
        groups=[],
        provider=None,
        certificates=[],
    )
    lines = result.files["kit.dockerfile"].splitlines()
    header = lines.index("# --- tool: fake ---")
    tool_env = lines.index('ENV FAKE_HOME="/opt/fake"')
    first_step = next(
        index
        for index in range(header + 1, len(lines))
        if lines[index].startswith(("COPY ", "RUN "))
    )
    environment = lines.index("# --- environment ---")
    assert header < tool_env < first_step < environment
    assert lines[environment + 1 : environment + 3] == [
        'ENV FAKE_HOME="/opt/overridden"',
        'ENV NOTE="x"',
    ]


def test_render_policy_sorted_and_deduplicated() -> None:
    """Хосты политики: сортировка, дедупликация, deny поверх, hostServices образа."""
    group = NetworkGroup(
        schema_version=1,
        title="Op",
        hosts=["b.example.com:443", "a.example.com:443", "a.example.com:443"],
    )
    image = make_image(
        network=ImageNetwork(
            groups=["op"],
            allow=["zz.host:443"],
            deny=["telemetry.example.com", "telemetry.example.com"],
            host_services=["localhost:1234"],
        )
    )
    result = render_image(
        name="mini",
        image=image,
        catalog=mini_catalog(),
        groups=[GroupSource("op", group)],
        provider=None,
        certificates=[],
    )
    text = result.files["kit.yaml"]
    assert (
        "allow: [a.example.com:443, b.example.com:443, localhost:1234,"
        " opencode.example.com:443, zz.host:443]" in text
    )
    assert "deny: [telemetry.example.com]" in text


def test_render_shell_agent_has_no_config_and_no_provides() -> None:
    """Агент shell: без provides, без конфигурации, без ассетов и слоёв."""
    result = render_image(
        name="bare",
        image=make_image(agent=ImageAgent(kind="shell")),
        catalog=mini_catalog(),
        groups=[],
        provider=None,
        certificates=[],
    )
    assert "provides" not in result.files["kit.yaml"]
    assert result.assets == ()
    assert "USER root" not in result.files["kit.dockerfile"]
    assert "FROM example/shell:tag@sha256:" in result.files["kit.dockerfile"]


def test_render_certificates_layer_and_checks() -> None:
    """Сертификаты: COPY в системное хранилище, update-ca-certificates и проверки (FR-CRT-05).

    Файл в хранилище — ``.crt``: ``update-ca-certificates`` читает в каталоге
    только такие файлы (файл ``.pem`` из кита в песочнице не доверялся). Проверка
    сборки — доверие через системный пакет, а не «файл разбирается».
    """
    result = render_image(
        name="mini",
        image=make_image(),
        catalog=mini_catalog(),
        groups=[],
        provider=None,
        certificates=[CertificateSource("corp-root-ca", "ef" * 32)],
    )
    dockerfile = result.files["kit.dockerfile"]
    assert (
        "COPY assets/certs/corp-root-ca.pem /usr/local/share/ca-certificates/corp-root-ca.crt"
        in dockerfile
    )
    assert "RUN update-ca-certificates" in dockerfile
    checks = result.files["checks.sh"]
    assert "check-result cert.corp-root-ca" in checks
    assert (
        "openssl verify -CAfile /etc/ssl/certs/ca-certificates.crt "
        "/usr/local/share/ca-certificates/corp-root-ca.crt"
    ) in checks
    assert "corp-root-ca.pem -noout" not in checks
    assert "certificate.corp-root-ca" in result.inputs


def test_render_certificate_is_a_file_backed_asset() -> None:
    """Сертификат — ассет кита с файловым источником: цель объявлена и хеширована.

    До правки PEM не попадал в каталог кита, и кит с сертификатом нельзя было
    собрать: Dockerfile ссылался на необъявленный путь (ревью P0/P1).
    """
    result = render_image(
        name="mini",
        image=make_image(),
        catalog=mini_catalog(),
        groups=[],
        provider=None,
        certificates=[CertificateSource("corp-root-ca", "ef" * 32)],
    )
    cert_assets = [asset for asset in result.assets if asset.target.startswith("assets/certs/")]
    assert [asset.target for asset in cert_assets] == ["assets/certs/corp-root-ca.pem"]
    asset = cert_assets[0]
    assert asset.url == "file:certs/corp-root-ca.pem"  # без машинных путей (10.8, п.1)
    assert asset.digest == "ef" * 32
    assert asset.algorithm == "sha256"


def test_render_recipe_asset_conflicts_with_certificate() -> None:
    """Ассет рецепта на цели сертификата с другим хешем — render.asset_conflict."""
    from sbx_studio.render.ports import AssetRef
    from sbx_studio.render.render import _with_certificate_assets

    base = [
        AssetRef(
            url="https://example.com/x.pem",
            digest="ab" * 32,
            algorithm="sha256",
            target="assets/certs/corp-ca.pem",
        )
    ]
    with pytest.raises(CodeError) as error:
        _with_certificate_assets(base, [CertificateSource("corp-ca", "ef" * 32)])
    assert error.value.body.code == "render.asset_conflict"


def test_render_unknown_tool() -> None:
    """Неизвестный инструмент — CodeError render.tool_unknown."""
    with pytest.raises(CodeError) as tool_error:
        render_image(
            name="x",
            image=make_image(tools=["ghost"]),
            catalog=mini_catalog(),
            groups=[],
            provider=None,
            certificates=[],
        )
    assert tool_error.value.body.code == "render.tool_unknown"


def test_render_opencode_config_from_provider() -> None:
    """Конфигурация агента OpenCode собирается из провайдера (5.2.3)."""
    from sbx_studio.library.models import (
        AuthSecret,
        OpencodeAgentOptions,
        Provider,
        ProviderAgent,
        ProviderAuth,
        ProviderModel,
    )

    provider = Provider(
        schema_version=1,
        title="Corp Open WebUI",
        endpoint="https://ai.example.local/api/v1",
        auth=ProviderAuth(secret=AuthSecret(host="ai.example.local", env="CORP_KEY")),
        models=[ProviderModel(id="qwen3-coder:30b", context=262144)],
        default_model="qwen3-coder:30b",
        agent=ProviderAgent(opencode=OpencodeAgentOptions(name="Open WebUI", npm="@ai-sdk/x")),
    )
    result = render_image(
        name="opencode",
        image=make_image(),
        catalog=mini_catalog(),
        groups=[],
        provider=ProviderSource("corp", provider),
        certificates=[],
    )
    assert "agent/opencode.json" in result.files
    config = result.files["agent/opencode.json"]
    assert '"apiKey": "{env:CORP_KEY}"' in config
    assert '"npm": "@ai-sdk/x"' in config
    assert '"baseURL": "https://ai.example.local/api/v1"' in config
    assert '"model": "qwen3-coder:30b"' in config


def test_render_tool_params_invalid() -> None:
    """Параметры инструмента против схемы записи: render.tool_params_invalid."""
    with pytest.raises(CodeError) as error:
        render_image(
            name="x",
            image=make_image(tools=[{"fake": {"unknown": True}}]),
            catalog=mini_catalog(),
            groups=[],
            provider=None,
            certificates=[],
        )
    assert error.value.body.code == "render.tool_params_invalid"


def test_render_metadata_release_used_for_unpinned_tool() -> None:
    """Закреплённый выпуск вне каталога берётся из разрешённых метаданных."""
    image = make_image(tools=[{"met": {"sdk": "9.9.9"}}])
    release = resolved_release("9.9.9", "met-9.9.9-linux-x64.tar.gz", FAKE_ASSET_DIGEST)
    result = render_image(
        name="x",
        image=image,
        catalog=mini_catalog(),
        groups=[],
        provider=None,
        certificates=[],
        metadata_releases={"met": release},
    )
    assert "COPY assets/met-9.9.9-linux-x64.tar.gz /tmp/met.tgz" in result.files["kit.dockerfile"]
    assert "met.example.com:443" in result.files["kit.yaml"]
    assert "Met tool 9.9.9." in result.files["instructions.md"]


def test_render_unresolved_release_error() -> None:
    """Выпуска нет ни в каталоге, ни в метаданных — render.release_unresolved."""
    with pytest.raises(CodeError) as error:
        render_image(
            name="x",
            image=make_image(tools=[{"met": {"sdk": "9.9.9"}}]),
            catalog=mini_catalog(),
            groups=[],
            provider=None,
            certificates=[],
        )
    assert error.value.body.code == "render.release_unresolved"
    assert error.value.body.hints == ["render.hint.metadata"]


def test_parse_dotnet_metadata_builds_release() -> None:
    """Разбор releases.json: имя файла по шаблону, hash и дата выпуска."""
    catalog = mini_catalog()
    tool = catalog.tools["met"]
    payload = metadata_payload("9.9.9", "met-9.9.9-linux-x64.tar.gz", "cc" * 64)
    release = parse_dotnet_metadata(payload, tool, "9.9.9", AssetArch.X64)
    assert release.version == "9.9.9"
    assert release.assets[0].name == "met-9.9.9-linux-x64.tar.gz"
    assert release.assets[0].digest.value == "cc" * 64
    assert release.released_at is not None
