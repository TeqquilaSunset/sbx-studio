"""Сборка части «Сертификаты»: служба хранилища и операций песочницы, роутер.

Корень композиции вызывает ``build_certificates_part(engine=…, client=…,
library=…)`` и подключает роутер с префиксом версии. Хранилище ``certs/``
работает без клиента ``sbx``; маршруты песочницы без клиента отвечают 503.
"""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.certificates import build_certificates_router
from sbx_studio.certificates.service import CertificateService
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.sbx.client import SbxApi


@dataclass
class CertificatesPart:
    """Часть «Сертификаты»: служба и роутер для каркаса API."""

    service: CertificateService
    router: APIRouter


def build_certificates_part(
    *,
    engine: OperationEngine,
    client: SbxApi | None,
    library: LibraryService,
) -> CertificatesPart:
    """Собирает службу сертификатов и роутер."""
    service = CertificateService(engine=engine, library=library, client=client)
    return CertificatesPart(service=service, router=build_certificates_router(service))


__all__ = ["CertificatesPart", "build_certificates_part"]
