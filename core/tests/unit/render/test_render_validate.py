"""Тесты собственной проверки кита: дескриптор, рецепты, файлы, ассеты (FR-IMG-08)."""

from __future__ import annotations

from sbx_studio.library.models import Image
from sbx_studio.render.ports import CertificateSource
from sbx_studio.render.render import RenderResult, render_image
from sbx_studio.render.validate import validate_kit

from .fakes import mini_catalog


def render() -> RenderResult:
    image = Image.model_validate(
        {
            "schema_version": 1,
            "title": "t",
            "version": "1.0.0",
            "agent": {"kind": "opencode"},
            "tools": ["fake"],
            "server": {"port": 4096},
        }
    )
    return render_image(
        name="demo",
        image=image,
        catalog=mini_catalog(),
        groups=[],
        provider=None,
        certificates=[],
    )


def test_valid_render_has_no_issues() -> None:
    """Корректный рендер: ни одной проблемы собственной проверки."""
    result = render()
    assert validate_kit(result) == []


def test_render_with_certificate_has_no_issues() -> None:
    """Кит с сертификатом проходит собственную проверку: COPY-цель объявлена ассетом.

    До правки `image.validate` всегда падал с render.kit.dockerfile_unknown_copy_source:
    PEM-сертификат не входил в объявленные источники (ревью P0).
    """
    result = render_image(
        name="demo",
        image=Image.model_validate(
            {
                "schema_version": 1,
                "title": "t",
                "version": "1.0.0",
                "agent": {"kind": "opencode"},
                "tools": ["fake"],
                "server": {"port": 4096},
            }
        ),
        catalog=mini_catalog(),
        groups=[],
        provider=None,
        certificates=[CertificateSource("corp-ca", "ef" * 32)],
    )
    assert validate_kit(result) == []


def test_missing_required_file_is_reported() -> None:
    """Нет обязательного файла — render.kit.missing_file с путём."""
    result = render()
    files = dict(result.files)
    del files["checks.sh"]
    issues = validate_kit(
        type(result)(
            name=result.name,
            files=files,
            assets=result.assets,
            inputs=result.inputs,
            provider_name=None,
        )
    )
    assert [issue.code for issue in issues] == ["render.kit.missing_file"]
    assert issues[0].params == {"path": "checks.sh"}


def test_bad_descriptor_schema_version() -> None:
    """schemaVersion не «3» — render.kit.descriptor_schema_version."""
    result = render()
    files = dict(result.files)
    files["kit.yaml"] = files["kit.yaml"].replace("schemaVersion: '3'", 'schemaVersion: "2"')
    issues = validate_kit(
        type(result)(
            name=result.name,
            files=files,
            assets=result.assets,
            inputs=result.inputs,
            provider_name=None,
        )
    )
    assert "render.kit.descriptor_schema_version" in [issue.code for issue in issues]


def test_descriptor_without_network_policy() -> None:
    """Дескриптор без сетевой политики — render.kit.descriptor_no_network_policy."""
    result = render()
    files = dict(result.files)
    lines = [
        line
        for line in files["kit.yaml"].splitlines()
        if "network-policy" not in line
        and "allow:" not in line
        and "deny:" not in line
        and "runtime:" not in line
    ]
    files["kit.yaml"] = "\n".join(lines) + "\n"
    issues = validate_kit(
        type(result)(
            name=result.name,
            files=files,
            assets=result.assets,
            inputs=result.inputs,
            provider_name=None,
        )
    )
    codes = [issue.code for issue in issues]
    assert "render.kit.descriptor_no_network_policy" in codes


def test_dockerfile_unknown_copy_source() -> None:
    """COPY несуществующего источника — render.kit.dockerfile_unknown_copy_source."""
    result = render()
    files = dict(result.files)
    files["kit.dockerfile"] = files["kit.dockerfile"].replace(
        "COPY assets/fake-2.0.0-linux-x64.tar.gz",
        "COPY assets/ghost.tar.gz",
    )
    issues = validate_kit(
        type(result)(
            name=result.name,
            files=files,
            assets=result.assets,
            inputs=result.inputs,
            provider_name=None,
        )
    )
    codes = [issue.code for issue in issues]
    assert "render.kit.dockerfile_unknown_copy_source" in codes
    issue = next(i for i in issues if i.code == "render.kit.dockerfile_unknown_copy_source")
    assert issue.params == {"source": "assets/ghost.tar.gz"}


def test_asset_target_outside_assets_prefix() -> None:
    """Ассет вне assets/ — render.kit.asset_target_prefix."""
    result = render()
    moved = type(result.assets[0])(**{**result.assets[0].__dict__, "target": "dist/x.tgz"})
    issues = validate_kit(
        type(result)(
            name=result.name,
            files=result.files,
            assets=(moved,),
            inputs=result.inputs,
            provider_name=None,
        )
    )
    assert "render.kit.asset_target_prefix" in [issue.code for issue in issues]
