"""Подготовка кита для проверки CH-26: рендер эталонного случая и ассеты на хосте.

Запуск из корня репозитория:
  uv run --project core python tools/checks/ch26_kit/prepare_kit.py <каталог-назначения>

Скрипт рендерит эталонный случай `opencode_tools` (каталог кита + render.json),
кладёт сертификат из входа случая и скачивает ассеты из официальных источников
каталога с проверкой хешей — сборщик работает без сети, поэтому всё нужное
должно лежать в `assets/` до сборки (10.8, п.4).
"""

from __future__ import annotations

import hashlib
import shutil
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "core"))

from tests.golden.render.cases import render_case


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print("usage: python tools/checks/ch26_kit/prepare_kit.py <dest-dir>")
        return 1
    dest = Path(argv[0]).resolve()
    dest.mkdir(parents=True, exist_ok=True)

    result = render_case("opencode_tools")
    for relative, content in result.files.items():
        path = dest / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8", newline="\n")
    print(f"rendered {len(result.files)} files into {dest}")

    # Сертификат — из входа эталонного случая (публичный корневой CA). В ките это
    # файловый ассет (`assets/certs/<имя>.pem`, источник `file:certs/…`): настоящее
    # ядро кладёт его шагом ассетов из библиотеки, а этот скрипт — руками.
    cert_src = (
        REPO_ROOT
        / "core"
        / "tests"
        / "golden"
        / "render"
        / "cases"
        / "opencode_tools"
        / "input"
        / "certs"
        / "corp-ca.pem"
    )
    cert_dest = dest / "assets" / "certs" / "corp-ca.pem"
    cert_dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(cert_src, cert_dest)
    print("certificate copied: assets/certs/corp-ca.pem")

    # Ассеты: в render.json только адреса и хеши; файлы скачиваются на хост.
    import json

    manifest = json.loads((dest / "render.json").read_text(encoding="utf-8"))
    cache = dest.parent / "asset-cache"
    cache.mkdir(parents=True, exist_ok=True)
    for asset in manifest["assets"]:
        target = dest / asset["target"]
        if (
            target.exists()
            and _digest_of(target, asset["algorithm"]) == asset["digest"]
        ):
            print(f"asset already present: {asset['target']}")
            continue
        # Кэш по хешу: у разных выпусков бывают одинаковые имена файлов.
        cache_path = cache / f"{asset['digest'][:16]}-{Path(asset['target']).name}"
        if (
            not cache_path.exists()
            or _digest_of(cache_path, asset["algorithm"]) != asset["digest"]
        ):
            print(f"downloading {asset['url']} ...")
            import urllib.request

            urllib.request.urlretrieve(asset["url"], cache_path)
        actual = _digest_of(cache_path, asset["algorithm"])
        if actual != asset["digest"]:
            print(
                f"HASH MISMATCH for {asset['target']}: expected {asset['digest']}, got {actual}"
            )
            return 1
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(cache_path, target)
        print(f"asset ok: {asset['target']} ({cache_path.stat().st_size} bytes)")
    return 0


def _digest_of(path: Path, algorithm: str) -> str:
    """Хеш файла выбранным алгоритмом."""
    hasher = hashlib.new(algorithm)
    with path.open("rb") as handle:
        while chunk := handle.read(1024 * 1024):
            hasher.update(chunk)
    return hasher.hexdigest()


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
