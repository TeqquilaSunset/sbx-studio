"""Маршруты сертификатов библиотеки и песочницы (T-2.7.14, T-2.7.15, T-2.7.17).

Хранилище ``certs/`` работает без клиента ``sbx``. Маршруты песочницы —
список сертификатов, установка и удаление операциями ``cert.install`` и
``cert.uninstall``; без клиента ``sbx`` они отвечают 503 ``system.no_sbx``.
Бизнес-логики в модуле нет: служба вызывается через ``asyncio.to_thread``,
``CodeError`` переводится в ``ApiError`` со статусом по коду.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable

from fastapi import APIRouter
from pydantic import Field

from sbx_studio.api.errors import ApiError
from sbx_studio.certificates.models import (
    CertificateDetail,
    CertificateView,
    SandboxCertificates,
)
from sbx_studio.certificates.service import CertificateService
from sbx_studio.ops.models import Operation
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, Issue

STATUS_BY_CODE: dict[str, int] = {
    "certificate.already_exists": 409,
    "certificate.id_invalid": 400,
    "certificate.in_use": 409,
    "certificate.not_found": 404,
    "certificate.private_key": 400,
    "certificate.unreadable": 400,
    "file.not_found": 404,
    "file.unreadable": 400,
    "library.no_current": 409,
    "sandbox.not_found": 404,
    "system.no_sbx": 503,
    "tls.endpoint_invalid": 400,
    "tls.provider_not_found": 404,
}


class CertificateImportRequest(CamelModel):
    """Тело POST /certificates: имя файла и содержимое (PEM, DER или base64-DER)."""

    name: str
    content: str = Field(min_length=1)


class SandboxCertificateRequest(CamelModel):
    """Тело POST /sandboxes/{name}/certificates: имя сертификата библиотеки."""

    name: str = Field(min_length=1)


class TlsCheckRequest(CamelModel):
    """Тело POST /sandboxes/{name}/tls-check: имя провайдера библиотеки."""

    provider: str = ""


def translate_error(error: CodeError) -> ApiError:
    """Кодированная ошибка службы → ошибка API со статусом по коду."""
    return ApiError(
        STATUS_BY_CODE.get(error.body.code, 409),
        error.body.code,
        params=dict(error.body.params),
        technical=error.body.technical,
        details=list(error.body.details),
        hints=list(error.body.hints),
        output=error.body.output,
    )


def _call[T](action: Callable[[], T]) -> T:
    try:
        return action()
    except CodeError as error:
        raise translate_error(error) from error


def build_certificates_router(service: CertificateService) -> APIRouter:
    """Роутер сертификатов библиотеки и песочницы; префикс версии — у композиции."""
    router = APIRouter()

    @router.get("/certificates", response_model=list[CertificateView])
    async def list_certificates() -> list[CertificateView]:
        return await asyncio.to_thread(_call, lambda: service.list_certificates())

    @router.get("/certificates/{name}", response_model=CertificateDetail)
    async def read_certificate(name: str) -> CertificateDetail:
        return await asyncio.to_thread(_call, lambda: service.read_certificate(name))

    @router.post("/certificates", status_code=201, response_model=CertificateDetail)
    async def import_certificate(request: CertificateImportRequest) -> CertificateDetail:
        return await asyncio.to_thread(
            _call, lambda: service.import_certificate(request.name, request.content)
        )

    @router.delete("/certificates/{name}", status_code=204)
    async def delete_certificate(name: str) -> None:
        await asyncio.to_thread(_call, lambda: service.delete_certificate(name))

    @router.get("/sandboxes/{name}/certificates", response_model=SandboxCertificates)
    async def sandbox_certificates(name: str) -> SandboxCertificates:
        return await asyncio.to_thread(_call, lambda: service.sandbox_certificates(name))

    @router.post(
        "/sandboxes/{name}/certificates",
        status_code=202,
        response_model=Operation,
    )
    async def install_certificate(name: str, request: SandboxCertificateRequest) -> Operation:
        return _call(lambda: service.submit_install(name, request.name))

    @router.delete(
        "/sandboxes/{name}/certificates/{cert_name}",
        status_code=202,
        response_model=Operation,
    )
    async def uninstall_certificate(name: str, cert_name: str) -> Operation:
        return _call(lambda: service.submit_uninstall(name, cert_name))

    @router.post(
        "/sandboxes/{name}/tls-check",
        status_code=202,
        response_model=Operation,
    )
    async def tls_check(name: str, request: TlsCheckRequest) -> Operation:
        if request.provider.strip() == "":
            raise ApiError(
                422,
                "request.invalid",
                technical="request validation failed",
                details=[
                    Issue(
                        key="provider",
                        code="request.invalid_field",
                        params={
                            "reason": "string_too_short",
                            "message": "provider must not be empty",
                        },
                    )
                ],
            )
        return _call(lambda: service.submit_tls_check(name, request.provider))

    return router


__all__ = [
    "STATUS_BY_CODE",
    "CertificateImportRequest",
    "SandboxCertificateRequest",
    "TlsCheckRequest",
    "build_certificates_router",
    "translate_error",
]
