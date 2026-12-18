"""Служба конвейера сборки образа (T-2.3.2, T-2.3.3, T-2.3.5).

Подаёт операцию `image.build`, читает и пишет отчёт о сборке, собирает
предпроверку перед сборкой. Отчёт лежит рядом с каталогом кита:
`<библиотека>/.studio/images/<образ>/report.json` (5.2.6); повторный рендер
родительский каталог не удаляет (пишет только внутри `kit/`).
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

from sbx_studio.library.models import IMAGE_NAME_PATTERN, Image
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import RESTART_ERROR_CODE
from sbx_studio.ops.models import Operation
from sbx_studio.pipeline.models import BuildAsset, BuildReport, PreflightReport
from sbx_studio.pipeline.operations import run_build, run_check
from sbx_studio.pipeline.ports import BuilderPort, RenderPort
from sbx_studio.render.render import KIT_CHECKS_NAME, RENDER_MANIFEST_NAME
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized
from sbx_studio.store.atomic import atomic_write_bytes, to_json_bytes

_logger = logging.getLogger("sbx_studio.pipeline.service")

#: Код ошибки CLI «песочницы нет» — убирать нечего.
_NOT_FOUND_CODES = frozenset({"sandbox.not_found"})
#: Подробность той же ошибки в других формах вывода CLI (``sbx/error_catalog.py``).
_NOT_FOUND_DETAILS = frozenset({"cli.sandbox_not_found.cause"})

#: Имя файла отчёта о сборке рядом с каталогом кита.
REPORT_NAME = "report.json"

#: Префикс и предел имени сборочной песочницы (2-63 символа: буквы, цифры, дефисы, точки).
SANDBOX_PREFIX = "sbxstudio-build-"
#: Префикс имени песочницы повтора проверок (T-3.9.9).
CHECK_SANDBOX_PREFIX = "sbxstudio-check-"
SANDBOX_NAME_MAX = 63


class PipelineService:
    """Служба конвейера сборки: подача, отчёт, предпроверка."""

    def __init__(
        self,
        engine: OperationEngine,
        render: RenderPort,
        client: SbxApi | None,
        builder: BuilderPort | None,
        scrubber: SecretScrubber,
        demo: bool = False,
    ) -> None:
        self._engine = engine
        self._render = render
        self._client = client
        self._builder = builder
        self._scrubber = scrubber
        self._demo = demo

    @property
    def client(self) -> SbxApi | None:
        return self._client

    @property
    def builder(self) -> BuilderPort | None:
        return self._builder

    @property
    def render(self) -> RenderPort:
        return self._render

    @property
    def demo(self) -> bool:
        return self._demo

    @property
    def engine(self) -> OperationEngine:
        return self._engine

    def ensure_image(self, name: str) -> Image:
        """Описание образа; неизвестный образ — render.image_not_found."""
        return self._render.ensure_image(name)

    def kit_dir(self, name: str) -> Path:
        """Каталог кита образа (результат рендера)."""
        return self._render.kit_dir(name)

    @staticmethod
    def sandbox_name(image: str, operation_id: str) -> str:
        """Имя сборочной песочницы: `sbxstudio-build-<образ>-<6 символов id>`.

        Образ в нижнем регистре: буквы и цифры, остальное — один дефис; имя
        целиком не длиннее 63 символов. Без идентификатора операции (пустая
        строка) берутся шесть hex-символов нового uuid4.
        """
        return _sandbox_name(SANDBOX_PREFIX, image, operation_id)

    @staticmethod
    def check_sandbox_name(image: str, operation_id: str) -> str:
        """Имя песочницы повтора проверок: `sbxstudio-check-<образ>-<6 символов id>`."""
        return _sandbox_name(CHECK_SANDBOX_PREFIX, image, operation_id)

    def remove_orphan_build_sandboxes(self, operations: Sequence[Operation]) -> list[str]:
        """После старта ядра: убирает сборочные песочницы операций сборки, прерванных перезапуском.

        Жёсткое завершение ядра во время сборки не даёт обработчику убрать
        песочницу ``sbxstudio-build-…`` — она остаётся в ``sbx`` (ручная матрица
        выпуска, строка 13). Берутся операции ``image.build`` с причиной «ядро
        перезапущено»; имя выводится из образа и идентификатора операции, шаг
        сборки не проверяется — последняя запись истории может отставать от
        состояния шагов. Отсутствующая песочница — не ошибка, неудаление — строка
        в журнале. Возвращает имена убранных песочниц.
        """
        client = self._client
        if client is None or self._demo:
            return []
        removed: list[str] = []
        for operation in operations:
            if operation.type != "image.build" or operation.object is None:
                continue
            if operation.error is None or operation.error.code != RESTART_ERROR_CODE:
                continue
            sandbox = self.sandbox_name(operation.object, operation.id)
            try:
                client.remove_sandbox(sandbox)
            except SbxError as error:
                not_found = error.body.code in _NOT_FOUND_CODES or any(
                    detail.code in _NOT_FOUND_DETAILS for detail in error.body.details
                )
                if not not_found:
                    _logger.warning(
                        "build sandbox %s of interrupted operation %s was not removed: %s",
                        sandbox,
                        operation.id,
                        error.body.code,
                    )
                continue
            removed.append(sandbox)
            _logger.info(
                "removed build sandbox %s left by interrupted operation %s",
                sandbox,
                operation.id,
            )
        return removed

    async def submit_build(
        self,
        name: str,
        *,
        template: bool = True,
        tool_overrides: Mapping[str, str] | None = None,
    ) -> Operation:
        """Подать операцию `image.build`; подмены версий проверяются до постановки."""
        self.ensure_image(name)
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        overrides = dict(tool_overrides or {})
        if overrides:
            self._render.validate_tool_overrides(name, overrides)
        return self._engine.submit(
            lambda ctx: run_build(ctx, self, name, template=template, tool_overrides=overrides),
            type="image.build",
            title=Localized(code="op.image.build", params={"name": name}),
            object=name,
            params={
                "name": name,
                "template": template,
                "tool_overrides": dict(tool_overrides or {}),
            },
        )

    async def submit_check(self, name: str) -> Operation:
        """Подать повтор проверок `image.check` по сохранённому шаблону (T-3.9.9)."""
        self.ensure_image(name)
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        report = self.report(name)
        if report is None or report.template is None:
            raise CodeError(
                ErrorBody(
                    code="pipeline.template_missing",
                    params={"name": name},
                    hints=["pipeline.hint.build_first"],
                    technical=f"image {name} has no built template to run checks in",
                )
            )
        if not (self.kit_dir(name) / KIT_CHECKS_NAME).is_file():
            raise CodeError(
                ErrorBody(
                    code="pipeline.checks_script_missing",
                    params={"name": name},
                    technical=f"checks script is missing in the kit of image {name}",
                )
            )
        return self._engine.submit(
            lambda ctx: run_check(ctx, self, name),
            type="image.check",
            title=Localized(code="op.image.check", params={"name": name}),
            object=name,
        )

    def _report_path(self, name: str) -> Path:
        return self.kit_dir(name).parent / REPORT_NAME

    def report(self, name: str) -> BuildReport | None:
        """Отчёт о последней сборке; файла нет (или имя неверно) — None."""
        if re.fullmatch(IMAGE_NAME_PATTERN, name) is None:
            return None
        path = self._report_path(name)
        if not path.is_file():
            return None
        return BuildReport.model_validate_json(path.read_text(encoding="utf-8"))

    def write_report(self, report: BuildReport) -> None:
        """Атомарно пишет отчёт о сборке; значения ключей скрываются фильтром."""
        path = self._report_path(report.image)
        text = to_json_bytes(report).decode("utf-8")
        payload = self._scrubber.hide(text).encode("utf-8")
        atomic_write_bytes(path, payload)

    def preflight(self, name: str) -> PreflightReport:
        """Предпроверка перед сборкой: ассеты и кэш, файлы кита, проверка образа."""
        image = self.ensure_image(name)
        kit_dir = self.kit_dir(name)
        checks_script = (kit_dir / KIT_CHECKS_NAME).is_file()
        manifest = _read_manifest(kit_dir / RENDER_MANIFEST_NAME)
        if manifest is None:
            return PreflightReport(
                image=name,
                version=image.version,
                rendered=False,
                checks_script=checks_script,
                assets=[],
                download_count=0,
                download_bytes=0,
                problems=[Issue(code="render.not_rendered", params={"name": name})],
                ready=False,
            )
        assets = self._manifest_assets(name, manifest)
        uncached = [asset for asset in assets if not asset.cached]
        download_count = len(uncached)
        download_bytes: int | None
        if any(asset.size is None for asset in uncached):
            download_bytes = None
        else:
            download_bytes = sum(asset.size or 0 for asset in uncached)
        problems: list[Issue] = []
        validator = getattr(self._render, "validate_image", None)
        if callable(validator):
            problems.extend(cast(list[Issue], validator(name)))
        problems.extend(_missing_files(kit_dir, manifest, assets))
        rendered = True
        ready = rendered and checks_script and not problems
        return PreflightReport(
            image=name,
            version=image.version,
            rendered=rendered,
            checks_script=checks_script,
            assets=assets,
            download_count=download_count,
            download_bytes=download_bytes,
            problems=problems,
            ready=ready,
        )

    def _manifest_assets(self, name: str, manifest: dict[str, Any]) -> list[BuildAsset]:
        """Ассеты манифеста; `cached` — загрузка не потребуется (кит или кэш хоста)."""
        raw = manifest.get("assets")
        if not isinstance(raw, list):
            return []
        assets: list[BuildAsset] = []
        for item in raw:
            if not isinstance(item, dict):
                continue
            data = cast(dict[str, Any], item)
            target = _as_str(data.get("target"))
            digest = _as_str(data.get("digest"))
            algorithm = _as_str(data.get("algorithm"), "sha256") or "sha256"
            size = _as_int(data.get("size"))
            ready = bool(digest and target) and self._render.asset_ready(
                name, target, digest, algorithm
            )
            assets.append(
                BuildAsset(
                    target=target,
                    digest=digest,
                    algorithm=algorithm,
                    size=size,
                    cached=ready,
                )
            )
        return assets


def _sandbox_name(prefix: str, image: str, operation_id: str) -> str:
    """Имя песочницы с префиксом: `<префикс><образ>-<6 символов id>`, не длиннее 63."""
    slug = re.sub(r"[^a-z0-9]+", "-", image.lower()).strip("-")
    source = re.sub(r"[^a-z0-9]", "", operation_id.lower())
    suffix = source[-6:] if len(source) >= 6 else (source + uuid4().hex)[:6]
    limit = SANDBOX_NAME_MAX - len(prefix) - len(suffix) - 1
    slug = slug[:limit].rstrip("-") or "image"
    return f"{prefix}{slug}-{suffix}"


def _read_manifest(path: Path) -> dict[str, Any] | None:
    """`render.json` как словарь; файла нет или он не годится — None."""
    try:
        text = path.read_text(encoding="utf-8")
        data: object = json.loads(text)
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    return cast(dict[str, Any], data)


def _missing_files(
    kit_dir: Path, manifest: dict[str, Any], assets: list[BuildAsset]
) -> list[Issue]:
    """Полнота файлов кита: всё из манифеста, кроме ещё нескачанных ассетов."""
    problems: list[Issue] = []
    seen: set[str] = set()
    outputs = manifest.get("outputs")
    if isinstance(outputs, dict):
        for path in sorted(key for key in outputs if isinstance(key, str)):
            seen.add(path)
            if not (kit_dir / path).is_file():
                problems.append(_missing_file_issue(path))
    for asset in sorted(assets, key=lambda item: item.target):
        if not asset.cached or not asset.target or asset.target in seen:
            continue
        seen.add(asset.target)
        if not (kit_dir / asset.target).is_file():
            problems.append(_missing_file_issue(asset.target))
    return problems


def _missing_file_issue(path: str) -> Issue:
    return Issue(file=path, code="render.kit.missing_file", params={"path": path})


def _as_str(value: object, default: str = "") -> str:
    return value if isinstance(value, str) else default


def _as_int(value: object) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value


__all__ = [
    "CHECK_SANDBOX_PREFIX",
    "REPORT_NAME",
    "SANDBOX_NAME_MAX",
    "SANDBOX_PREFIX",
    "PipelineService",
]
