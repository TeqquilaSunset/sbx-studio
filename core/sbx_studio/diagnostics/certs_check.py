"""Проверка сертификатов библиотеки: ``certs/*.pem`` (таблица 6.6).

Файл разбирается как PEM: срок каждого сертификата цепочки, закрытые ключи и
посторонние форматы. Чистая функция без побочных эффектов — службу здоровья и
тесты кормят каталогом; «менее 60 дней» — предупреждение, истёкший,
закрытый ключ и DER вместо PEM — сбой.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from cryptography import x509

from sbx_studio.certificates.parse import detect_secret_material

#: Предупреждение, когда срок годности меньше этого числа дней (допущение
#: из таблицы 6.6: «годны дольше 60 дней»).
EXPIRING_SOON_DAYS = 60

# Пары «начало/конец» PEM-блока; содержимое блока не читается вне разбора.
_PEM_CERT_RE = re.compile(r"-----BEGIN CERTIFICATE-----(.*?)-----END CERTIFICATE-----", re.DOTALL)


@dataclass(frozen=True)
class CertFinding:
    """Итог разбора одного файла: статус, код сообщения и параметры к нему.

    Коды: ``cert.ok``, ``cert.expiring_soon``, ``cert.expired``,
    ``certificate.private_key``, ``cert.not_pem``, ``cert.parse_failed``,
    ``cert.unreadable`` — текст собирает интерфейс по словарю.
    """

    file: str
    status: str  # "ok" | "warn" | "fail"
    code: str
    params: dict[str, Any]
    days_left: int | None = None


def inspect_certificates(directory: Path, *, now: datetime | None = None) -> list[CertFinding]:
    """Разбирает все ``*.pem`` каталога по алфавиту; каталога нет — пустой список."""
    moment = now.astimezone(UTC) if now is not None else datetime.now(UTC)
    if not directory.is_dir():
        return []
    findings: list[CertFinding] = []
    for path in sorted(directory.glob("*.pem")):
        findings.append(_inspect_file(path, moment))
    return findings


def worst_status(findings: list[CertFinding]) -> str:
    """Сводный статус: сбой важнее предупреждения; пустой список — «ок»."""
    statuses = {finding.status for finding in findings}
    if "fail" in statuses:
        return "fail"
    if "warn" in statuses:
        return "warn"
    return "ok"


def names_by_status(findings: list[CertFinding], status: str) -> list[str]:
    """Имена файлов со статусом; для параметров сообщений о проблемах."""
    return [finding.file for finding in findings if finding.status == status]


def _inspect_file(path: Path, moment: datetime) -> CertFinding:
    name = path.name
    try:
        raw = path.read_bytes()
    except OSError as error:
        return CertFinding(name, "fail", "cert.unreadable", {"reason": type(error).__name__})
    # Закрытый ключ или PKCS#12 — сбой с кодом certificate.private_key,
    # содержимое файла не попадает ни в параметры, ни в текст находки.
    if detect_secret_material(raw) is not None:
        return CertFinding(name, "fail", "certificate.private_key", {})
    text = raw.decode("utf-8", errors="replace")
    blocks = _PEM_CERT_RE.findall(text)
    if not blocks:
        # DER или посторонний текст: PEM-блока нет — сертификат из файла не достать.
        return CertFinding(name, "fail", "cert.not_pem", {})
    worst: CertFinding | None = None
    for index, body in enumerate(blocks):
        finding = _inspect_block(name, index, body, moment)
        if worst is None or _severity(finding.status) > _severity(worst.status):
            worst = finding
    assert worst is not None  # блоки есть по условию
    return worst


def _inspect_block(name: str, index: int, body: str, moment: datetime) -> CertFinding:
    block = f"-----BEGIN CERTIFICATE-----{body}-----END CERTIFICATE-----"
    try:
        certificate = x509.load_pem_x509_certificate(block.encode("ascii"))
    except (ValueError, TypeError):
        return CertFinding(name, "fail", "cert.parse_failed", {})
    remaining = certificate.not_valid_after_utc - moment
    days_left = remaining.days
    if remaining <= timedelta(0):
        return CertFinding(name, "fail", "cert.expired", {}, days_left)
    if remaining < timedelta(days=EXPIRING_SOON_DAYS):
        return CertFinding(name, "warn", "cert.expiring_soon", {"days": days_left}, days_left)
    return CertFinding(name, "ok", "cert.ok", {"days": days_left}, days_left)


def _severity(status: str) -> int:
    return {"ok": 0, "warn": 1, "fail": 2}.get(status, 0)
