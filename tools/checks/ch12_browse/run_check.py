"""Проверка CH-12: браузер каталогов на папках разного вида (FR-SBX-03, TD-08).

Запуск из корня репозитория: `uv run --project core python tools/checks/ch12_browse/run_check.py`.
Скрипт обходит диски, папку с кириллицей и пробелами, путь длиннее 260 символов
и сетевой диск, если он есть, и печатает результат каждой попытки.
"""

from __future__ import annotations

import ctypes
import json
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "core"))

from sbx_studio.library.browse import browse  # noqa: E402
from sbx_studio.shared.problems import CodeError  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parents[3]


def drive_type(drive: str) -> int:
    if os.name != "nt":
        return 0
    kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
    return kernel32.GetDriveTypeW(drive)


def network_drives() -> list[str]:
    return [drive for drive in browse(None).entries if drive.kind == "drive" and drive_type(drive.path) == 4]


def check(name: str, attempt: object) -> dict[str, object]:
    result: dict[str, object] = {"check": name}
    try:
        opened = attempt()  # type: ignore[operator]
        result.update({"ok": True, "path": opened.path, "parent": opened.parent,
                       "entries": [entry.model_dump(mode="json", by_alias=True) for entry in opened.entries]})
    except CodeError as error:
        result.update({"ok": False, "code": error.body.code, "technical": error.body.technical})
    return result


def main() -> None:
    report: list[dict[str, object]] = []

    report.append(
        check("корень: список дисков", lambda: browse(None))
    )
    report[-1]["drive_types"] = {
        entry.path: {3: "fixed", 4: "network", 2: "removable", 5: "cdrom"}.get(
            drive_type(entry.path), "other"
        )
        for entry in browse(None).entries
    }

    temp = Path(tempfile.mkdtemp(prefix="ch12-кириллица и пробелы-"))
    (temp / "Вложенная папка").mkdir()
    (temp / "Вложенная папка" / "library.yaml").write_bytes(
        "schema: 1\ntitle: Кириллица\n".encode("utf-8")
    )
    report.append(check("кириллица и пробелы", lambda: browse(str(temp))))

    deep = temp
    for index in range(14):
        deep = deep / f"уровень-{index:02d}-с-довольно-длинным-именем-каталога"
    deep.mkdir(parents=True)
    report.append(
        check("длинный путь (>260 символов)", lambda: browse(str(deep)))
    )
    report.append({"check": "длина пути", "length": len(str(deep))})

    remote = network_drives()
    if remote:
        report.append(check("сетевой диск", lambda: browse(remote[0].path)))
    else:
        report.append({"check": "сетевой диск", "ok": None, "note": "сетевых дисков на машине нет"})

    report.append(
        check("несуществующий путь", lambda: browse(str(temp / "нет-такой-папки")))
    )

    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
