"""Ссылки между файлами библиотеки: прямые и обратные (FR-LIB-03, 10.7.3).

Обратные ссылки защищают от удаления и переименования сущностей, на которые
есть ссылки: группы, провайдеры, сертификаты. Ссылки собираются из уже
проверенных документов.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from sbx_studio.library.models import Image, Provider, Store


@dataclass(frozen=True)
class DocumentRef:
    """Ссылка: кто ссылается — файл, ключ в нём и тип документа."""

    file: str
    key: str
    kind: str  # "image" | "provider" | "store"


@dataclass
class ReferenceIndex:
    """Обратные ссылки: на какие сущности и кто ссылается."""

    groups: dict[str, list[DocumentRef]] = field(default_factory=dict)
    providers: dict[str, list[DocumentRef]] = field(default_factory=dict)
    certificates: dict[str, list[DocumentRef]] = field(default_factory=dict)
    tools: dict[str, list[DocumentRef]] = field(default_factory=dict)

    def add_group(self, group_id: str, ref: DocumentRef) -> None:
        self.groups.setdefault(group_id, []).append(ref)

    def add_provider(self, provider_id: str, ref: DocumentRef) -> None:
        self.providers.setdefault(provider_id, []).append(ref)

    def add_certificate(self, name: str, ref: DocumentRef) -> None:
        self.certificates.setdefault(name, []).append(ref)

    def add_tool(self, name: str, ref: DocumentRef) -> None:
        self.tools.setdefault(name, []).append(ref)

    def group_referencers(self, group_id: str) -> list[DocumentRef]:
        return list(self.groups.get(group_id, []))

    def provider_referencers(self, provider_id: str) -> list[DocumentRef]:
        return list(self.providers.get(provider_id, []))

    def certificate_referencers(self, name: str) -> list[DocumentRef]:
        return list(self.certificates.get(name, []))


def collect_references(
    images: dict[str, Image],
    providers: dict[str, Provider],
    stores: dict[str, Store],
) -> ReferenceIndex:
    """Собирает обратные ссылки из образов, провайдеров и хранилищ.

    Ключи словарей — идентификаторы (имена файлов без расширения).
    """
    index = ReferenceIndex()
    for image_id, image in images.items():
        file = f"images/{image_id}.yaml"
        for group_id in image.network.groups:
            index.add_group(group_id, DocumentRef(file, "network.groups", "image"))
        for cert in image.certificates:
            index.add_certificate(cert, DocumentRef(file, "certificates", "image"))
        if image.provider:
            index.add_provider(image.provider, DocumentRef(file, "provider", "image"))
        for name in _tool_names(image.tools):
            index.add_tool(name, DocumentRef(file, "tools", "image"))
    for provider_id, provider in providers.items():
        file = f"providers/{provider_id}.yaml"
        for group_id in provider.network.groups:
            index.add_group(group_id, DocumentRef(file, "network.groups", "provider"))
        for cert in provider.certificates:
            index.add_certificate(cert, DocumentRef(file, "certificates", "provider"))
    for store_id, store in stores.items():
        file = f"stores/{store_id}.yaml"
        if store.ca:
            index.add_certificate(store.ca, DocumentRef(file, "ca", "store"))
    return index


def _tool_names(tools: list[str | dict[str, Any]]) -> list[str]:
    """Имена инструментов из записей образа: строка или отображение с одним ключом."""
    names: list[str] = []
    for entry in tools:
        if isinstance(entry, str):
            names.append(entry)
        elif isinstance(entry, dict) and entry:
            names.append(str(next(iter(entry))))
    return names
