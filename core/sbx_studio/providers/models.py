"""Модели API провайдеров (FR-PRV-01/03/04): список, активный провайдер и модели."""

from __future__ import annotations

from typing import Literal

from pydantic import Field

from sbx_studio.shared.models import CamelModel


class ProviderModelView(CamelModel):
    """Модель провайдера в списке: идентификатор, название и лимиты."""

    id: str
    title: str | None = None
    context: int | None = None
    output: int | None = None


class ProviderView(CamelModel):
    """Провайдер библиотеки: описание, наличие ключа, модели и использование."""

    name: str
    title: str
    endpoint: str
    local: bool = False
    secret_env: str | None = None
    key_present: bool | None = None
    default_model: str | None = None
    models: list[ProviderModelView] = Field(default_factory=list)
    images: list[str] = Field(default_factory=list)
    certificates: list[str] = Field(default_factory=list)


class SandboxProvider(CamelModel):
    """Активный провайдер песочницы и кандидаты из библиотеки."""

    current: str | None = None
    image: str | None = None
    key_env: str | None = None
    candidates: list[str] = Field(default_factory=list)
    agent_supported: bool = False
    config_broken: bool = False


class FetchedProviderModel(CamelModel):
    """Модель из списка, прочитанного с сервера провайдера (FR-PRV-03)."""

    id: str
    owned_by: str | None = None


class ProviderModelsFetched(CamelModel):
    """Список моделей с сервера провайдера: предложенные и уже записанные у провайдера.

    Загруженный список только предлагается к выбору: существующие записи
    провайдера не затираются — ``existing`` перечисляет совпавшие идентификаторы.
    """

    models: list[FetchedProviderModel] = Field(default_factory=list)
    existing: list[str] = Field(default_factory=list)
    format: Literal["openai", "ollama", "list"]
    endpoint: str


__all__ = [
    "FetchedProviderModel",
    "ProviderModelView",
    "ProviderModelsFetched",
    "ProviderView",
    "SandboxProvider",
]
