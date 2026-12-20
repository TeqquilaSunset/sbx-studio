"""Чтение списка моделей с сервера провайдера запросом из песочницы (FR-PRV-03, T-3.8.6).

Запрос — тот же ``curl`` из работающей песочницы, что и проверка ключа, только
с телом (``with_body=True``): ответ провайдера идёт на стандартный вывод,
последняя строка — HTTP-статус. Разбор — три формата: OpenAI (``data[].id``),
Ollama (``models[].name``) и простой список имён; непонятный ответ —
``models.unparsable``. Загруженный список только предлагается к выбору:
``existing`` перечисляет уже записанные идентификаторы провайдера, ничего
не затирается.

В демо-режиме настоящего запроса нет: служба собирает ответ из документа
провайдера плюс две демо-модели, ``format`` — ``openai``.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import TYPE_CHECKING, Literal

from sbx_studio.environment.key_check import (
    MODELS_NO_CURL_CODE,
    MODELS_REQUEST_FAILED_CODE,
    MODELS_SANDBOX_NOT_RUNNING_CODE,
    MODELS_UNPARSABLE_CODE,
    models_endpoint,
    provider_key_auth,
)
from sbx_studio.providers.models import FetchedProviderModel, ProviderModelsFetched
from sbx_studio.sbx.commands.sandboxes import PROBE_EXIT_NO_CURL, PROBE_EXIT_NO_ENV
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody

if TYPE_CHECKING:
    from sbx_studio.library.models import Provider
    from sbx_studio.sbx.client import SbxApi

#: Форматы ответа, которые умеет разбирать приложение.
FetchedFormat = Literal["openai", "ollama", "list"]

#: Демо-модели, которых нет в документе провайдера (контракт пакета 3.8).
_DEMO_MODEL_IDS = ("demo-model-a", "demo-model-b")

_NOT_FOUND_DETAIL = "cli.sandbox_not_found.cause"


def parse_models_payload(text: str) -> tuple[list[FetchedProviderModel], FetchedFormat] | None:
    """Тело ответа провайдера — модели и формат; не разобралось — ``None``.

    Отображение с ``data[]`` — OpenAI (``id``, необязательный ``owned_by``);
    с ``models[]`` — Ollama (``name``, годится и просто строка); список строк —
    простой перечень. Пустые списки допустимы, записи без идентификатора
    пропускаются.
    """
    try:
        data: object = json.loads(text)
    except ValueError:
        return None
    if isinstance(data, dict):
        entries = data.get("data")
        if isinstance(entries, list):
            models: list[FetchedProviderModel] = []
            for item in entries:
                if isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"]:
                    owned = item.get("owned_by")
                    models.append(
                        FetchedProviderModel(
                            id=item["id"],
                            owned_by=owned if isinstance(owned, str) and owned else None,
                        )
                    )
            return models, "openai"
        entries = data.get("models")
        if isinstance(entries, list):
            names = [item["name"] for item in entries if _is_name_entry(item)]
            return [FetchedProviderModel(id=value) for value in names], "ollama"
        return None
    if isinstance(data, list):
        names = [item for item in data if isinstance(item, str) and item]
        return [FetchedProviderModel(id=value) for value in names], "list"
    return None


def _is_name_entry(item: object) -> bool:
    """Запись списка Ollama: имя строкой или отображение с полем ``name``."""
    if isinstance(item, str) and item:
        return True
    return isinstance(item, dict) and isinstance(item.get("name"), str) and bool(item["name"])


def _is_sandbox_not_found(error: SbxError) -> bool:
    if error.body.code == "sandbox.not_found":
        return True
    if any(detail.code == _NOT_FOUND_DETAIL for detail in error.body.details):
        return True
    lowered = error.raw.lower()
    return "sandbox" in lowered and "not found" in lowered


def _ensure_sandbox_running(client: SbxApi, sandbox: str) -> None:
    """``sbx exec`` сам поднимает остановленную песочницу — состояние проверяется до вызова."""
    try:
        info = client.inspect(sandbox)
    except SbxError as error:
        if _is_sandbox_not_found(error):
            raise CodeError(
                ErrorBody(
                    code="sandbox.not_found",
                    params={"name": sandbox},
                    technical=error.body.technical or f"sandbox {sandbox} not found",
                )
            ) from error
        raise
    if info.state != "running":
        raise CodeError(
            ErrorBody(
                code=MODELS_SANDBOX_NOT_RUNNING_CODE,
                params={"name": sandbox, "state": info.state},
                technical=f"sandbox {sandbox} is not running: {info.state}",
            )
        )


def _demo_models(provider: Provider, url: str) -> ProviderModelsFetched:
    """Демо-ответ: модели документа провайдера и две демо-модели, без запроса."""
    doc_ids = [item.id for item in provider.models]
    models = [FetchedProviderModel(id=model_id) for model_id in doc_ids]
    for demo_id in _DEMO_MODEL_IDS:
        if demo_id not in doc_ids:
            models.append(FetchedProviderModel(id=demo_id))
    return ProviderModelsFetched(models=models, existing=doc_ids, format="openai", endpoint=url)


def fetch_provider_models(
    *,
    client: SbxApi,
    find_provider: Callable[[str], tuple[object, Provider]],
    name: str,
    sandbox: str,
    demo: bool = False,
) -> ProviderModelsFetched:
    """Список моделей провайдера: запрос ``curl`` из работающей песочницы.

    Блокирующая функция: маршрут вызывает её через ``asyncio.to_thread``.
    Ошибки — коды ``models.*`` (409), ``sandbox.not_found``/`provider.not_found`
    (404) и ``system.no_sbx`` (503); переменной ключа в песочнице нет (выход 3) —
    ``models.request_failed`` с ``httpCode: 0`` (запрос не выполнялся).
    ``demo`` — демо-режим ядра (флаг из композиции, 10.12): без CLI, модели
    документа провайдера плюс демо-модели.
    """
    _bound, provider = find_provider(name)
    _ensure_sandbox_running(client, sandbox)
    url = models_endpoint(provider.endpoint)
    env, header = provider_key_auth(provider)
    if demo:
        return _demo_models(provider, url)
    probe = client.sandbox_key_probe(sandbox, url=url, header=header, env=env, with_body=True)
    if probe.exit_code == PROBE_EXIT_NO_CURL:
        raise CodeError(
            ErrorBody(
                code=MODELS_NO_CURL_CODE,
                params={"sandbox": sandbox},
                technical=f"sandbox {sandbox} has no curl",
            )
        )
    if probe.exit_code == PROBE_EXIT_NO_ENV:
        raise CodeError(
            ErrorBody(
                code=MODELS_REQUEST_FAILED_CODE,
                params={"httpCode": 0},
                technical=f"key variable {env!r} is missing in sandbox {sandbox}",
            )
        )
    http_code = probe.http_code
    if http_code is None or not 200 <= http_code < 300:
        raise CodeError(
            ErrorBody(
                code=MODELS_REQUEST_FAILED_CODE,
                params={"httpCode": http_code if http_code is not None else 0},
                technical=f"provider {name} did not return the model list (http {http_code})",
            )
        )
    parsed = parse_models_payload(probe.body or "")
    if parsed is None:
        raise CodeError(
            ErrorBody(
                code=MODELS_UNPARSABLE_CODE,
                technical=f"cannot parse the models response of provider {name}",
            )
        )
    models, fmt = parsed
    return ProviderModelsFetched(
        models=models,
        existing=[item.id for item in provider.models],
        format=fmt,
        endpoint=url,
    )


__all__ = [
    "FetchedFormat",
    "fetch_provider_models",
    "parse_models_payload",
]
