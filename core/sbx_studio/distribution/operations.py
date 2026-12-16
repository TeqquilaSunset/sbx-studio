"""Обработчики операций раздачи: `template.remove`, `image.export`, `template.load`.

Удаление шаблона проверяет его наличие и использование песочницами, затем
выполняет команду и сверяет отсутствие. Экспорт создаёт чистую песочницу из
шаблона, останавливает её, сохраняет тар, пишет сумму и паспорт; очистка
песочницы идёт в `finally`. Импорт проверяет файл и сумму (если есть рядом),
загружает тар и сверяет появление шаблона.
"""

from __future__ import annotations

import asyncio
import re
import time
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING
from uuid import uuid4

from pydantic import JsonValue

from sbx_studio.distribution.passport import (
    checksum_path_for,
    file_sha256,
    parse_tar_name,
    passport_path_for,
    read_checksum,
    read_passport,
)
from sbx_studio.ops.engine import OperationContext
from sbx_studio.ops.models import LogLevel, StepStatus
from sbx_studio.pipeline.runtime import call_cli, checkpoint
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import SandboxInfo, TemplateImage
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized

if TYPE_CHECKING:
    from sbx_studio.distribution.service import DistributionService
    from sbx_studio.pipeline.models import TarPassport

#: Префикс имени чистой песочницы экспорта и предел длины имени песочницы.
EXPORT_SANDBOX_PREFIX = "sbxstudio-export-"
SANDBOX_NAME_MAX = 63

_DIST_STEPS = {
    "create": "step.distribution.create",
    "stop": "step.distribution.stop",
    "save": "step.distribution.save",
    "passport": "step.distribution.passport",
    "check": "step.distribution.check",
    "load": "step.distribution.load",
    "verify": "step.distribution.verify",
}

_TEMPLATE_STEPS = {
    "check": "step.templates.check",
    "remove": "step.templates.remove",
    "verify": "step.templates.verify",
}


def _title(code: str) -> Localized:
    return Localized(code=code)


@dataclass(frozen=True, slots=True)
class TarInspection:
    """Итог проверки файла тара перед загрузкой шаблона."""

    path: Path
    checksum_verified: bool
    passport: TarPassport | None


# --- чистые помощники шаблонов ----------------------------------------------


def qualify_repository(repository: str) -> str:
    """Репозиторий с доменом — как есть; без домена — дополняется docker.io/library/."""
    repo = repository.strip()
    first = repo.split("/", 1)[0]
    if "." in first or ":" in first or first == "localhost":
        return repo
    return "docker.io/library/" + repo


def template_reference(repository: str, tag: str) -> str:
    """Полная ссылка шаблона `docker.io/library/<имя>:<версия>`."""
    qualified = qualify_repository(repository)
    return f"{qualified}:{tag}" if tag else qualified


def image_template_reference(name: str, version: str) -> str:
    """Ссылка шаблона, который снимает конвейер сборки для образа."""
    return f"docker.io/library/{name}:{version}"


def is_service_template(repository: str) -> bool:
    """Служебные образы сборщика, которые не показываются среди шаблонов образа."""
    return repository.endswith(("sbx-kit-src", "sandbox-kit-assembled"))


def template_uses_image(template: TemplateImage, name: str, version: str) -> bool:
    """Шаблон соответствует образу библиотеки: имя репозитория и версия совпали."""
    repository_name = template.repository.rsplit("/", 1)[-1]
    return template.tag == version and repository_name == name


def sandbox_uses_template(info: SandboxInfo, template: TemplateImage) -> bool:
    """Песочница создана из шаблона: digest совпал или образ оканчивается на :тег."""
    if template.digest and info.image_digest == template.digest:
        return True
    return bool(template.tag and info.image.endswith(":" + template.tag))


def export_sandbox_name(image: str, operation_id: str) -> str:
    """Имя чистой песочницы экспорта: `sbxstudio-export-<образ>-<6 символов id>`."""
    slug = re.sub(r"[^a-z0-9]+", "-", image.lower()).strip("-")
    source = re.sub(r"[^a-z0-9]", "", operation_id.lower())
    suffix = source[-6:] if len(source) >= 6 else (source + uuid4().hex)[:6]
    limit = SANDBOX_NAME_MAX - len(EXPORT_SANDBOX_PREFIX) - len(suffix) - 1
    slug = slug[:limit].rstrip("-") or "image"
    return f"{EXPORT_SANDBOX_PREFIX}{slug}-{suffix}"


def expected_template_from_tar_name(file_name: str) -> str | None:
    """Ссылка шаблона по имени файла `<имя>-<версия>.tar`; не разбирается — None."""
    parsed = parse_tar_name(file_name)
    if parsed is None:
        return None
    name, version = parsed
    return image_template_reference(name, version)


# --- сбор использующих песочниц ---------------------------------------------


async def _sandbox_names(
    ctx: OperationContext, service: DistributionService, template: TemplateImage
) -> list[str]:
    """Имена песочниц, созданных из шаблона (через список и inspect)."""
    client = service.require_client()
    summaries = await call_cli(ctx, client, client.list_sandboxes)
    names: list[str] = []
    for summary in summaries:
        await checkpoint(ctx)
        try:
            info = await call_cli(ctx, client, client.inspect, summary.name)
        except SbxError as error:
            await ctx.log(
                f"could not inspect sandbox {summary.name}: {error.body.code}",
                level=LogLevel.WARNING,
            )
            continue
        if sandbox_uses_template(info, template):
            names.append(info.name or summary.name)
    return names


# --- удаление шаблона --------------------------------------------------------


async def run_remove(ctx: OperationContext, service: DistributionService, reference: str) -> None:
    client = service.require_client()
    await checkpoint(ctx)
    ctx.step("check", _title(_TEMPLATE_STEPS["check"]), StepStatus.RUNNING)
    templates = await call_cli(ctx, client, client.list_all_templates)
    found = next(
        (
            template
            for template in templates
            if template_reference(template.repository, template.tag) == reference
        ),
        None,
    )
    if found is None:
        await ctx.log(f"template {reference} is not in the sbx store", level=LogLevel.ERROR)
        ctx.step("check", _title(_TEMPLATE_STEPS["check"]), StepStatus.FAILED)
        raise CodeError(
            ErrorBody(
                code="template.not_found",
                params={"reference": reference},
                technical=f"template {reference} is not in the sbx store",
            )
        )
    used = await _sandbox_names(ctx, service, found)
    if used:
        joined = ", ".join(used)
        await ctx.log(
            f"template {reference} is in use by sandboxes: {joined}", level=LogLevel.ERROR
        )
        ctx.step(
            "check",
            _title(_TEMPLATE_STEPS["check"]),
            StepStatus.FAILED,
            detail={"sandboxes": joined},
        )
        raise CodeError(
            ErrorBody(
                code="template.in_use",
                params={"reference": reference, "sandboxes": joined},
                technical=f"template {reference} is used by sandboxes: {joined}",
            )
        )
    ctx.step(
        "check",
        _title(_TEMPLATE_STEPS["check"]),
        StepStatus.SUCCEEDED,
        detail={"sandboxes": 0},
    )
    await checkpoint(ctx)
    ctx.step("remove", _title(_TEMPLATE_STEPS["remove"]), StepStatus.RUNNING)
    try:
        await call_cli(ctx, client, client.template_remove, reference)
    except SbxError:
        ctx.step("remove", _title(_TEMPLATE_STEPS["remove"]), StepStatus.FAILED)
        raise
    ctx.step("remove", _title(_TEMPLATE_STEPS["remove"]), StepStatus.SUCCEEDED)
    await checkpoint(ctx)
    ctx.step("verify", _title(_TEMPLATE_STEPS["verify"]), StepStatus.RUNNING)
    after = await call_cli(ctx, client, client.list_all_templates)
    if any(
        template_reference(template.repository, template.tag) == reference for template in after
    ):
        await ctx.log(f"template {reference} is still present after removal", level=LogLevel.ERROR)
        ctx.step("verify", _title(_TEMPLATE_STEPS["verify"]), StepStatus.FAILED)
        raise CodeError(
            ErrorBody(
                code="template.not_removed",
                params={"reference": reference},
                technical=f"template {reference} is still present after removal",
            )
        )
    ctx.step("verify", _title(_TEMPLATE_STEPS["verify"]), StepStatus.SUCCEEDED)


# --- экспорт тара ------------------------------------------------------------


async def run_export(ctx: OperationContext, service: DistributionService, name: str) -> None:
    client = service.require_client()
    await checkpoint(ctx)
    image = service.ensure_image(name)
    version = image.version
    expected_reference = image_template_reference(name, version)
    templates = await call_cli(ctx, client, client.list_all_templates)
    if not any(
        template_reference(template.repository, template.tag) == expected_reference
        for template in templates
    ):
        await ctx.log(
            f"template {expected_reference} is not in the sbx store; build image {name} first",
            level=LogLevel.ERROR,
        )
        raise CodeError(
            ErrorBody(
                code="template.not_found",
                params={"reference": expected_reference, "name": name},
                hints=["template.hint.build_first"],
                technical=f"template {expected_reference} is not in the sbx store",
            )
        )
    dist_dir = service.dist_dir()
    await asyncio.to_thread(dist_dir.mkdir, parents=True, exist_ok=True)
    tar_path = dist_dir / f"{name}-{version}.tar"
    sandbox = export_sandbox_name(name, ctx.op_id)
    cleanup_started = False
    try:
        await checkpoint(ctx)
        ctx.step("create", _title(_DIST_STEPS["create"]), StepStatus.RUNNING)
        cleanup_started = True
        await ctx.log(f"creating clean sandbox {sandbox} from {expected_reference}")
        try:
            await call_cli(ctx, client, client.create_from_template, sandbox, expected_reference)
        except SbxError:
            ctx.step("create", _title(_DIST_STEPS["create"]), StepStatus.FAILED)
            raise
        ctx.step(
            "create",
            _title(_DIST_STEPS["create"]),
            StepStatus.SUCCEEDED,
            detail={"sandbox": sandbox},
        )
        await checkpoint(ctx)
        ctx.step("stop", _title(_DIST_STEPS["stop"]), StepStatus.RUNNING)
        try:
            await call_cli(ctx, client, client.stop_sandbox, sandbox)
        except SbxError:
            ctx.step("stop", _title(_DIST_STEPS["stop"]), StepStatus.FAILED)
            raise
        ctx.step("stop", _title(_DIST_STEPS["stop"]), StepStatus.SUCCEEDED)
        await checkpoint(ctx)
        ctx.step("save", _title(_DIST_STEPS["save"]), StepStatus.RUNNING)
        try:
            saved = await call_cli(
                ctx,
                client,
                client.template_save,
                sandbox,
                f"{name}:{version}",
                output=str(tar_path),
            )
        except SbxError:
            ctx.step("save", _title(_DIST_STEPS["save"]), StepStatus.FAILED)
            raise
        reference = saved or expected_reference
        ctx.step(
            "save",
            _title(_DIST_STEPS["save"]),
            StepStatus.SUCCEEDED,
            detail={"tar": tar_path.name},
        )
        await checkpoint(ctx)
        ctx.step("passport", _title(_DIST_STEPS["passport"]), StepStatus.RUNNING)
        hashing_started = time.monotonic()
        digest = await asyncio.to_thread(file_sha256, tar_path)
        hashing_seconds = round(time.monotonic() - hashing_started, 1)
        await ctx.log(f"sha256 {digest[:12]}… in {hashing_seconds} s")
        size = await asyncio.to_thread(lambda: tar_path.stat().st_size)
        sbx_version = await _sbx_version(ctx, service)
        passport = service.build_passport(
            image=image,
            name=name,
            version=version,
            tar_path=tar_path,
            sha256=digest,
            size=size,
            template=reference,
            sbx_version=sbx_version,
        )
        await asyncio.to_thread(service.write_sidecars, tar_path, digest, passport)
        ctx.step(
            "passport",
            _title(_DIST_STEPS["passport"]),
            StepStatus.SUCCEEDED,
            detail={"sha256": digest, "size": size},
        )
    finally:
        if cleanup_started:
            try:
                await asyncio.to_thread(client.remove_sandbox, sandbox)
            except Exception as error:
                code = error.body.code if isinstance(error, SbxError) else type(error).__name__
                await ctx.log(
                    f"could not remove export sandbox {sandbox}: {code}",
                    level=LogLevel.WARNING,
                )


async def _sbx_version(ctx: OperationContext, service: DistributionService) -> str | None:
    client = service.require_client()
    try:
        version = await call_cli(ctx, client, client.version)
    except SbxError as error:
        await ctx.log(f"could not read sbx version: {error.body.code}", level=LogLevel.WARNING)
        return None
    return version.client.version or None


# --- импорт тара -------------------------------------------------------------


async def inspect_tar_for_load(ctx: OperationContext, path_text: str) -> TarInspection:
    """Проверяет тар и сумму (если рядом есть). Ошибки: tar.not_found, tar.checksum_mismatch."""
    path = Path(path_text)
    if not path.is_absolute() or not path.name.endswith(".tar") or not path.is_file():
        await ctx.log(f"tar file not found: {path_text}", level=LogLevel.ERROR)
        raise CodeError(
            ErrorBody(
                code="tar.not_found",
                params={"path": path_text},
                technical=f"tar file not found: {path_text}",
            )
        )
    checksum_path = checksum_path_for(path)
    checksum_verified = False
    if checksum_path.is_file():
        actual = await asyncio.to_thread(file_sha256, path)
        expected = await asyncio.to_thread(read_checksum, checksum_path) or ""
        if expected != actual:
            await ctx.log(
                f"checksum mismatch for {path.name}: expected {expected or 'none'}, got {actual}",
                level=LogLevel.ERROR,
            )
            raise CodeError(
                ErrorBody(
                    code="tar.checksum_mismatch",
                    params={"path": path_text, "expected": expected, "actual": actual},
                    technical=f"tar checksum mismatch for {path.name}",
                )
            )
        checksum_verified = True
        await ctx.log(f"sha256 {actual[:12]}… matches {checksum_path.name}")
    passport_path = passport_path_for(path)
    passport: TarPassport | None = None
    if passport_path.is_file():
        passport = await asyncio.to_thread(read_passport, passport_path)
        if passport is None:
            await ctx.log(
                f"passport {passport_path.name} is unreadable; ignored",
                level=LogLevel.WARNING,
            )
    return TarInspection(
        path=path,
        checksum_verified=checksum_verified,
        passport=passport,
    )


def expected_reference_for(inspection: TarInspection) -> str | None:
    """Ссылка шаблона по паспорту или имени тара; не определяется — None."""
    passport = inspection.passport
    if passport is not None and passport.template:
        return passport.template
    return expected_template_from_tar_name(inspection.path.name)


async def load_template_tar(ctx: OperationContext, client: SbxApi, path_text: str) -> None:
    """Загружает тар в хранилище шаблонов командой sbx template load."""
    await call_cli(ctx, client, client.template_load, path_text)


async def verify_template_loaded(
    ctx: OperationContext, client: SbxApi, expected_reference: str
) -> None:
    """Сверяет появление шаблона после загрузки; иначе template.not_loaded."""
    templates = await call_cli(ctx, client, client.list_all_templates)
    if not any(
        template_reference(template.repository, template.tag) == expected_reference
        for template in templates
    ):
        await ctx.log(
            f"template {expected_reference} is not in the sbx store after load",
            level=LogLevel.ERROR,
        )
        raise CodeError(
            ErrorBody(
                code="template.not_loaded",
                params={"reference": expected_reference},
                technical=f"template {expected_reference} is missing after load",
            )
        )


async def run_load(ctx: OperationContext, service: DistributionService, path_text: str) -> None:
    client = service.require_client()
    await checkpoint(ctx)
    ctx.step("check", _title(_DIST_STEPS["check"]), StepStatus.RUNNING)
    try:
        inspection = await inspect_tar_for_load(ctx, path_text)
    except CodeError as error:
        detail: dict[str, JsonValue] | None = None
        if error.body.code == "tar.checksum_mismatch":
            detail = {
                "expected": error.body.params.get("expected", ""),
                "actual": error.body.params.get("actual", ""),
            }
        ctx.step("check", _title(_DIST_STEPS["check"]), StepStatus.FAILED, detail=detail)
        raise
    ctx.step(
        "check",
        _title(_DIST_STEPS["check"]),
        StepStatus.SUCCEEDED,
        detail={
            "checksum": inspection.checksum_verified,
            "passport": inspection.passport is not None,
        },
    )
    await checkpoint(ctx)
    ctx.step("load", _title(_DIST_STEPS["load"]), StepStatus.RUNNING)
    try:
        await load_template_tar(ctx, client, path_text)
    except SbxError:
        ctx.step("load", _title(_DIST_STEPS["load"]), StepStatus.FAILED)
        raise
    ctx.step("load", _title(_DIST_STEPS["load"]), StepStatus.SUCCEEDED)
    await checkpoint(ctx)
    ctx.step("verify", _title(_DIST_STEPS["verify"]), StepStatus.RUNNING)
    expected_reference = expected_reference_for(inspection)
    if expected_reference is None:
        await ctx.log(
            f"cannot determine template reference from tar name {inspection.path.name}; "
            "verification skipped",
            level=LogLevel.WARNING,
        )
        ctx.step(
            "verify",
            _title(_DIST_STEPS["verify"]),
            StepStatus.SKIPPED,
            detail={"reason": "name"},
        )
        return
    try:
        await verify_template_loaded(ctx, client, expected_reference)
    except CodeError:
        ctx.step(
            "verify",
            _title(_DIST_STEPS["verify"]),
            StepStatus.FAILED,
            detail={"reference": expected_reference},
        )
        raise
    ctx.step(
        "verify",
        _title(_DIST_STEPS["verify"]),
        StepStatus.SUCCEEDED,
        detail={"template": expected_reference},
    )


__all__ = [
    "EXPORT_SANDBOX_PREFIX",
    "SANDBOX_NAME_MAX",
    "TarInspection",
    "expected_reference_for",
    "expected_template_from_tar_name",
    "export_sandbox_name",
    "image_template_reference",
    "inspect_tar_for_load",
    "is_service_template",
    "load_template_tar",
    "qualify_repository",
    "run_export",
    "run_load",
    "run_remove",
    "sandbox_uses_template",
    "template_reference",
    "template_uses_image",
    "verify_template_loaded",
]
