"""Клиенты хранилищ для операций и каталога: фабрика, CA из `certs/`, ссылки.

`build_store_client` — единая точка создания клиента OCI-реестра или файлового
хранилища по документу `Store` (T-3.1.7, FR-REG-02…07). Пароль приходит только
аргументом (значение не хранится в документе), сертификат удостоверяющего
центра `Store.ca` ищется в `certs/` текущей библиотеки и передаётся
собственному HTTP-клиенту ядра (`platform.http.create_client(..., ca_file=…)`):
системное доверие сохраняется, в хранилище сертификатов ОС приложение ничего
не меняет (FR-REG-10).

Ссылка выпуска для каталога (`oci_reference_url`, `file_release_reference`)
строится по тем же правилам, что `PublishResult.url`/`FileStorePublishResult.url`:
`<endpoint>/<pathPrefix?>/<namespace>/<образ>:<версия>` для реестра и
`<endpoint>/<repository?>/<namespace>/<образ>/<версия>/<образ>-<версия>.tar`
для файлового хранилища.
"""

from __future__ import annotations

from pathlib import Path
from urllib.parse import urlsplit

import httpx
from pydantic import JsonValue

from sbx_studio.library.models import Store
from sbx_studio.library.service import Library
from sbx_studio.registry.files import FileStoreClient, release_reference
from sbx_studio.registry.oci import OciRegistryClient
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Params

StoreClient = OciRegistryClient | FileStoreClient


def build_store_client(
    store: Store,
    *,
    password: str | None = None,
    ca_file: Path | None = None,
    client: httpx.AsyncClient | None = None,
    scrubber: SecretScrubber | None = None,
) -> StoreClient:
    """Клиент хранилища по документу `Store`: OCI-реестр или файловое хранилище.

    `password` — ключ реестра/файлового хранилища из хранилища ОС; для
    анонимного входа игнорируется. Без готового `client` HTTP-клиент создаётся
    через `platform.http.create_client` с системным доверием и, если задан,
    дополнительным CA `ca_file` (FR-REG-10). Ошибка чтения CA — кодированная
    `store.ca_invalid`.
    """
    effective_password = password if store.auth.method == "credentials" else None
    try:
        if store.kind == "oci":
            return OciRegistryClient(
                endpoint=store.endpoint,
                namespace=store.namespace,
                path_prefix=store.path_prefix,
                username=store.auth.username,
                password=effective_password,
                client=client,
                scrubber=scrubber,
                ca_file=ca_file,
            )
        if store.kind == "file":
            return FileStoreClient(
                store,
                password=effective_password,
                client=client,
                scrubber=scrubber,
                ca_file=ca_file,
            )
    except (OSError, ValueError) as error:
        if ca_file is not None and not isinstance(error, ValueError):
            raise _ca_invalid(error) from error
        raise
    raise ValueError(f"unsupported store kind: {store.kind!r}")


def store_ca_file(bound: Library, store: Store) -> Path | None:
    """Путь сертификата `Store.ca` в `certs/` библиотеки; нет файла — `store.ca_missing`."""
    if not store.ca:
        return None
    name = store.ca
    try:
        path = bound.certificate_path(name)
    except CodeError as error:
        raise _ca_missing(name, error) from error
    try:
        present = path.is_file()
    except OSError as error:
        raise _ca_missing(name, error) from error
    if not present:
        raise _ca_missing(name, None)
    return path


def oci_reference_url(store: Store, repository: str, tag: str) -> str:
    """Ссылка выпуска OCI-реестра: `<endpoint>/<pathPrefix?>/<repo>:<tag>`.

    Повторяет `OciRegistryClient._reference_url`: схема в ссылку не входит,
    пустой `pathPrefix` не добавляет сегмент.
    """
    raw = store.endpoint.strip()
    endpoint_url = raw if raw.startswith(("http://", "https://")) else f"https://{raw}"
    parts = urlsplit(endpoint_url)
    path = parts.path.rstrip("/")
    prefix = (store.path_prefix or "").strip()
    if prefix and prefix != "/":
        if not prefix.startswith("/"):
            prefix = "/" + prefix
        prefix = prefix.rstrip("/")
    else:
        prefix = ""
    return f"{parts.netloc}{path}{prefix}/{repository}:{tag}"


def file_release_reference(store: Store, image: str, version: str) -> str:
    """Ссылка выпуска файлового хранилища — тар по раскладке `FileStoreClient`."""
    return release_reference(store, image, version)


def scrub_error(error: CodeError, scrubber: SecretScrubber) -> CodeError:
    """Пропускает тело ошибки через фильтр сокрытия (как двигатель операций)."""
    body = error.body
    details = [
        issue.model_copy(
            update={
                "hint": scrubber.hide(issue.hint) if issue.hint else issue.hint,
                "params": scrub_params(issue.params, scrubber),
            }
        )
        for issue in body.details
    ]
    return CodeError(
        ErrorBody(
            code=body.code,
            params=scrub_params(body.params, scrubber),
            technical=scrubber.hide(body.technical),
            details=details,
            hints=[scrubber.hide(hint) for hint in body.hints],
            output=scrubber.hide(body.output),
        )
    )


def scrub_params(params: Params, scrubber: SecretScrubber) -> Params:
    """Рекурсивно скрывает зарегистрированные значения в параметрах."""
    return {key: _scrub_value(value, scrubber) for key, value in params.items()}


def _scrub_value(value: JsonValue, scrubber: SecretScrubber) -> JsonValue:
    if isinstance(value, str):
        return scrubber.hide(value)
    if isinstance(value, list):
        return [_scrub_value(item, scrubber) for item in value]
    if isinstance(value, dict):
        return {key: _scrub_value(item, scrubber) for key, item in value.items()}
    return value


def _ca_missing(name: str, error: BaseException | None) -> CodeError:
    reason = type(error).__name__ if error is not None else "not_found"
    return CodeError(
        ErrorBody(
            code="store.ca_missing",
            params={"name": name},
            technical=f"store CA certificate {name} is not found in certs/: {reason}",
            hints=["store.hint.check_ca"],
        )
    )


def _ca_invalid(error: BaseException) -> CodeError:
    return CodeError(
        ErrorBody(
            code="store.ca_invalid",
            params={},
            technical=f"store CA certificate cannot be loaded: {type(error).__name__}",
            hints=["store.hint.check_ca"],
        )
    )


__all__ = [
    "StoreClient",
    "build_store_client",
    "file_release_reference",
    "oci_reference_url",
    "scrub_error",
    "scrub_params",
    "store_ca_file",
]
