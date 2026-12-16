"""Демо-режим (10.12, T-1.9.3): всё для работы ядра без настоящего `sbx`.

Состав: источник демо-данных (`fixtures/demo-library`, `fixtures/sbx` —
в замороженной сборке они лежат рядом с пакетом, раздел 10.13), идемпотентная
копия библиотеки в каталог данных с регистрацией в настройках, `FakeSbx` на
записанных ответах и `DemoAssetFetcher` — имитация загрузки ассетов рендера
с прогрессом, строками журнала и сценарием сбоя. Сеть демо-режим не трогает
(NFR-PKG-05): ни HTTP-клиента, ни процессов.

Модуль живёт в `app`, потому что собирает службы для корня композиции
(`composition.py` — единственное место композиции, 10.2).
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from importlib.resources import files as package_files
from importlib.resources.abc import Traversable
from pathlib import Path
from urllib.parse import urlsplit

from sbx_studio.library.service import MANIFEST_NAME
from sbx_studio.render.ports import AssetProgressCallback, AssetRef
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.shared.models import DownloadProgress
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue
from sbx_studio.shared.text import Params
from sbx_studio.store.settings import LibraryRef, Settings, SettingsStore, new_library_id

_logger = logging.getLogger(__name__)

#: Каталог демо-библиотеки внутри каталога данных ядра.
DEMO_LIBRARY_DIRNAME = "demo-library"

#: Детерминированный идентификатор демо-библиотеки в настройках (шаблон `lib-[0-9a-f]{8}`).
DEMO_LIBRARY_ID = "lib-decafbad"

#: Название демо-библиотеки в списке настроек и в манифесте.
DEMO_LIBRARY_NAME = "Демо-библиотека"

# Сценарий сбоя (10.12): имена демо-образов, у которых «загрузка» ассета
# падает закодированной ошибкой, чтобы показать карточку ошибки. Имя образа —
# имя файла библиотеки; в самих данных стоит комментарий-пояснение.
DEMO_FAILING_IMAGES: frozenset[str] = frozenset({"demo-asset-fail"})

#: Код ошибки сценария сбоя; параметры и подробности — в словарях интерфейса.
DEMO_ASSET_FAIL_CODE = "demo.asset_download_failed"

#: Подробность («почему») карточки сценария сбоя; действия — кодами в `_fail_error`.
DEMO_ASSET_WHY_CODE = "demo.asset_download_unreachable"

# Имитация загрузки (10.12): «несколько секунд на ассет, 20-40 секунд на образ
# с инструментами» — по умолчанию 7 с на ассет (у образа с тремя инструментами
# 4 ассета, итого 28 с). Тесты подменяют константу или передают своё значение.
DEMO_ASSET_SECONDS = 7.0

# Число шагов внутри «скачивания» одного ассета: между ними отмена вступает
# в силу мгновенно (sleep на цикле событий), а файл пишется одним куском в конце.
DEMO_ASSET_STEPS = 8

# Объём «скачанного» файла: байтов достаточно, чтобы файл был похож на ассет,
# содержание детерминировано хешем ассета (повторный рендер даёт те же байты).
DEMO_ASSET_FILL_BYTES = 128 * 1024


# --- источники демо-данных ---------------------------------------------------


def _package_demo_dir(name: str) -> Traversable | None:
    """Демо-данные рядом с пакетом (замороженная сборка, раздел 10.13)."""
    candidate: Traversable = package_files("sbx_studio") / name
    return candidate if candidate.is_dir() else None


def _repo_demo_dir(name: str) -> Path | None:
    """Демо-данные рабочего дерева (запуск из исходников и тесты)."""
    candidate = Path(__file__).resolve().parents[3] / "fixtures" / name
    return candidate if candidate.is_dir() else None


def demo_library_source() -> Traversable:
    """Каталог `fixtures/demo-library`: из ресурсов пакета или рабочего дерева."""
    source = _package_demo_dir("demo_library") or _repo_demo_dir("demo-library")
    if source is None:
        raise CodeError(
            ErrorBody(
                code="demo.source_missing",
                params={"what": "library"},
                technical="demo library data is not installed with the package "
                "and the repository checkout is not found",
            )
        )
    return source


def demo_records_dir() -> Path:
    """Каталог записей `fixtures/sbx` для `FakeSbx`; тот же порядок источников."""
    source = _package_demo_dir("demo_records") or _repo_demo_dir("sbx")
    if source is None:
        raise CodeError(
            ErrorBody(
                code="demo.source_missing",
                params={"what": "records"},
                technical="demo sbx records are not installed with the package "
                "and the repository checkout is not found",
            )
        )
    return Path(str(source))


def demo_sbx_api() -> FakeSbx:
    """Поддельный `sbx` демо-режима: тот же `SbxApi` на записанных ответах."""
    return FakeSbx(RecordStore(demo_records_dir()))


# --- копия библиотеки и регистрация в настройках -----------------------------


def copy_demo_library(target: Path, source: Traversable | None = None) -> bool:
    """Копирует демо-библиотеку в каталог данных; идемпотентно (10.12).

    Существующие файлы не перезаписываются — правки пользователя переживают
    перезапуск; дописывается только то, чего в целевом каталоге нет (первая
    копия или прерванная посреди). Манифест пишется последним: пока его нет,
    копия считается незавершённой. Возвращает истину, если при этом вызове
    записан хотя бы один файл.
    """
    origin = source if source is not None else demo_library_source()
    target.mkdir(parents=True, exist_ok=True)
    written = _copy_missing(origin, target, skip={MANIFEST_NAME})
    manifest = target / MANIFEST_NAME
    if not manifest.exists():
        manifest.write_bytes((origin / MANIFEST_NAME).read_bytes())
        written = True
    if written:
        _logger.info("demo library copied to %s", target)
    return written


def _copy_missing(source: Traversable, target: Path, *, skip: set[str]) -> bool:
    """Рекурсивно копирует только отсутствующие файлы; существующие не трогает."""
    written = False
    for entry in source.iterdir():
        if entry.name in skip:
            continue
        path = target / entry.name
        if entry.is_dir():
            path.mkdir(parents=True, exist_ok=True)
            written = _copy_missing(entry, path, skip=set()) or written
        elif not path.exists():
            path.write_bytes(entry.read_bytes())
            written = True
    return written


def attach_demo_library(settings: SettingsStore, root: Path) -> bool:
    """Регистрирует демо-библиотеку в настройках; делает текущей, если текущей нет.

    Библиотека по тому же пути не дублируется; текущая пользователя не
    переключается. Возвращает истину, если запись добавлена при этом вызове.
    """
    added: list[bool] = []

    def mutate(data: Settings) -> None:
        for item in data.libraries:
            if Path(item.path) == root:
                if data.current_library is None:
                    data.current_library = item.id
                added.append(False)
                return
        library_id = (
            DEMO_LIBRARY_ID
            if all(item.id != DEMO_LIBRARY_ID for item in data.libraries)
            else new_library_id()
        )
        data.libraries.append(LibraryRef(id=library_id, name=DEMO_LIBRARY_NAME, path=str(root)))
        if data.current_library is None:
            data.current_library = library_id
        added.append(True)

    settings.update(mutate)
    return added[0]


def ensure_demo_library(
    settings: SettingsStore, data_dir: Path, *, source: Traversable | None = None
) -> Path:
    """Полная подготовка демо-библиотеки: копия в каталог данных и регистрация.

    Вызывается на старте ядра в демо-режиме (до слежения за файлами); путь
    демо-библиотеки — `<каталог данных>/demo-library`.
    """
    root = data_dir / DEMO_LIBRARY_DIRNAME
    copy_demo_library(root, source)
    attach_demo_library(settings, root)
    return root


# --- имитация загрузки ассетов ----------------------------------------------


class DemoAssetFetcher:
    """Имитация загрузки ассетов рендера без сети (10.12, NFR-PKG-05).

    Протокол `AssetFetcher`: на каждый ассет — «скачивание» из нескольких
    шагов с ожиданием на цикле событий, затем детерминированный файл в кит.
    Отмена операции вступает в силу между шагами мгновенно: потоков и
    таймеров имитация не создаёт, сирот не остаётся. Прогресс по ассетам и
    строки журнала даёт сама служба рендера после завершения «скачивания».

    Сценарий сбоя: ассет образа из `failing_images` падает после пары шагов
    закодированной ошибкой `demo.asset_download_failed`.
    """

    def __init__(
        self,
        *,
        seconds_per_asset: float | None = None,
        steps: int = DEMO_ASSET_STEPS,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        failing_images: frozenset[str] = DEMO_FAILING_IMAGES,
        fill_bytes: int = DEMO_ASSET_FILL_BYTES,
    ) -> None:
        # Константа читается при создании: тесты подменяют её monkeypatch'ем.
        self._seconds = DEMO_ASSET_SECONDS if seconds_per_asset is None else seconds_per_asset
        self._steps = max(1, steps)
        self._sleep = sleep
        self._failing_images = failing_images
        self._fill_bytes = fill_bytes

    async def fetch(
        self,
        asset: AssetRef,
        destination: Path,
        *,
        on_progress: AssetProgressCallback | None = None,
    ) -> Path:
        step = self._seconds / self._steps
        image = _image_of(destination)
        if image is not None and image in self._failing_images:
            await self._sleep(step)
            await self._sleep(step)
            raise CodeError(_fail_error(asset, image))
        for index in range(1, self._steps + 1):
            await self._sleep(step)
            if on_progress is not None:
                # Имитация кормит прогресс событиями, как настоящая загрузка.
                on_progress(
                    DownloadProgress(
                        done=self._fill_bytes * index // self._steps,
                        total=self._fill_bytes,
                        rate=self._fill_bytes / self._seconds if self._seconds else None,
                    )
                )
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(_demo_bytes(asset, self._fill_bytes))
        return destination


def _image_of(destination: Path) -> str | None:
    """Имя образа из пути кита `<библиотека>/.studio/images/<имя>/kit/...`.

    `images` ищется после `.studio`: в самом пути к каталогу данных тоже может
    быть каталог `images` — по нему сценарий сбоя не распознаётся.
    """
    parts = destination.parts
    if ".studio" in parts:
        rest = parts[parts.index(".studio") + 1 :]
        if len(rest) >= 2 and rest[0] == "images":
            return rest[1]
    return None


def _fail_params(asset: AssetRef, image: str) -> Params:
    return {"asset": asset.target, "image": image, "url": asset.url}


def _fail_error(asset: AssetRef, image: str) -> ErrorBody:
    """Карточка ошибки из трёх частей (12.13): что случилось, почему, что сделать.

    Сценарий сбоя существует ради этой карточки (10.12): причина и действия
    идут кодами, интерфейс переводит по словарю.
    """
    host = urlsplit(asset.url).netloc
    return ErrorBody(
        code=DEMO_ASSET_FAIL_CODE,
        params=_fail_params(asset, image),
        details=[Issue(code=DEMO_ASSET_WHY_CODE, params={"host": host})],
        hints=[
            "demo.hint.retry_render",
            "demo.hint.try_another_image",
        ],
        technical=f"demo scenario: asset download of {asset.target} failed for image {image}",
    )


def _demo_bytes(asset: AssetRef, size: int) -> bytes:
    """Детерминированное содержание «скачанного» ассета: хеш ассета в шапке."""
    header = (
        f"sbx-studio demo asset {asset.target}\n"
        f"{asset.algorithm}:{asset.digest}\n"
        f"url: {asset.url}\n"
    ).encode()
    filler = (b"demo\n",) * (max(1, size - len(header)) // 5 + 1)
    payload = header + b"".join(filler)
    return payload[:size] if len(payload) > size else payload


__all__ = [
    "DEMO_ASSET_FAIL_CODE",
    "DEMO_ASSET_SECONDS",
    "DEMO_ASSET_WHY_CODE",
    "DEMO_FAILING_IMAGES",
    "DEMO_LIBRARY_DIRNAME",
    "DEMO_LIBRARY_ID",
    "DEMO_LIBRARY_NAME",
    "DemoAssetFetcher",
    "attach_demo_library",
    "copy_demo_library",
    "demo_library_source",
    "demo_records_dir",
    "demo_sbx_api",
    "ensure_demo_library",
]
