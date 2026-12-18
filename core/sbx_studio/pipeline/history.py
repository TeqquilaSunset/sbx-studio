"""История сборок на собственном сборщике приложения (T-3.5.4, FR-IMG-18).

Источник записей — `docker buildx history` сборщика `sbx-studio` (CH-28):
команды `history ls/inspect/logs/trace/export/rm` выполняет `BuilderManager`.
Служба разбирает ответы, определяет образ по каталогу сборки в `Context`
(`…/images/<образ>/kit`), скрывает домашний каталог пользователя и секреты
в журнале, трассировке и `Context`. В демо-режиме отдаются три записи-заглушки.

Ссылка записи `ref` из списка (`sbx-studio/sbx-studio0/<id>`) нормализуется до
последнего сегмента: команды сборщика принимают только голый `<id>`.

Коды ошибок: `build.not_found` (неверная или не найденная ссылка),
`build.history_failed` (прочий сбой разбора), `build.destination_invalid`
(папка экспорта не абсолютна или её нет), ошибки сборщика `builder.*` — как есть.
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Literal, cast

from sbx_studio.platform.builder import BuilderManager
from sbx_studio.platform.paths import mask_home
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Params

#: Ссылка записи сборщика: голый идентификатор без префикса `sbx-studio/…/`.
BUILD_REF_PATTERN = r"^[a-z0-9]{20,32}$"
_REF_RE = re.compile(BUILD_REF_PATTERN)
_CONTEXT_IMAGE_RE = re.compile(r"(?:^|[\\/])images[\\/]([^\\/]+)[\\/]kit(?:[\\/]|$)")

#: Сколько записей списка разбирается параллельно (inspect каждой).
LIST_WORKERS = 4

_logger = logging.getLogger(__name__)

type BuildStatus = Literal["completed", "error", "canceled"]


class BuildRecord(CamelModel):
    """Запись сборки в списке истории."""

    ref: str
    image: str | None
    name: str
    status: BuildStatus
    started_at: str | None
    completed_at: str | None
    duration_sec: float
    steps_completed: int
    steps_total: int
    steps_cached: int


class BuildMaterial(CamelModel):
    """Материал сборки: адрес источника и его digest."""

    uri: str
    digests: list[str]


class BuildAttachment(CamelModel):
    """Вложение записи сборки: digest и тип."""

    digest: str
    type: str


class BuildRecordDetail(BuildRecord):
    """Подробная запись сборки: платформа, материалы, вложения и каталог."""

    platform: list[str]
    materials: list[BuildMaterial]
    attachments: list[BuildAttachment]
    context: str | None


#: Ссылки трёх демо-записей (24 символа, `^[a-z0-9]{20,32}$`).
DEMO_BUILD_REFS: tuple[str, ...] = tuple(f"d3m0{index:020x}" for index in range(1, 4))


def _demo_details() -> tuple[BuildRecordDetail, ...]:
    started = "2026-12-16T09:00:00Z"
    completed = "2026-12-16T09:00:15Z"
    return (
        BuildRecordDetail(
            ref=DEMO_BUILD_REFS[0],
            image="opencode",
            name="kit/kit.yaml",
            status="completed",
            started_at=started,
            completed_at=completed,
            duration_sec=15.0,
            steps_completed=17,
            steps_total=17,
            steps_cached=5,
            platform=["linux/amd64"],
            materials=[
                BuildMaterial(
                    uri="docker/sandbox-kit:3",
                    digests=["sha256:" + "1" * 64],
                )
            ],
            attachments=[BuildAttachment(digest="sha256:" + "2" * 64, type="image-manifest")],
            context="%USERPROFILE%/demo-library/.studio/images/opencode/kit",
        ),
        BuildRecordDetail(
            ref=DEMO_BUILD_REFS[1],
            image="demo-agent-tools",
            name="kit/kit.yaml",
            status="error",
            started_at="2026-12-16T08:10:00Z",
            completed_at="2026-12-16T08:10:22Z",
            duration_sec=22.0,
            steps_completed=9,
            steps_total=17,
            steps_cached=3,
            platform=["linux/amd64"],
            materials=[],
            attachments=[],
            context="%USERPROFILE%/demo-library/.studio/images/demo-agent-tools/kit",
        ),
        BuildRecordDetail(
            ref=DEMO_BUILD_REFS[2],
            image=None,
            name="kit/kit.yaml",
            status="canceled",
            started_at="2026-12-15T18:30:00Z",
            completed_at=None,
            duration_sec=4.5,
            steps_completed=2,
            steps_total=17,
            steps_cached=0,
            platform=[],
            materials=[],
            attachments=[],
            context=None,
        ),
    )


_DEMO_LOGS: dict[str, str] = {
    DEMO_BUILD_REFS[
        0
    ]: "#1 [internal] load build definition\n#1 DONE 0.1s\n#17 exporting to image\n#17 DONE 1.2s\n",
    DEMO_BUILD_REFS[1]: "#1 [internal] load build definition\n#9 ERROR: recipe failed\n",
    DEMO_BUILD_REFS[2]: "#1 [internal] load build definition\n#2 CANCELLED\n",
}


class BuildHistoryService:
    """История сборок: список, запись, журнал, трассировка, экспорт, удаление."""

    def __init__(
        self, builder: BuilderManager | None, scrubber: SecretScrubber, demo: bool = False
    ) -> None:
        self._builder = builder
        self._scrubber = scrubber
        self._demo = demo

    # --- чтение --------------------------------------------------------------

    def list_records(self, limit: int = 20) -> list[BuildRecord]:
        """Записи сборщика, новые сверху; не больше `limit`, inspect в 4 потока."""
        if limit <= 0:
            return []
        if self._demo:
            return [
                BuildRecord.model_validate(_base_fields(detail))
                for detail in _demo_details()[:limit]
            ]
        builder = self._require_builder()
        entries = self._builder_call(None, builder.history_ls)
        selected = [
            (ref, entry) for entry in entries[:limit] if (ref := _entry_ref(entry)) is not None
        ]
        if not selected:
            return []
        workers = min(LIST_WORKERS, len(selected))
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futures = [
                pool.submit(self._inspect_record, builder, ref, entry) for ref, entry in selected
            ]
            return [future.result() for future in futures]

    def record(self, ref: str) -> BuildRecordDetail:
        """Подробная запись по ссылке; неверная или не найденная — `build.not_found`."""
        self._validate_ref(ref)
        if self._demo:
            return _demo_detail(ref)
        builder = self._require_builder()
        data = self._builder_call(ref, lambda: builder.history_inspect(ref))
        return self._parse_detail(ref, data, None)

    def log(self, ref: str) -> str:
        """Журнал записи; домашний каталог и секреты скрыты."""
        self._validate_ref(ref)
        if self._demo:
            if ref not in _DEMO_LOGS or ref not in DEMO_BUILD_REFS:
                raise _not_found(ref)
            return _DEMO_LOGS[ref]
        builder = self._require_builder()
        text = self._builder_call(ref, lambda: builder.history_logs(ref))
        return self._clean(text)

    def trace(self, ref: str) -> str:
        """Трассировка OpenTelemetry в JSON; домашний каталог и секреты скрыты."""
        self._validate_ref(ref)
        if self._demo:
            _demo_detail(ref)
            return json.dumps({"resourceSpans": [], "record": ref}, ensure_ascii=False)
        builder = self._require_builder()
        text = self._builder_call(ref, lambda: builder.history_trace(ref))
        return self._clean(text)

    def export(self, ref: str, destination: str) -> str:
        """Экспорт записи в `<папка>/<ref>.ddbuild`; папка должна существовать."""
        self._validate_ref(ref)
        folder = Path(destination)
        if not folder.is_absolute():
            raise CodeError(
                ErrorBody(
                    code="build.destination_invalid",
                    params={"path": destination},
                    technical=f"export destination folder is not absolute: {destination}",
                )
            )
        if not folder.is_dir():
            raise CodeError(
                ErrorBody(
                    code="build.destination_invalid",
                    params={"path": destination},
                    technical=f"export destination folder does not exist: {destination}",
                )
            )
        output = folder / f"{ref}.ddbuild"
        if self._demo:
            detail = _demo_detail(ref)
            output.write_bytes(detail.model_dump_json(indent=2).encode("utf-8"))
            return str(output)
        builder = self._require_builder()
        try:
            self._builder_call(ref, lambda: builder.history_export(ref, output))
        except Exception:
            output.unlink(missing_ok=True)
            raise
        return str(output)

    def remove(self, ref: str) -> None:
        """Удаление записи сборщика по ссылке."""
        self._validate_ref(ref)
        if self._demo:
            _demo_detail(ref)
            return
        builder = self._require_builder()
        self._builder_call(ref, lambda: builder.history_rm(ref))

    # --- внутреннее ----------------------------------------------------------

    def _require_builder(self) -> BuilderManager:
        builder = self._builder
        if builder is None:
            raise CodeError(
                ErrorBody(
                    code="builder.docker_missing",
                    technical="builder is not configured",
                )
            )
        return builder

    def _validate_ref(self, ref: str) -> None:
        if _REF_RE.fullmatch(ref) is None:
            raise _not_found(ref)

    def _builder_call[T](self, ref: str | None, action: Callable[[], T]) -> T:
        try:
            return action()
        except CodeError as error:
            code = error.body.code
            if code.startswith("builder."):
                if ref is not None and _is_not_found(error):
                    raise _not_found(ref) from error
                raise
            raise _history_failed(ref, error) from error
        except Exception as error:
            raise _history_failed(ref, error) from error

    def _inspect_record(
        self, builder: BuilderManager, ref: str, entry: dict[str, Any]
    ) -> BuildRecord:
        try:
            data = self._builder_call(ref, lambda: builder.history_inspect(ref))
        except CodeError as error:
            # Инфраструктурный сбой сборщика не маскируем частичными данными списка.
            if error.body.code.startswith("builder."):
                raise
            _logger.warning(
                "build history: inspect failed for %s (%s); using list entry",
                ref,
                error.body.code,
            )
            try:
                detail = self._parse_detail(ref, {}, entry)
            except Exception:
                raise error from None
            return BuildRecord.model_validate(_base_fields(detail))
        except Exception as error:
            _logger.warning(
                "build history: inspect failed for %s (%s); using list entry",
                ref,
                type(error).__name__,
            )
            try:
                detail = self._parse_detail(ref, {}, entry)
            except Exception:
                raise error from None
            return BuildRecord.model_validate(_base_fields(detail))
        detail = self._parse_detail(ref, data, entry)
        return BuildRecord.model_validate(_base_fields(detail))

    def _parse_detail(
        self,
        ref: str,
        data: dict[str, Any],
        fallback: dict[str, Any] | None,
    ) -> BuildRecordDetail:
        source = fallback or {}
        raw_context = _text_or_none(_get(data, "Context")) or _text_or_none(
            _get(source, "Context", "context")
        )
        context = self._clean_or_none(raw_context)
        image = _image_from_context(raw_context)
        status = _normalize_status(
            _get(data, "Status") if _get(data, "Status") is not None else _get(source, "status")
        )
        started = _text_or_none(_get(data, "StartedAt")) or _text_or_none(
            _get(source, "started_at", "created_at")
        )
        completed = _text_or_none(_get(data, "CompletedAt")) or _text_or_none(
            _get(source, "completed_at")
        )
        duration = _duration_seconds(
            _get(data, "Duration")
            if _get(data, "Duration") is not None
            else _get(source, "duration")
        )
        record_ref = (
            _normalize_ref(_get(data, "Ref", "ref"))
            or _normalize_ref(_get(source, "ref", "Ref"))
            or ref
        )
        name = _text_or_none(_get(data, "Name")) or _text_or_none(_get(source, "name")) or ""
        platform = _platform_list(_get(data, "Platform"))
        materials = _materials(_get(data, "Materials"), self._clean)
        attachments = _attachments(_get(data, "Attachments"))
        return BuildRecordDetail(
            ref=record_ref,
            image=image,
            name=name,
            status=status,
            started_at=started,
            completed_at=completed,
            duration_sec=duration,
            steps_completed=_int_value(
                _get(data, "NumCompletedSteps"),
                _get(source, "completed_steps"),
            ),
            steps_total=_int_value(
                _get(data, "NumTotalSteps"),
                _get(source, "total_steps"),
            ),
            steps_cached=_int_value(
                _get(data, "NumCachedSteps"),
                _get(source, "cached_steps"),
            ),
            platform=platform,
            materials=materials,
            attachments=attachments,
            context=context,
        )

    def _clean(self, text: str) -> str:
        return self._scrubber.hide(mask_home(text))

    def _clean_or_none(self, text: str | None) -> str | None:
        return None if text is None else self._clean(text)


def _base_fields(detail: BuildRecordDetail) -> dict[str, Any]:
    return {name: getattr(detail, name) for name in BuildRecord.model_fields}


def _not_found(ref: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="build.not_found",
            params={"ref": ref},
            technical=f"build record {ref!r} is not valid or not found",
        )
    )


def _history_failed(ref: str | None, error: Exception) -> CodeError:
    params: Params = {"ref": ref} if ref is not None else {}
    return CodeError(
        ErrorBody(
            code="build.history_failed",
            params=params,
            technical=f"{type(error).__name__}: {error}",
        )
    )


def _is_not_found(error: CodeError) -> bool:
    if error.body.code == "build.not_found":
        return True
    if error.body.params.get("reason") == "not_found":
        return True
    public = error.body.technical.lower()
    return "not found" in public or "no such" in public


def _demo_detail(ref: str) -> BuildRecordDetail:
    for detail in _demo_details():
        if detail.ref == ref:
            return detail.model_copy(deep=True)
    raise _not_found(ref)


def _normalize_ref(value: object) -> str | None:
    """Голый идентификатор записи: последний сегмент `ref` после `/`.

    `docker buildx history ls` отдаёт `ref` вида `sbx-studio/sbx-studio0/<id>`
    (пример живой строки: ``{"ref": "sbx-studio/sbx-studio0/abc…", "status": "Completed"}``),
    а `inspect`, `logs`, `trace`, `export` и `rm` принимают только `<id>` — с префиксом
    сборщик отвечает `ERROR: no record found for ref ...`.
    """
    if not isinstance(value, str):
        return None
    segment = value.strip().rsplit("/", 1)[-1].strip()
    return segment if _REF_RE.fullmatch(segment) is not None else None


def _entry_ref(entry: dict[str, Any]) -> str | None:
    return _normalize_ref(_get(entry, "ref", "Ref"))


def _get(data: dict[str, Any], *keys: str) -> object:
    for key in keys:
        if key in data and data[key] is not None:
            return data[key]
    return None


def _text_or_none(value: object) -> str | None:
    if isinstance(value, str):
        return value if value != "" else None
    return None


def _int_value(primary: object, secondary: object, default: int = 0) -> int:
    for value in (primary, secondary):
        if isinstance(value, bool) or value is None:
            continue
        if isinstance(value, int):
            return value
        if isinstance(value, float):
            return int(value)
        if isinstance(value, str):
            try:
                return int(value)
            except ValueError:
                continue
    return default


def _duration_seconds(value: object) -> float:
    """Длительность в секундах из наносекунд `Duration`."""
    if isinstance(value, bool) or value is None:
        return 0.0
    if isinstance(value, (int, float)):
        return round(float(value) / 1_000_000_000, 3)
    if isinstance(value, str):
        try:
            return round(float(value) / 1_000_000_000, 3)
        except ValueError:
            return 0.0
    return 0.0


def _normalize_status(value: object) -> BuildStatus:
    text = str(value).strip().lower() if value is not None else ""
    if "cancel" in text:
        return "canceled"
    if text in ("completed", "complete", "succeeded", "success"):
        return "completed"
    if "completed" in text or "success" in text:
        return "completed"
    return "error"


def _image_from_context(context: str | None) -> str | None:
    if not context:
        return None
    match = _CONTEXT_IMAGE_RE.search(context)
    return match.group(1) if match is not None else None


def _platform_list(value: object) -> list[str]:
    if value is None:
        return []
    if isinstance(value, list):
        return [str(item) for item in value if item is not None]
    if isinstance(value, str):
        return [part.strip() for part in value.split(",") if part.strip()]
    return []


def _materials(value: object, clean: Callable[[str], str]) -> list[BuildMaterial]:
    if not isinstance(value, list):
        return []
    result: list[BuildMaterial] = []
    for item in value:
        if not isinstance(item, dict):
            continue
        entry = cast(dict[str, Any], item)
        uri = _text_or_none(_get(entry, "URI", "uri")) or ""
        digests_raw = _get(entry, "Digests", "digests")
        digests = (
            [str(digest) for digest in digests_raw if digest is not None]
            if isinstance(digests_raw, list)
            else []
        )
        result.append(BuildMaterial(uri=clean(uri) if uri else "", digests=digests))
    return result


def _attachments(value: object) -> list[BuildAttachment]:
    if not isinstance(value, list):
        return []
    result: list[BuildAttachment] = []
    for item in value:
        if not isinstance(item, dict):
            continue
        entry = cast(dict[str, Any], item)
        result.append(
            BuildAttachment(
                digest=_text_or_none(_get(entry, "Digest", "digest")) or "",
                type=_text_or_none(_get(entry, "Type", "type")) or "",
            )
        )
    return result


__all__ = [
    "BUILD_REF_PATTERN",
    "DEMO_BUILD_REFS",
    "LIST_WORKERS",
    "BuildAttachment",
    "BuildHistoryService",
    "BuildMaterial",
    "BuildRecord",
    "BuildRecordDetail",
    "BuildStatus",
]
