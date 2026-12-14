"""`render.json` — хеши входов и выходов рендера (10.8; T-1.6.2).

Манифест детерминирован: ключи в фиксированном порядке, JSON с отступами,
завершающий перевод строки. Повторный рендер без правок даёт те же байты.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

from sbx_studio.render.render import RENDER_MANIFEST_NAME, RenderResult

MANIFEST_SCHEMA_VERSION = 1


def build_manifest(result: RenderResult) -> dict[str, Any]:
    """Собрать структуру render.json из результата рендера."""
    groups = {
        key.removeprefix("group."): sha
        for key, sha in result.inputs.items()
        if key.startswith("group.")
    }
    certificates = {
        key.removeprefix("certificate."): sha
        for key, sha in result.inputs.items()
        if key.startswith("certificate.")
    }
    provider: dict[str, Any] | None = None
    if result.provider_name is not None:
        provider = {"name": result.provider_name, "sha256": result.inputs["provider"]}
    return {
        "schemaVersion": MANIFEST_SCHEMA_VERSION,
        "image": {"name": result.name},
        "inputs": {
            "image": result.inputs["image"],
            "groups": groups,
            "provider": provider,
            "certificates": certificates,
            "catalogs": {
                "agents": result.inputs["catalog.agents"],
                "tools": result.inputs["catalog.tools"],
            },
        },
        "outputs": {
            path: hashlib.sha256(content.encode("utf-8")).hexdigest()
            for path, content in sorted(result.files.items())
        },
        "assets": [
            {
                "target": asset.target,
                "url": asset.url,
                "digest": asset.digest,
                "algorithm": asset.algorithm,
                "size": asset.size,
            }
            for asset in sorted(result.assets, key=lambda asset: asset.target)
        ],
    }


def manifest_bytes(manifest: dict[str, Any]) -> bytes:
    """Байты файла render.json: UTF-8, отступы, завершающий перевод строки."""
    text = json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
    return text.encode("utf-8")


def manifest_name() -> str:
    return RENDER_MANIFEST_NAME
