"""Стартовая библиотека образов (FR-ONB-07, 5.2.7).

Создаёт в пустой папке манифест ``library.yaml``, сетевую группу ``opencode``
и образ ``opencode`` — агент без инструментов с сервером на 4096. После записи
библиотека проходит собственную проверку. Непустая папка — ``library.not_empty``
(папка с манифестом — ``library.already_exists``).
"""

from __future__ import annotations

import shutil
import tempfile
from collections.abc import Callable
from pathlib import Path

from sbx_studio.library.validate import DIR_BY_KIND, validate_library
from sbx_studio.library.yaml_io import NEW_FORMATTING, dump_bytes, new_map
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Params
from sbx_studio.store.atomic import atomic_write_bytes

MANIFEST_NAME = "library.yaml"
GITIGNORE_CONTENT = ".studio/\n"


def create_starter_library(
    root: Path,
    *,
    title: str | None = None,
    writer: Callable[[Path, bytes], None] = atomic_write_bytes,
) -> None:
    """Пишет стартовый набор в пустую папку; непустая — ошибка с кодом.

    ``title`` — название в манифесте; по умолчанию имя папки. Набор пишется
    целиком во временном каталоге рядом и переносится на место одним rename:
    сбой на любом файле не оставляет частичную библиотеку, и повтор создания
    проходит успешно. После записи выполняется проверка библиотеки, и её
    ошибки поднимаются как ``library.validation_failed``.
    """
    if not root.is_absolute():
        raise _error("library.path_invalid", {"path": str(root)})
    existing_empty = False
    if root.exists():
        if not root.is_dir():
            raise _error("library.path_invalid", {"path": str(root)})
        entries = list(root.iterdir())
        if entries:
            if (root / MANIFEST_NAME).exists():
                raise _error("library.already_exists", {"path": str(root)})
            raise _error("library.not_empty", {"path": str(root)})
        existing_empty = True
    library_title = title if title is not None else root.name
    root.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=f".{root.name}.", dir=root.parent))
    removed_empty = False
    try:
        (staging / DIR_BY_KIND["group"]).mkdir()
        (staging / DIR_BY_KIND["image"]).mkdir()
        manifest = new_map({"schema": 1, "title": library_title})
        manifest.yaml_set_start_comment(
            "Манифест библиотеки образов.\n"
            "Имя файла без расширения — идентификатор сущности (модель данных, 5.2)."
        )
        files: dict[Path, bytes] = {
            staging / MANIFEST_NAME: dump_bytes(manifest, NEW_FORMATTING),
            staging / DIR_BY_KIND["group"] / "opencode.yaml": (
                "# Сетевая группа агента OpenCode: сайт и каталог моделей.\n"
                "# Хосты — домены, шаблоны одним уровнем, с портом или без "
                "(модель данных, 5.2.2).\n"
                "schema: 1\n"
                'title: "OpenCode"\n'
                "comment: >\n"
                "  Сайт и каталог моделей агента: документация, выпуски, список моделей.\n"
                "hosts:\n"
                "  - opencode.ai:443\n"
                '  - "*.opencode.ai:443"\n'
                "  - models.dev:443\n"
                '  - "*.models.dev:443"\n'
                "probe: https://opencode.ai\n"
            ).encode(),
            staging / DIR_BY_KIND["image"] / "opencode.yaml": (
                "# Образ с агентом OpenCode — стартовый набор (модель данных, 5.2.7).\n"
                "# Агент без инструментов; выпуск по умолчанию берётся из каталога агентов.\n"
                "schema: 1\n"
                'title: "OpenCode"\n'
                'version: "0.1.0"\n'
                "agent:\n"
                "  kind: opencode\n"
                "network:\n"
                "  groups:\n"
                "    - opencode\n"
                "server:\n"
                "  autostart: true\n"
                "  port: 4096\n"
            ).encode(),
            staging / ".gitignore": GITIGNORE_CONTENT.encode("utf-8"),
        }
        for target, data in files.items():
            writer(target, data)
        result = validate_library(staging)
        if not result.ok:
            raise CodeError(
                ErrorBody(
                    code="library.validation_failed",
                    params={"file": MANIFEST_NAME},
                    details=list(result.issues),
                    technical="starter library failed own validation",
                )
            )
        if existing_empty:
            root.rmdir()
            removed_empty = True
        staging.rename(root)
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        if removed_empty and not root.exists():
            root.mkdir(exist_ok=True)
        raise


def _error(code: str, params: Params, *, technical: str = "") -> CodeError:
    return CodeError(ErrorBody(code=code, params=params, technical=technical))


__all__ = ["GITIGNORE_CONTENT", "MANIFEST_NAME", "create_starter_library"]
