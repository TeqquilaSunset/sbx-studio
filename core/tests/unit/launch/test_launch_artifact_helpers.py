"""Помощники артефактов образа: путь тара и поиск шаблона (T-3.6.13)."""

from __future__ import annotations

from pathlib import Path

from sbx_studio.launch.operations import image_tar_path, template_for_image_present
from sbx_studio.sbx.models import TemplateImage


def test_image_tar_path_points_to_dist_folder(tmp_path: Path) -> None:
    path = image_tar_path(tmp_path / "lib", "demo", "1.2.3")

    assert path == tmp_path / "lib" / ".studio" / "dist" / "demo-1.2.3.tar"


def test_template_for_image_present_matches_repository_and_tag() -> None:
    matching = TemplateImage(
        id="sha256:one",
        repository="docker.io/library/demo",
        tag="1.2.3",
        digest="sha256:one",
    )
    other = TemplateImage(
        id="sha256:two",
        repository="docker.io/library/other",
        tag="1.2.3",
        digest="sha256:two",
    )
    wrong_tag = TemplateImage(
        id="sha256:three",
        repository="docker.io/library/demo",
        tag="2.0.0",
        digest="sha256:three",
    )

    assert template_for_image_present([other, matching], "demo", "1.2.3") is True
    assert template_for_image_present([other], "demo", "1.2.3") is False
    assert template_for_image_present([wrong_tag], "demo", "1.2.3") is False
    assert template_for_image_present([], "demo", "1.2.3") is False
