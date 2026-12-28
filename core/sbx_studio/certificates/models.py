"""Модели API сертификатов (FR-CRT-01…07, 5.2.4): ключи camelCase, время UTC.

``CertInfo`` описывает один сертификат цепочки; ``CertificateView`` — файл
``certs/<имя>.pem`` в списке библиотеки; ``CertificateDetail`` добавляет PEM.
``SandboxCertificates`` — сертификаты песочницы: из образа и установленные
вручную файлы с префиксом приложения.
"""

from __future__ import annotations

from typing import Literal

from pydantic import Field

from sbx_studio.shared.models import CamelModel, UtcDateTime
from sbx_studio.shared.problems import Issue

CertificateKind = Literal["root", "intermediate", "leaf", "unknown"]


class CertInfo(CamelModel):
    """Данные одного сертификата: субъект, издатель, сроки, отпечаток, вид."""

    subject: str
    issuer: str
    not_before: UtcDateTime
    not_after: UtcDateTime
    fingerprint: str
    kind: CertificateKind
    serial: str
    days_left: int
    expires_soon: bool
    expired: bool


class CertificateUsage(CamelModel):
    """Где используется сертификат: образы и провайдеры библиотеки."""

    images: list[str] = Field(default_factory=list)
    providers: list[str] = Field(default_factory=list)


class CertificateView(CamelModel):
    """Строка списка сертификатов библиотеки."""

    name: str
    chain: list[CertInfo] = Field(default_factory=list)
    first_not_before: UtcDateTime | None = None
    last_not_after: UtcDateTime | None = None
    days_left: int | None = None
    expires_soon: bool = False
    expired: bool = False
    used_by: CertificateUsage = Field(default_factory=CertificateUsage)
    problem: Issue | None = None


class CertificateDetail(CertificateView):
    """Сертификат с содержимым в каноническом PEM; при проблеме — пустая строка."""

    pem: str = ""
    warnings: list[Issue] = Field(default_factory=list)


class SandboxCertificate(CamelModel):
    """Сертификат песочницы: из образа (inImage) или установленный вручную."""

    name: str
    temporary: bool = False
    in_image: bool = False
    certificate: CertificateView | None = None


class SandboxCertificates(CamelModel):
    """Сертификаты песочницы: добавленные образом и вручную."""

    builtin: list[SandboxCertificate] = Field(default_factory=list)
    manual: list[SandboxCertificate] = Field(default_factory=list)
    installed_count: int = 0


__all__ = [
    "CertInfo",
    "CertificateDetail",
    "CertificateKind",
    "CertificateUsage",
    "CertificateView",
    "SandboxCertificate",
    "SandboxCertificates",
]
