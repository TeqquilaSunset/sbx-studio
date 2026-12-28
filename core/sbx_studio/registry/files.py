"""Клиент файловых хранилищ: Nexus raw, S3, WebDAV, HTTP, GitHub Release (T-3.1.5).

Единая модель путей строится из `endpoint`, `repository` и `namespace` (5.9,
11.5.1). `endpoint` — абсолютный `http`/`https`-адрес; `repository` для
`nexus-raw` — имя raw-репозитория (`/repository/<repository>/…`), для `s3` —
бакет в path-style (`<endpoint>/<repository>/…`), для `webdav` и `http` —
префикс пути (`<endpoint>/<repository>/…`, пусто — без префикса), для
`github-release` — `владелец/репозиторий` API GitHub. Раскладка каталога
внутри базы:

- `<base>/<namespace>/<image>/<version>/<image>-<version>.tar` — тар шаблона;
- `<base>/<namespace>/<image>/<version>/manifest.json` — паспорт выпуска (5.9.1);
- `<base>/<namespace>/<image>/<version>/<image>-<version>.tar.sha256` — файл
  суммы в формате `sha256sum`: одна строка `<hex>  <имя-файла>`;
- `<base>/<namespace>/index.json` — каталог выпусков:
  `{"schema": 1, "releases": [{"image", "version", "size", "sha256", "createdAt",
  "title?", "digest?"}]}`. Отсутствующий индекс — пустой каталог; публикация
  обновляет запись по `image+version` чтением→изменением→записью (`PUT`), при
  наличии `ETag` у индекса — с `If-Match`, повтор чтения и записи до трёх раз
  при `412`, затем `store.index_conflict`. Запись каталога при публикации идёт
  после тара, паспорта и суммы;
  перезапись существующего выпуска в `nexus-raw`/`s3`/`webdav`/`http` —
  естественная перезапись `PUT` (проверка наличия и подтверждение — у
  вызывающего).

Для `github-release` пути другие: релиз получает тег
`<namespace>/<image>-<version>`, а его ресурсы — `manifest.json`,
`<image>-<version>.tar` и `<image>-<version>.tar.sha256`; каталог строится по
списку релизов с этим префиксом тега (`index.json` не используется). Публикация
сначала создаёт черновик, загружает ресурсы и только затем публикует его; если
релиз с тегом уже есть, без `overwrite=True` возвращается `store.tag_exists`,
с `overwrite=True` старый релиз удаляется после загрузки нового черновика.

Сетевые запросы идут через `httpx.AsyncClient` (в тестах — с `MockTransport`);
без переданного клиента используется `platform.http.create_client` (системный
прокси и доверие). Учётные данные: `nexus-raw`/`webdav`/`http` — Basic из
`store.auth.username` и `password`; `s3` — `username` = access key,
`password` = secret key, подпись AWS SigV4 (`files_s3.py`, path-style, регион
`us-east-1`); `github-release` — Bearer-токен (`password`). При
`auth.method=anonymous` заголовок авторизации не отправляется; признак доступен
свойством `anonymous`. Значения пароля и токена не журналируются и не попадают
в `technical` ошибок.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import hashlib
import json
import logging
import os
import re
import ssl
import time
from collections.abc import AsyncIterator, Callable, Mapping
from datetime import UTC, datetime
from pathlib import Path
from types import TracebackType
from typing import Annotated, Any, Literal, NoReturn, cast
from urllib.parse import quote, urlsplit

import httpx
from pydantic import Field, ValidationError

from sbx_studio.library.models import IMAGE_VERSION_PATTERN, Store
from sbx_studio.platform.http import create_client
from sbx_studio.registry.files_models import (
    FileStoreFetchResult,
    FileStoreHead,
    FileStorePublishResult,
    FileStoreRelease,
    StoreCheckStep,
)
from sbx_studio.registry.files_s3 import EMPTY_SHA256, S3_REGION, sigv4_headers
from sbx_studio.shared.models import CamelModel, DownloadProgress, utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized, Params

_logger = logging.getLogger("sbx_studio.registry.files")

#: Размер блока сетевой передачи (64 КиБ) и чтения локального файла при сумме (1 МиБ).
CHUNK_SIZE = 64 * 1024
HASH_CHUNK_SIZE = 1024 * 1024
#: Минимальный интервал событий прогресса, секунд (первое и последнее — всегда).
PROGRESS_INTERVAL = 0.1

INDEX_SCHEMA: Literal[1] = 1
INDEX_FILE_NAME = "index.json"
MANIFEST_FILE_NAME = "manifest.json"

#: Версия REST API GitHub и размер страницы списка релизов.
GITHUB_API_VERSION = "2022-11-28"
GITHUB_ACCEPT = "application/vnd.github+json"
GITHUB_PER_PAGE = 100
GITHUB_MAX_PAGES = 50

MAX_TECHNICAL_LENGTH = 300
_REPLACE_ATTEMPTS = 5
_REPLACE_DELAY = 0.2
_RESTART_LIMIT = 3
_INDEX_WRITE_ATTEMPTS = 3
_ZERO_BYTES = 0

#: Коды ошибок (переводы — `web/src/locales/{ru,en}/common.json`).
UNREACHABLE_CODE = "store.unreachable"
TLS_FAILED_CODE = "store.tls_failed"
UNAUTHORIZED_CODE = "store.unauthorized"
CATALOG_FAILED_CODE = "store.catalog_failed"
TRANSFER_FAILED_CODE = "store.transfer_failed"
DIGEST_MISMATCH_CODE = "store.digest_mismatch"
NOT_FOUND_CODE = "store.release_not_found"
TAG_EXISTS_CODE = "store.tag_exists"
CHECKSUM_MISSING_CODE = "store.checksum_missing"
MANIFEST_INVALID_CODE = "store.manifest_invalid"
INDEX_CONFLICT_CODE = "store.index_conflict"

type FileStoreType = Literal["nexus-raw", "s3", "webdav", "http", "github-release"]

_SHA256_RE = re.compile(r"([0-9a-fA-F]{64})")
_HEX64_RE = re.compile(r"^[0-9a-fA-F]{64}$")
_SIMPLE_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
_GITHUB_REPOSITORY_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")


class _IndexFile(CamelModel):
    """Файл каталога `index.json` схемы 1."""

    schema_version: Annotated[Literal[1], Field(alias="schema", serialization_alias="schema")]
    releases: list[FileStoreRelease] = Field(default_factory=list)


def _quote_segment(value: str) -> str:
    return quote(value, safe="-_.~")


def _quote_path(value: str) -> str:
    """Кодирует путь по сегментам; пустые и опасные сегменты отбрасываются/отклоняются."""
    parts = [part for part in value.strip("/").split("/") if part]
    if any(part in (".", "..") for part in parts):
        raise ValueError("path must not contain '.' or '..' segments")
    return "/".join(_quote_segment(part) for part in parts)


def _validate_image(image: str) -> str:
    if _SIMPLE_NAME_RE.fullmatch(image) is None or image in (".", ".."):
        raise ValueError(f"invalid image name: {image!r}")
    return image


def _validate_version(version: str) -> str:
    if re.fullmatch(IMAGE_VERSION_PATTERN, version) is None:
        raise ValueError(f"invalid image version: {version!r}")
    return version


def _validate_github_repository(repository: str) -> str:
    normalized = repository.strip("/")
    if _GITHUB_REPOSITORY_RE.fullmatch(normalized) is None:
        raise ValueError("github-release repository must be owner/repo")
    return normalized


def _build_base_url(endpoint: str, repository: str, file_type: FileStoreType) -> str:
    if file_type == "nexus-raw":
        repo = _quote_path(repository)
        if not repo:
            raise ValueError("nexus-raw requires a repository")
        return f"{endpoint}/repository/{repo}"
    if file_type == "s3":
        repo = repository.strip("/")
        if not repo or "/" in repo:
            raise ValueError("s3 requires a bucket name without slashes")
        return f"{endpoint}/{_quote_segment(repo)}"
    if file_type in ("webdav", "http"):
        repo = _quote_path(repository)
        return f"{endpoint}/{repo}" if repo else endpoint
    return endpoint


def release_reference(store: Store, image: str, version: str) -> str:
    """Ссылка выпуска файлового хранилища по раскладке клиента (для каталога)."""
    if store.kind != "file" or store.file is None:
        raise ValueError("file store is required")
    endpoint = store.endpoint.strip().rstrip("/")
    if store.file.type == "github-release":
        repository = _validate_github_repository(store.file.repository)
        tag = f"{store.namespace.strip('/')}/{image}-{version}"
        return f"https://github.com/{repository}/releases/tag/{quote(tag, safe='/')}"
    base = _build_base_url(endpoint, store.file.repository, store.file.type)
    namespace = _quote_path(store.namespace)
    tar_name = _quote_segment(f"{image}-{version}.tar")
    return f"{base}/{namespace}/{_quote_segment(image)}/{_quote_segment(version)}/{tar_name}"


def _parse_datetime(value: Any) -> datetime | None:
    """Дата ISO 8601 со смещением (или `Z`) → UTC; иное значение — None."""
    if isinstance(value, datetime):
        parsed = value
    elif isinstance(value, str) and value.strip():
        text = value.strip()
        if text.endswith(("Z", "z")):
            text = text[:-1] + "+00:00"
        try:
            parsed = datetime.fromisoformat(text)
        except ValueError:
            return None
    else:
        return None
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        return None
    return parsed.astimezone(UTC)


def _json_default(value: Any) -> Any:
    if isinstance(value, datetime) and value.tzinfo is not None and value.utcoffset() is not None:
        return value.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.%f")[:23] + "Z"
    raise TypeError(f"object of type {type(value).__name__} is not JSON serializable")


def _manifest_sha(manifest: Mapping[str, Any]) -> str | None:
    if "sha256" not in manifest or manifest.get("sha256") is None:
        return None
    value = manifest.get("sha256")
    if not isinstance(value, str) or _HEX64_RE.fullmatch(value.strip()) is None:
        raise ValueError("manifest sha256 must be a 64-character hex string")
    return value.strip().lower()


def _manifest_size(manifest: Mapping[str, Any]) -> int | None:
    if "size" not in manifest or manifest.get("size") is None:
        return None
    value = manifest.get("size")
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError("manifest size must be a non-negative integer")
    return value


def _manifest_text(manifest: Mapping[str, Any], key: str) -> str | None:
    value = manifest.get(key)
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError(f"manifest {key} must be a string")
    return value or None


def _safe_manifest_text(manifest: Mapping[str, Any], key: str) -> str | None:
    value = manifest.get(key)
    return value if isinstance(value, str) and value else None


def _parse_checksum_text(text: str) -> str | None:
    match = _SHA256_RE.search(text)
    return match.group(1).lower() if match is not None else None


def _parse_checksum_bytes(data: bytes) -> str | None:
    try:
        text = data.decode("utf-8")
    except UnicodeError:
        return None
    return _parse_checksum_text(text)


def _checksum_bytes(sha256: str, tar_name: str) -> bytes:
    return f"{sha256}  {tar_name}\n".encode()


def _int_or_none(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int) and value >= 0:
        return value
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip())
    return None


def _content_length(response: httpx.Response) -> int | None:
    value = response.headers.get("content-length")
    if value is None or not value.strip().isdigit():
        return None
    return int(value.strip())


def _content_range_starts_at(response: httpx.Response, offset: int) -> bool:
    value = response.headers.get("content-range")
    if value is None:
        return True
    try:
        start = int(value.removeprefix("bytes").partition("-")[0].strip())
    except ValueError:
        return False
    return start == offset


def _response_total(response: httpx.Response, offset: int, hint: int | None) -> int | None:
    length = _content_length(response)
    if length is not None:
        return offset + length if response.status_code == 206 else length
    return hint


def _raise_if_cancelled(is_cancelled: Callable[[], bool] | None) -> None:
    if is_cancelled is not None and is_cancelled():
        raise asyncio.CancelledError


def _exception_chain(error: BaseException) -> list[BaseException]:
    chain: list[BaseException] = []
    seen: set[int] = set()
    current: BaseException | None = error
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        chain.append(current)
        current = current.__cause__ or current.__context__
    return chain


def _is_tls_error(error: BaseException) -> bool:
    chain = _exception_chain(error)
    if any(isinstance(item, ssl.SSLError) for item in chain):
        return True
    text = " ".join(str(item) for item in chain).lower()
    return any(
        marker in text
        for marker in (
            "certificate verify failed",
            "ssl: cert",
            "sslcertverificationerror",
            "certificate is not trusted",
            "hostname mismatch",
        )
    )


def _is_proxy_error(error: BaseException) -> bool:
    return any(isinstance(item, httpx.ProxyError) for item in _exception_chain(error))


class _ProgressReporter:
    """События прогресса `DownloadProgress`: первое, не чаще `PROGRESS_INTERVAL`, последнее."""

    def __init__(self, callback: Callable[[DownloadProgress], None] | None) -> None:
        self._callback = callback
        self._done = 0
        self._total: int | None = None
        self._last_emit = 0.0
        self._last_done = 0

    def start(self, done: int, total: int | None) -> None:
        self._done = done
        self._total = total
        self._last_done = done
        now = time.monotonic()
        self._last_emit = now
        self._emit(None)

    def update(self, nbytes: int) -> None:
        self._done += nbytes
        if self._callback is None:
            return
        now = time.monotonic()
        if now - self._last_emit >= PROGRESS_INTERVAL:
            self._emit_rate(now)

    def finish(self) -> None:
        if self._callback is None:
            return
        now = time.monotonic()
        self._emit_rate(now)

    def _emit_rate(self, now: float) -> None:
        span = now - self._last_emit
        rate = (self._done - self._last_done) / span if span > 0 else None
        self._last_emit = now
        self._last_done = self._done
        self._emit(rate)

    def _emit(self, rate: float | None) -> None:
        if self._callback is None:
            return
        self._callback(
            DownloadProgress(
                done=self._done,
                total=self._total,
                rate=rate,
                stalled=False,
            )
        )


async def _replace_file(source: Path, destination: Path) -> None:
    """Атомарная замена цели; на Windows цель может быть занята на время."""
    for attempt in range(_REPLACE_ATTEMPTS):
        try:
            os.replace(source, destination)
            return
        except PermissionError:
            if attempt == _REPLACE_ATTEMPTS - 1:
                raise
            await asyncio.sleep(_REPLACE_DELAY)


class FileStoreClient:
    """Клиент файлового хранилища (FR-REG-03/05/06/07).

    Конструктор принимает описание хранилища `Store` (`kind=file`) и необязательные
    `username` (переопределяет `store.auth.username`) и `password`/секрет
    (`password`: пароль Basic, secret key S3 или токен GitHub). `client` — готовый
    `httpx.AsyncClient` (в
    тестах с `MockTransport`); без него создаётся `platform.http.create_client`
    с фильтром сокрытия. При `auth.method=anonymous` учётные данные не
    отправляются.
    """

    def __init__(
        self,
        store: Store,
        *,
        password: str | None = None,
        username: str | None = None,
        client: httpx.AsyncClient | None = None,
        scrubber: SecretScrubber | None = None,
        ca_file: Path | None = None,
    ) -> None:
        if store.kind != "file" or store.file is None:
            raise ValueError("FileStoreClient requires a store with kind=file and file block")
        file_block = store.file
        file_type: FileStoreType = file_block.type
        endpoint = store.endpoint.strip().rstrip("/")
        parsed = urlsplit(endpoint)
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            raise ValueError("file store endpoint must be an absolute http/https URL")
        if (
            parsed.query
            or parsed.fragment
            or parsed.username is not None
            or parsed.password is not None
        ):
            raise ValueError("file store endpoint must not contain query, fragment or credentials")

        self._store = store
        self._file_type: FileStoreType = file_type
        self._endpoint = endpoint
        self._namespace_path = _quote_path(store.namespace)
        if not self._namespace_path:
            raise ValueError("file store namespace must not be empty")
        self._namespace_tag = store.namespace.strip("/")
        if not self._namespace_tag:
            raise ValueError("file store namespace must not be empty")
        self._repository = file_block.repository
        if file_type == "github-release":
            self._github_repository = _validate_github_repository(self._repository)
            self._base_url = endpoint
        else:
            self._github_repository = ""
            self._base_url = _build_base_url(endpoint, self._repository, file_type)

        self._anonymous = store.auth.method == "anonymous"
        self._password = password
        self._username = username if username is not None else store.auth.username
        self._redactor = SecretScrubber()
        if password:
            self._redactor.register(password)

        self._token: str | None = None
        self._access_key: str | None = None
        self._secret_key: str | None = None
        self._basic_auth: str | None = None
        if not self._anonymous and file_type == "github-release":
            token = password.strip() if password else ""
            self._token = token or None
            if self._token is not None:
                self._redactor.register(self._token)
        elif not self._anonymous and file_type == "s3":
            if self._username and password:
                self._access_key = self._username
                self._secret_key = password
        elif not self._anonymous and self._username and password is not None:
            raw = f"{self._username}:{password}".encode()
            encoded = base64.b64encode(raw).decode("ascii")
            self._basic_auth = f"Basic {encoded}"
            self._redactor.register(encoded)

        self._external_scrubber = scrubber
        self._owns_client = client is None
        if client is None:
            self._client = create_client(scrubber=scrubber or self._redactor, ca_file=ca_file)
        else:
            self._client = client

    @property
    def store(self) -> Store:
        return self._store

    @property
    def anonymous(self) -> bool:
        """Хранилище настроено на анонимный вход: заголовок авторизации не шлётся."""
        return self._anonymous

    @property
    def file_type(self) -> FileStoreType:
        return self._file_type

    async def aclose(self) -> None:
        """Закрывает собственный HTTP-клиент; переданный извне не закрывается."""
        if self._owns_client:
            await self._client.aclose()

    async def __aenter__(self) -> FileStoreClient:
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        await self.aclose()

    # ——— пути и заголовки ————————————————————————————————————————————

    def _check_image_version(self, image: str, version: str) -> tuple[str, str]:
        return _validate_image(image), _validate_version(version)

    def _tar_name(self, image: str, version: str) -> str:
        return f"{image}-{version}.tar"

    def _release_dir_url(self, image: str, version: str) -> str:
        return (
            f"{self._base_url}/{self._namespace_path}/"
            f"{_quote_segment(image)}/{_quote_segment(version)}"
        )

    def _tar_url(self, image: str, version: str) -> str:
        tar_name = _quote_segment(self._tar_name(image, version))
        return f"{self._release_dir_url(image, version)}/{tar_name}"

    def _manifest_url(self, image: str, version: str) -> str:
        return f"{self._release_dir_url(image, version)}/{MANIFEST_FILE_NAME}"

    def _checksum_url(self, image: str, version: str) -> str:
        return f"{self._tar_url(image, version)}.sha256"

    @property
    def _index_url(self) -> str:
        return f"{self._base_url}/{self._namespace_path}/{INDEX_FILE_NAME}"

    def _github_tag(self, image: str, version: str) -> str:
        return f"{self._namespace_tag}/{image}-{version}"

    def _github_releases_url(self) -> str:
        return f"{self._endpoint}/repos/{self._github_repository}/releases"

    def _sends_credentials(self) -> bool:
        if self._anonymous:
            return False
        if self._file_type == "github-release":
            return self._token is not None
        if self._file_type == "s3":
            return self._access_key is not None and self._secret_key is not None
        return self._basic_auth is not None

    def _request_headers(
        self,
        method: str,
        url: str,
        base: Mapping[str, str] | None = None,
        *,
        payload_sha256: str | None = None,
    ) -> dict[str, str]:
        headers: dict[str, str] = {str(key): str(value) for key, value in (base or {}).items()}
        lower_names = {name.lower() for name in headers}
        if self._file_type == "github-release":
            if "accept" not in lower_names:
                headers["Accept"] = GITHUB_ACCEPT
            if "x-github-api-version" not in lower_names:
                headers["X-GitHub-Api-Version"] = GITHUB_API_VERSION
            if self._token is not None:
                headers["Authorization"] = f"Bearer {self._token}"
            return headers
        if self._anonymous:
            return headers
        if self._file_type == "s3":
            if self._access_key is not None and self._secret_key is not None:
                headers.update(
                    sigv4_headers(
                        method,
                        url,
                        headers,
                        payload_sha256=payload_sha256 or EMPTY_SHA256,
                        access_key=self._access_key,
                        secret_key=self._secret_key,
                        region=S3_REGION,
                    )
                )
            return headers
        if self._basic_auth is not None:
            headers["Authorization"] = self._basic_auth
        return headers

    # ——— ошибки и сокрытие секретов ——————————————————————————————————

    def _redact(self, text: str) -> str:
        hidden = self._redactor.hide(text)
        if self._external_scrubber is not None:
            hidden = self._external_scrubber.hide(hidden)
        return hidden[:MAX_TECHNICAL_LENGTH]

    @staticmethod
    def _display_url(url: str) -> str:
        parts = urlsplit(url)
        netloc = parts.netloc.rsplit("@", 1)[-1]
        query = f"?{parts.query}" if parts.query else ""
        return f"{parts.scheme}://{netloc}{parts.path}{query}"

    def _fail(
        self,
        code: str,
        technical: str,
        *,
        params: Params | None = None,
        hints: list[str] | None = None,
    ) -> CodeError:
        return CodeError(
            ErrorBody(
                code=code,
                params=params or {},
                technical=self._redact(technical),
                hints=hints or [],
            )
        )

    def _network_error(self, method: str, url: str, error: BaseException) -> CodeError:
        code = TLS_FAILED_CODE if _is_tls_error(error) else UNREACHABLE_CODE
        technical = f"{method} {self._display_url(url)} failed: {type(error).__name__}: {error}"
        return self._fail(code, technical)

    def _raise_status(
        self,
        method: str,
        url: str,
        response: httpx.Response,
        default_code: str,
        *,
        not_found: bool = False,
        params: Params | None = None,
    ) -> NoReturn:
        status = response.status_code
        technical = f"{method} {self._display_url(url)} failed with status {status}"
        if status in (401, 403):
            raise self._fail(
                UNAUTHORIZED_CODE,
                technical,
                params={"status": status},
                hints=["store.hint.check_credentials"],
            )
        if status == 404 and not_found:
            raise self._fail(NOT_FOUND_CODE, technical, params=params)
        merged: Params = dict(params or {})
        merged["status"] = status
        raise self._fail(default_code, technical, params=merged)

    def _local_file_error(self, action: str, path: Path, error: BaseException) -> CodeError:
        return self._fail(
            TRANSFER_FAILED_CODE,
            f"failed to {action} {path.name}: {type(error).__name__}",
        )

    # ——— HTTP-запросы ————————————————————————————————————————————————

    async def _request(
        self,
        method: str,
        url: str,
        *,
        headers: Mapping[str, str] | None = None,
        content: bytes | AsyncIterator[bytes] | None = None,
        payload_sha256: str | None = None,
    ) -> httpx.Response:
        final_headers = self._request_headers(method, url, headers, payload_sha256=payload_sha256)
        try:
            return await self._client.request(
                method,
                url,
                headers=final_headers,
                content=content,
            )
        except asyncio.CancelledError:
            raise
        except (httpx.HTTPError, ssl.SSLError, OSError) as error:
            raise self._network_error(method, url, error) from error

    @contextlib.asynccontextmanager
    async def _stream_get(
        self, url: str, headers: Mapping[str, str]
    ) -> AsyncIterator[httpx.Response]:
        final_headers = self._request_headers("GET", url, headers)
        try:
            async with self._client.stream("GET", url, headers=final_headers) as response:
                yield response
        except asyncio.CancelledError:
            raise
        except (httpx.HTTPError, ssl.SSLError, OSError) as error:
            raise self._network_error("GET", url, error) from error

    # ——— проверка соединения —————————————————————————————————————————

    async def check_steps(self) -> list[StoreCheckStep]:
        """Проверка соединения по шагам: `dns`, `tls`, `auth`, `catalog`.

        Возвращает всегда четыре шага; ожидаемые сетевые сбои не бросаются, а
        отражаются статусом шага (`ok`/`failed`/`skipped`), кодом объяснения и
        подсказкой. 401/403 без учётных данных отличается от отказа с
        переданными данными; таймаут и 502/503/504/407 объясняются как
        прокси или канал. Для `http`-адреса шаг TLS пропускается с пояснением.
        """
        scheme = urlsplit(self._endpoint).scheme
        host = urlsplit(self._endpoint).hostname or ""
        if self._file_type == "github-release":
            probe_url = f"{self._github_releases_url()}?per_page=1"
        else:
            probe_url = self._index_url
        headers = self._request_headers("GET", probe_url)
        try:
            response = await self._client.get(probe_url, headers=headers)
        except asyncio.CancelledError:
            raise
        except (httpx.HTTPError, ssl.SSLError, OSError) as error:
            return self._check_failure_steps(error, host)
        return self._check_response_steps(response, scheme, host)

    @staticmethod
    def _step(
        code: Literal["dns", "tls", "auth", "catalog"],
        status: Literal["ok", "failed", "skipped"],
        explanation_code: str,
        *,
        hint: str | None = None,
        params: Params | None = None,
    ) -> StoreCheckStep:
        return StoreCheckStep(
            code=code,
            status=status,
            explanation=Localized(code=explanation_code, params=params or {}),
            hint=hint,
        )

    def _skipped_after_dns(self) -> list[StoreCheckStep]:
        return [
            self._step("tls", "skipped", "store.check.tls.skipped"),
            self._step("auth", "skipped", "store.check.auth.skipped"),
            self._step("catalog", "skipped", "store.check.catalog.skipped"),
        ]

    def _check_failure_steps(self, error: BaseException, host: str) -> list[StoreCheckStep]:
        params: Params = {"host": host}
        if _is_tls_error(error):
            return [
                self._step("dns", "ok", "store.check.dns.ok", params=params),
                self._step(
                    "tls",
                    "failed",
                    "store.check.tls.failed",
                    hint="store.hint.check_ca",
                ),
                self._step("auth", "skipped", "store.check.auth.skipped"),
                self._step("catalog", "skipped", "store.check.catalog.skipped"),
            ]
        if isinstance(error, httpx.TimeoutException) or any(
            isinstance(item, (TimeoutError, asyncio.TimeoutError))
            for item in _exception_chain(error)
        ):
            return [
                self._step(
                    "dns",
                    "failed",
                    "store.check.dns.timeout",
                    hint="store.hint.check_proxy",
                    params=params,
                ),
                *self._skipped_after_dns(),
            ]
        if _is_proxy_error(error):
            return [
                self._step(
                    "dns",
                    "failed",
                    "store.check.dns.proxy",
                    hint="store.hint.check_proxy",
                    params=params,
                ),
                *self._skipped_after_dns(),
            ]
        return [
            self._step(
                "dns",
                "failed",
                "store.check.dns.failed",
                hint="store.hint.check_network",
                params=params,
            ),
            *self._skipped_after_dns(),
        ]

    def _check_response_steps(
        self, response: httpx.Response, scheme: str, host: str
    ) -> list[StoreCheckStep]:
        params: Params = {"host": host}
        if scheme == "https":
            tls_step = self._step("tls", "ok", "store.check.tls.ok")
        else:
            tls_step = self._step("tls", "skipped", "store.check.tls.not_required")
        status = response.status_code
        credentials = self._sends_credentials()
        steps: list[StoreCheckStep] = [
            self._step("dns", "ok", "store.check.dns.ok", params=params),
            tls_step,
        ]
        if status in (401, 403):
            if credentials:
                code = (
                    "store.check.auth.rejected" if status == 401 else "store.check.auth.forbidden"
                )
                hint = (
                    "store.hint.check_credentials"
                    if status == 401
                    else "store.hint.check_permissions"
                )
            else:
                code = (
                    "store.check.auth.required"
                    if status == 401
                    else "store.check.auth.anonymous_forbidden"
                )
                hint = "store.hint.check_credentials"
            steps.append(
                self._step(
                    "auth",
                    "failed",
                    code,
                    hint=hint,
                    params={"status": status},
                )
            )
            steps.append(self._step("catalog", "skipped", "store.check.catalog.skipped"))
            return steps
        if status in (502, 503, 504, 407):
            steps.append(self._step("auth", "skipped", "store.check.auth.skipped"))
            steps.append(
                self._step(
                    "catalog",
                    "failed",
                    "store.check.catalog.gateway",
                    hint="store.hint.check_proxy",
                    params={"status": status},
                )
            )
            return steps
        if 200 <= status < 300 or status == 404:
            auth_code = "store.check.auth.ok" if credentials else "store.check.auth.anonymous"
            steps.append(self._step("auth", "ok", auth_code))
            if 200 <= status < 300:
                steps.append(self._step("catalog", "ok", "store.check.catalog.ok"))
            elif self._file_type == "github-release":
                steps.append(
                    self._step(
                        "catalog",
                        "failed",
                        "store.check.catalog.not_found",
                        params={"repository": self._github_repository},
                    )
                )
            else:
                # Отсутствующий index.json — пустой каталог, а не сбой чтения.
                steps.append(self._step("catalog", "ok", "store.check.catalog.ok"))
            return steps
        steps.append(self._step("auth", "skipped", "store.check.auth.skipped"))
        steps.append(
            self._step(
                "catalog",
                "failed",
                "store.check.catalog.failed",
                params={"status": status},
            )
        )
        return steps

    # ——— индекс и служебные запросы ——————————————————————————————————

    async def _read_index_response(self) -> tuple[list[FileStoreRelease], str | None]:
        url = self._index_url
        response = await self._request("GET", url)
        status = response.status_code
        if status == 404:
            return [], None
        if not 200 <= status < 300:
            self._raise_status("GET", url, response, CATALOG_FAILED_CODE)
        etag = response.headers.get("etag")
        return self._parse_index_response(response), etag if etag else None

    async def _read_index(self) -> list[FileStoreRelease]:
        entries, _etag = await self._read_index_response()
        return entries

    def _parse_index_response(self, response: httpx.Response) -> list[FileStoreRelease]:
        try:
            data = response.json()
        except ValueError as error:
            raise self._fail(
                CATALOG_FAILED_CODE,
                f"index.json is not valid JSON: {type(error).__name__}",
            ) from error
        try:
            parsed = _IndexFile.model_validate(data)
        except ValidationError as error:
            raise self._fail(
                CATALOG_FAILED_CODE,
                f"index.json does not match schema {INDEX_SCHEMA}: {error.error_count()} error(s)",
            ) from error
        return parsed.releases

    async def list_releases(self) -> list[FileStoreRelease]:
        """Каталог хранилища: записи `index.json` (или релизы GitHub с тегом namespace)."""
        if self._file_type == "github-release":
            entries = await self._list_github_releases()
        else:
            entries = [
                item.model_copy(update={"reference": self._tar_url(item.image, item.version)})
                for item in await self._read_index()
            ]
        return sorted(entries, key=lambda item: (item.image, item.version))

    # ——— наличие выпуска ————————————————————————————————————————————

    async def head(self, image: str, version: str) -> FileStoreHead:
        """Наличие тара (`HEAD`), размер, `ETag` и сумма из `.sha256` при наличии."""
        image, version = self._check_image_version(image, version)
        if self._file_type == "github-release":
            return await self._head_github(image, version)
        url = self._tar_url(image, version)
        response = await self._request("HEAD", url)
        status = response.status_code
        if status == 404:
            return FileStoreHead(image=image, version=version, exists=False)
        if not 200 <= status < 300:
            self._raise_status("HEAD", url, response, TRANSFER_FAILED_CODE)
        sha256 = await self._try_checksum_direct(image, version)
        etag = response.headers.get("etag")
        return FileStoreHead(
            image=image,
            version=version,
            exists=True,
            size=_content_length(response),
            etag=etag if etag else None,
            sha256=sha256,
        )

    async def get_release(self, image: str, version: str) -> FileStoreRelease | None:
        """Сведения о выпуске: для файловых хранилищ — по `HEAD`, для GitHub — из релиза."""
        image, version = self._check_image_version(image, version)
        if self._file_type == "github-release":
            tag = self._github_tag(image, version)
            release = await self._github_find_release(tag, error_code=TRANSFER_FAILED_CODE)
            if release is None:
                return None
            return await self._github_release_entry(
                release, image, version, error_code=TRANSFER_FAILED_CODE
            )
        info = await self.head(image, version)
        if not info.exists:
            return None
        return FileStoreRelease(
            image=image,
            version=version,
            size=info.size if info.size is not None else 0,
            sha256=info.sha256,
        )

    async def _try_checksum_direct(self, image: str, version: str) -> str | None:
        url = self._checksum_url(image, version)
        try:
            response = await self._request("GET", url)
        except CodeError:
            return None
        if not 200 <= response.status_code < 300:
            return None
        return _parse_checksum_bytes(response.content)

    async def release_complete(self, image: str, version: str) -> bool:
        """Выпуск целиком на месте: запись каталога и файлы (тар, паспорт, сумма)."""
        image, version = self._check_image_version(image, version)
        if self._file_type == "github-release":
            return await self._github_release_complete(image, version)
        entries = await self._read_index()
        if not any(item.image == image and item.version == version for item in entries):
            return False
        info = await self.head(image, version)
        if not info.exists or info.sha256 is None:
            return False
        return await self._object_exists(self._manifest_url(image, version))

    async def _object_exists(self, url: str) -> bool:
        response = await self._request("HEAD", url)
        status = response.status_code
        if status == 404:
            return False
        if not 200 <= status < 300:
            self._raise_status("HEAD", url, response, TRANSFER_FAILED_CODE)
        return True

    async def _github_release_complete(self, image: str, version: str) -> bool:
        """Полнота опубликованного релиза GitHub: есть тар, паспорт и сумма."""
        tag = self._github_tag(image, version)
        release = await self._github_find_release(tag, error_code=TRANSFER_FAILED_CODE)
        return release is not None and self._github_release_has_files(release, image, version)

    def _github_release_has_files(
        self, release: Mapping[str, Any], image: str, version: str
    ) -> bool:
        tar_name = self._tar_name(image, version)
        return all(
            self._github_asset_by_name(release, name) is not None
            for name in (tar_name, MANIFEST_FILE_NAME, f"{tar_name}.sha256")
        )

    # ——— публикация —————————————————————————————————————————————————

    async def publish(
        self,
        image: str,
        version: str,
        tar_path: Path | str,
        manifest: Mapping[str, Any],
        *,
        progress: Callable[[DownloadProgress], None] | None = None,
        is_cancelled: Callable[[], bool] | None = None,
        overwrite: bool = False,
    ) -> FileStorePublishResult:
        """Публикация выпуска: тар потоково, `manifest.json`, `.sha256`, каталог.

        Сумма тара проверяется до отправки и сверяется с `sha256` паспорта (если
        поле задано); размер и `image`/`version` паспорта тоже сверяются.
        Перезапись для `nexus-raw`/`s3`/`webdav`/`http` — обычная перезапись
        объектов `PUT`; для `github-release` существующий тег без `overwrite`
        даёт `store.tag_exists`, с `overwrite=True` старый релиз удаляется после
        загрузки нового черновика. Отмена — `asyncio.CancelledError`.
        """
        image, version = self._check_image_version(image, version)
        path = Path(tar_path)
        await self._ensure_local_file(path, is_cancelled)
        try:
            size = path.stat().st_size
        except OSError as error:
            raise self._local_file_error("read", path, error) from error
        actual = await self._hash_file(path, is_cancelled)
        prepared = self._prepare_manifest(image, version, manifest, size, actual)
        _raise_if_cancelled(is_cancelled)
        if self._file_type == "github-release":
            return await self._publish_github(
                image,
                version,
                path,
                prepared,
                size=size,
                progress=progress,
                is_cancelled=is_cancelled,
                overwrite=overwrite,
            )
        return await self._publish_direct(
            image,
            version,
            path,
            prepared,
            size=size,
            progress=progress,
            is_cancelled=is_cancelled,
        )

    async def _ensure_local_file(self, path: Path, is_cancelled: Callable[[], bool] | None) -> None:
        _raise_if_cancelled(is_cancelled)
        try:
            is_file = path.is_file()
        except OSError as error:
            raise self._local_file_error("read", path, error) from error
        if not is_file:
            raise self._fail(
                TRANSFER_FAILED_CODE,
                f"tar file is not found: {path.name}",
            )

    async def _hash_file(self, path: Path, is_cancelled: Callable[[], bool] | None) -> str:
        hasher = hashlib.sha256()
        await self._hash_path_into(path, hasher, is_cancelled)
        return hasher.hexdigest()

    async def _hash_path_into(
        self,
        path: Path,
        hasher: Any,
        is_cancelled: Callable[[], bool] | None,
    ) -> None:
        try:
            handle = path.open("rb")
        except OSError as error:
            raise self._local_file_error("read", path, error) from error
        with handle:
            while True:
                _raise_if_cancelled(is_cancelled)
                try:
                    chunk = await asyncio.to_thread(handle.read, HASH_CHUNK_SIZE)
                except OSError as error:
                    raise self._local_file_error("read", path, error) from error
                if not chunk:
                    break
                hasher.update(chunk)

    def _prepare_manifest(
        self,
        image: str,
        version: str,
        manifest: Mapping[str, Any],
        size: int,
        actual_sha256: str,
    ) -> dict[str, Any]:
        try:
            document = dict(manifest)
        except (TypeError, ValueError) as error:
            raise self._fail(
                MANIFEST_INVALID_CODE,
                f"manifest is not a mapping: {type(error).__name__}",
            ) from error
        try:
            manifest_bytes = json.dumps(
                document,
                ensure_ascii=False,
                indent=2,
                sort_keys=True,
                default=_json_default,
            ).encode("utf-8")
        except (TypeError, ValueError) as error:
            raise self._fail(
                MANIFEST_INVALID_CODE,
                f"manifest is not JSON serializable: {type(error).__name__}",
            ) from error
        try:
            manifest_sha = _manifest_sha(document)
            manifest_size = _manifest_size(document)
            manifest_image = _manifest_text(document, "image")
            manifest_version = _manifest_text(document, "version")
        except ValueError as error:
            raise self._fail(
                MANIFEST_INVALID_CODE,
                f"manifest is invalid: {error}",
            ) from error
        if manifest_sha is not None and manifest_sha != actual_sha256:
            raise self._fail(
                DIGEST_MISMATCH_CODE,
                f"tar sha256 is {actual_sha256}, manifest expects {manifest_sha}",
                params={"expected": manifest_sha, "actual": actual_sha256},
            )
        if manifest_size is not None and manifest_size != size:
            raise self._fail(
                MANIFEST_INVALID_CODE,
                f"tar size is {size}, manifest expects {manifest_size}",
            )
        if manifest_image is not None and manifest_image != image:
            raise self._fail(
                MANIFEST_INVALID_CODE,
                f"manifest image is {manifest_image!r}, requested {image!r}",
            )
        if manifest_version is not None and manifest_version != version:
            raise self._fail(
                MANIFEST_INVALID_CODE,
                f"manifest version is {manifest_version!r}, requested {version!r}",
            )
        created_at = (
            _parse_datetime(document.get("createdAt", document.get("created_at"))) or utcnow()
        )
        title = _safe_manifest_text(document, "title")
        digest = _safe_manifest_text(document, "digest")
        return {
            "manifest": document,
            "manifest_bytes": manifest_bytes,
            "sha256": actual_sha256,
            "created_at": created_at,
            "title": title,
            "digest": digest,
        }

    async def _put_bytes(
        self,
        url: str,
        data: bytes,
        *,
        content_type: str,
        error_code: str,
    ) -> None:
        payload_sha = hashlib.sha256(data).hexdigest() if self._file_type == "s3" else None
        response = await self._request(
            "PUT",
            url,
            headers={
                "Content-Type": content_type,
                "Content-Length": str(len(data)),
            },
            content=data,
            payload_sha256=payload_sha,
        )
        if not 200 <= response.status_code < 300:
            self._raise_status("PUT", url, response, error_code)

    async def _update_index(self, entry: FileStoreRelease) -> None:
        """Обновляет запись каталога; при `ETag` шлёт `If-Match` и повторяет при `412`."""
        for attempt in range(_INDEX_WRITE_ATTEMPTS):
            entries, etag = await self._read_index_response()
            updated = [
                item
                for item in entries
                if not (item.image == entry.image and item.version == entry.version)
            ]
            updated.append(entry)
            updated.sort(key=lambda item: (item.image, item.version))
            index_doc = _IndexFile(schema_version=INDEX_SCHEMA, releases=updated)
            payload = json.dumps(
                index_doc.model_dump(mode="json", by_alias=True, exclude_none=True),
                ensure_ascii=False,
                indent=2,
            ).encode("utf-8")
            response = await self._put_index(payload, etag)
            if response.status_code == 412 and etag is not None:
                if attempt < _INDEX_WRITE_ATTEMPTS - 1:
                    continue
                raise self._fail(
                    INDEX_CONFLICT_CODE,
                    f"index.json changed by another client after {attempt + 1} attempts",
                    params={"attempts": attempt + 1},
                )
            if not 200 <= response.status_code < 300:
                self._raise_status("PUT", self._index_url, response, CATALOG_FAILED_CODE)
            return

    async def _put_index(self, payload: bytes, etag: str | None) -> httpx.Response:
        payload_sha = hashlib.sha256(payload).hexdigest() if self._file_type == "s3" else None
        headers = {
            "Content-Type": "application/json",
            "Content-Length": str(len(payload)),
        }
        if etag is not None:
            headers["If-Match"] = etag
        return await self._request(
            "PUT",
            self._index_url,
            headers=headers,
            content=payload,
            payload_sha256=payload_sha,
        )

    async def _upload_file(
        self,
        method: str,
        url: str,
        path: Path,
        *,
        content_type: str,
        payload_sha256: str | None,
        progress: Callable[[DownloadProgress], None] | None,
        is_cancelled: Callable[[], bool] | None,
        error_code: str,
    ) -> httpx.Response:
        try:
            size = path.stat().st_size
        except OSError as error:
            raise self._local_file_error("read", path, error) from error
        reporter = _ProgressReporter(progress)
        reporter.start(0, size)
        sent = 0

        async def body() -> AsyncIterator[bytes]:
            nonlocal sent
            try:
                handle = path.open("rb")
            except OSError as error:
                raise self._local_file_error("read", path, error) from error
            with handle:
                while True:
                    _raise_if_cancelled(is_cancelled)
                    try:
                        chunk = await asyncio.to_thread(handle.read, CHUNK_SIZE)
                    except OSError as error:
                        raise self._local_file_error("read", path, error) from error
                    if not chunk:
                        break
                    _raise_if_cancelled(is_cancelled)
                    sent += len(chunk)
                    reporter.update(len(chunk))
                    yield chunk

        headers = {
            "Content-Type": content_type,
            "Content-Length": str(size),
        }
        content: bytes | AsyncIterator[bytes] = body() if size > _ZERO_BYTES else b""
        response = await self._request(
            method,
            url,
            headers=headers,
            content=content,
            payload_sha256=payload_sha256,
        )
        reporter.finish()
        if sent != size:
            raise self._fail(
                error_code,
                f"file changed while uploading {path.name}: sent {sent}, expected {size}",
            )
        return response

    async def _publish_direct(
        self,
        image: str,
        version: str,
        path: Path,
        prepared: dict[str, Any],
        *,
        size: int,
        progress: Callable[[DownloadProgress], None] | None,
        is_cancelled: Callable[[], bool] | None,
    ) -> FileStorePublishResult:
        sha256 = cast(str, prepared["sha256"])
        manifest_bytes = cast(bytes, prepared["manifest_bytes"])
        created_at = cast(datetime, prepared["created_at"])
        title = cast(str | None, prepared["title"])
        digest = cast(str | None, prepared["digest"])
        tar_name = self._tar_name(image, version)
        tar_url = self._tar_url(image, version)

        _raise_if_cancelled(is_cancelled)
        response = await self._upload_file(
            "PUT",
            tar_url,
            path,
            content_type="application/octet-stream",
            payload_sha256=sha256 if self._file_type == "s3" else None,
            progress=progress,
            is_cancelled=is_cancelled,
            error_code=TRANSFER_FAILED_CODE,
        )
        if not 200 <= response.status_code < 300:
            self._raise_status("PUT", tar_url, response, TRANSFER_FAILED_CODE)

        _raise_if_cancelled(is_cancelled)
        await self._put_bytes(
            self._manifest_url(image, version),
            manifest_bytes,
            content_type="application/json",
            error_code=TRANSFER_FAILED_CODE,
        )
        _raise_if_cancelled(is_cancelled)
        await self._put_bytes(
            self._checksum_url(image, version),
            _checksum_bytes(sha256, tar_name),
            content_type="text/plain; charset=utf-8",
            error_code=TRANSFER_FAILED_CODE,
        )

        _raise_if_cancelled(is_cancelled)
        entry = FileStoreRelease(
            image=image,
            version=version,
            size=size,
            sha256=sha256,
            created_at=created_at,
            title=title,
            digest=digest,
        )
        await self._update_index(entry)
        return FileStorePublishResult(
            image=image,
            version=version,
            url=tar_url,
            size=size,
            sha256=sha256,
            created_at=created_at,
        )

    # ——— скачивание —————————————————————————————————————————————————

    async def fetch(
        self,
        image: str,
        version: str,
        dest_tar_path: Path | str,
        *,
        progress: Callable[[DownloadProgress], None] | None = None,
        is_cancelled: Callable[[], bool] | None = None,
    ) -> FileStoreFetchResult:
        """Скачивание тара с прогрессом, докачкой и проверкой sha256.

        Частичный файл — `<dest>.part`: если он есть, запрос идёт с
        `Range: bytes=<offset>-`; `206` продолжает, `200` (сервер не поддержал
        диапазон) начинает заново, `416` перезапускает загрузку. Сумма
        сверяется с `manifest.json`/`.sha256`; при ошибке или отмене `.part`
        удаляется, успешный тар атомарно заменяет цель (`os.replace`).
        Отмена — `asyncio.CancelledError`.
        """
        image, version = self._check_image_version(image, version)
        destination = Path(dest_tar_path)
        if self._file_type == "github-release":
            manifest, expected, total_hint, urls = await self._prepare_fetch_github(image, version)
        else:
            manifest, expected, total_hint, urls = await self._prepare_fetch_direct(image, version)
        sha256, size = await self._download_tar(
            urls,
            destination,
            expected_sha256=expected,
            total_hint=total_hint,
            progress=progress,
            is_cancelled=is_cancelled,
        )
        return FileStoreFetchResult(
            image=image,
            version=version,
            size=size,
            sha256=sha256,
            manifest=manifest,
        )

    def _validate_manifest_for_fetch(
        self, manifest: Mapping[str, Any], image: str, version: str
    ) -> tuple[str | None, int | None]:
        try:
            manifest_sha = _manifest_sha(manifest)
            manifest_size = _manifest_size(manifest)
            manifest_image = _manifest_text(manifest, "image")
            manifest_version = _manifest_text(manifest, "version")
        except ValueError as error:
            raise self._fail(
                MANIFEST_INVALID_CODE,
                f"manifest is invalid: {error}",
            ) from error
        if manifest_image is not None and manifest_image != image:
            raise self._fail(
                MANIFEST_INVALID_CODE,
                f"manifest image is {manifest_image!r}, requested {image!r}",
            )
        if manifest_version is not None and manifest_version != version:
            raise self._fail(
                MANIFEST_INVALID_CODE,
                f"manifest version is {manifest_version!r}, requested {version!r}",
            )
        return manifest_sha, manifest_size

    async def _prepare_fetch_direct(
        self, image: str, version: str
    ) -> tuple[dict[str, Any], str, int | None, list[str]]:
        manifest = await self._fetch_manifest_direct(image, version)
        manifest_sha: str | None = None
        manifest_size: int | None = None
        if manifest is not None:
            manifest_sha, manifest_size = self._validate_manifest_for_fetch(
                manifest, image, version
            )
        sidecar_sha = await self._fetch_sidecar_direct(image, version)
        if manifest_sha is not None and sidecar_sha is not None and manifest_sha != sidecar_sha:
            raise self._fail(
                DIGEST_MISMATCH_CODE,
                f"manifest sha256 {manifest_sha} does not match checksum file {sidecar_sha}",
                params={"expected": manifest_sha, "actual": sidecar_sha},
            )
        expected = manifest_sha or sidecar_sha
        if expected is None:
            exists = await self._tar_exists_direct(image, version)
            if not exists:
                raise self._fail(
                    NOT_FOUND_CODE,
                    f"release {image}:{version} is not found in the store",
                )
            raise self._fail(
                CHECKSUM_MISSING_CODE,
                f"release {image}:{version} has neither manifest sha256 nor checksum file",
            )
        return (
            manifest if manifest is not None else {},
            expected,
            manifest_size,
            [self._tar_url(image, version)],
        )

    async def _fetch_manifest_direct(self, image: str, version: str) -> dict[str, Any] | None:
        url = self._manifest_url(image, version)
        response = await self._request("GET", url)
        status = response.status_code
        if status == 404:
            return None
        if not 200 <= status < 300:
            self._raise_status("GET", url, response, TRANSFER_FAILED_CODE)
        try:
            data = response.json()
        except ValueError as error:
            raise self._fail(
                MANIFEST_INVALID_CODE,
                f"manifest.json is not valid JSON: {type(error).__name__}",
            ) from error
        if not isinstance(data, dict):
            raise self._fail(MANIFEST_INVALID_CODE, "manifest.json is not a JSON object")
        return cast(dict[str, Any], data)

    async def _fetch_sidecar_direct(self, image: str, version: str) -> str | None:
        url = self._checksum_url(image, version)
        response = await self._request("GET", url)
        status = response.status_code
        if status == 404:
            return None
        if not 200 <= status < 300:
            self._raise_status("GET", url, response, TRANSFER_FAILED_CODE)
        return _parse_checksum_bytes(response.content)

    async def _tar_exists_direct(self, image: str, version: str) -> bool:
        url = self._tar_url(image, version)
        response = await self._request("HEAD", url)
        status = response.status_code
        if status == 404:
            return False
        if not 200 <= status < 300:
            self._raise_status("HEAD", url, response, TRANSFER_FAILED_CODE)
        return True

    async def _download_tar(
        self,
        urls: list[str],
        destination: Path,
        *,
        expected_sha256: str,
        total_hint: int | None,
        progress: Callable[[DownloadProgress], None] | None,
        is_cancelled: Callable[[], bool] | None,
    ) -> tuple[str, int]:
        try:
            destination.parent.mkdir(parents=True, exist_ok=True)
        except OSError as error:
            raise self._local_file_error("write", destination, error) from error
        part = destination.with_name(destination.name + ".part")
        url_index = 0
        restarts = 0
        actual = ""
        final_reporter: _ProgressReporter | None = None
        try:
            while True:
                _raise_if_cancelled(is_cancelled)
                try:
                    offset = part.stat().st_size if part.exists() else 0
                except OSError as error:
                    raise self._local_file_error("read", part, error) from error
                url = urls[url_index]
                request_headers: dict[str, str] = {}
                if offset > 0:
                    request_headers["Range"] = f"bytes={offset}-"
                if self._file_type == "github-release":
                    request_headers["Accept"] = "application/octet-stream"
                async with self._stream_get(url, request_headers) as response:
                    status = response.status_code
                    if status in (404, 405) and url_index + 1 < len(urls):
                        url_index += 1
                        continue
                    if status == 416 and offset > 0:
                        _unlink_quietly(part)
                        restarts += 1
                        if restarts > _RESTART_LIMIT:
                            self._raise_status("GET", url, response, TRANSFER_FAILED_CODE)
                        continue
                    if status not in (200, 206):
                        self._raise_status(
                            "GET",
                            url,
                            response,
                            TRANSFER_FAILED_CODE,
                            not_found=status == 404,
                        )
                    if offset > 0:
                        if status == 200:
                            # Сервер не поддержал диапазон: пишем файл заново.
                            offset = 0
                        elif not _content_range_starts_at(response, offset):
                            _unlink_quietly(part)
                            restarts += 1
                            if restarts > _RESTART_LIMIT:
                                raise self._fail(
                                    TRANSFER_FAILED_CODE,
                                    "server returned an unexpected Content-Range",
                                )
                            continue
                    elif status == 206 and not _content_range_starts_at(response, 0):
                        restarts += 1
                        if restarts > _RESTART_LIMIT:
                            raise self._fail(
                                TRANSFER_FAILED_CODE,
                                "server returned an unexpected Content-Range",
                            )
                        continue

                    hasher = hashlib.sha256()
                    if offset > 0:
                        await self._hash_path_into(part, hasher, is_cancelled)
                        mode = "ab"
                    else:
                        mode = "wb"
                    total = _response_total(response, offset, total_hint)
                    reporter = _ProgressReporter(progress)
                    reporter.start(offset, total)
                    try:
                        sink = part.open(mode)
                    except OSError as error:
                        raise self._local_file_error("write", part, error) from error
                    with sink:
                        async for chunk in response.aiter_bytes(CHUNK_SIZE):
                            _raise_if_cancelled(is_cancelled)
                            try:
                                sink.write(chunk)
                            except OSError as error:
                                raise self._local_file_error("write", part, error) from error
                            hasher.update(chunk)
                            reporter.update(len(chunk))
                        try:
                            sink.flush()
                            await asyncio.to_thread(os.fsync, sink.fileno())
                        except OSError as error:
                            raise self._local_file_error("write", part, error) from error
                    actual = hasher.hexdigest()
                    final_reporter = reporter
                    break
            if actual != expected_sha256:
                raise self._fail(
                    DIGEST_MISMATCH_CODE,
                    f"downloaded sha256 is {actual}, expected {expected_sha256}",
                    params={"expected": expected_sha256, "actual": actual},
                )
            if final_reporter is not None:
                final_reporter.finish()
            try:
                size = part.stat().st_size
                await _replace_file(part, destination)
            except OSError as error:
                raise self._local_file_error("replace", destination, error) from error
            return actual, size
        except BaseException:
            _unlink_quietly(part)
            raise

    # ——— GitHub Release ————————————————————————————————————————————

    async def _github_find_release(self, tag: str, *, error_code: str) -> dict[str, Any] | None:
        url = f"{self._github_releases_url()}/tags/{quote(tag, safe='')}"
        response = await self._request("GET", url)
        status = response.status_code
        if status == 404:
            return None
        if not 200 <= status < 300:
            self._raise_status("GET", url, response, error_code)
        return self._json_object(response, error_code)

    def _json_object(self, response: httpx.Response, error_code: str) -> dict[str, Any]:
        try:
            data = response.json()
        except ValueError as error:
            raise self._fail(
                error_code,
                f"response is not valid JSON: {type(error).__name__}",
            ) from error
        if not isinstance(data, dict):
            raise self._fail(error_code, "response is not a JSON object")
        return cast(dict[str, Any], data)

    @staticmethod
    def _github_asset_by_name(release: Mapping[str, Any], name: str) -> dict[str, Any] | None:
        assets = release.get("assets")
        if not isinstance(assets, list):
            return None
        for asset in assets:
            if isinstance(asset, dict) and asset.get("name") == name:
                return cast(dict[str, Any], asset)
        return None

    @staticmethod
    def _github_asset_urls(asset: Mapping[str, Any]) -> list[str]:
        urls: list[str] = []
        api_url = asset.get("url")
        if isinstance(api_url, str) and api_url:
            urls.append(api_url)
        browser_url = asset.get("browser_download_url")
        if isinstance(browser_url, str) and browser_url and browser_url not in urls:
            urls.append(browser_url)
        return urls

    async def _github_asset_bytes(
        self, asset: Mapping[str, Any], *, error_code: str
    ) -> bytes | None:
        urls = self._github_asset_urls(asset)
        for index, url in enumerate(urls):
            response = await self._request(
                "GET", url, headers={"Accept": "application/octet-stream"}
            )
            status = response.status_code
            if 200 <= status < 300:
                return response.content
            if status in (404, 405) and index + 1 < len(urls):
                continue
            if status in (404, 405):
                return None
            self._raise_status("GET", url, response, error_code)
        return None

    async def _github_manifest_and_checksum(
        self, release: Mapping[str, Any], image: str, version: str, *, error_code: str
    ) -> tuple[dict[str, Any], str | None]:
        tar_name = self._tar_name(image, version)
        manifest: dict[str, Any] = {}
        manifest_asset = self._github_asset_by_name(release, MANIFEST_FILE_NAME)
        if manifest_asset is not None:
            data = await self._github_asset_bytes(manifest_asset, error_code=error_code)
            if data is not None:
                try:
                    manifest = self._parse_manifest_bytes(data)
                except CodeError:
                    manifest = {}
        sha256 = None
        if manifest:
            try:
                sha256 = _manifest_sha(manifest)
            except ValueError:
                sha256 = None
        if sha256 is None:
            checksum_asset = self._github_asset_by_name(release, f"{tar_name}.sha256")
            if checksum_asset is not None:
                data = await self._github_asset_bytes(checksum_asset, error_code=error_code)
                if data is not None:
                    sha256 = _parse_checksum_bytes(data)
        return manifest, sha256

    def _parse_manifest_bytes(self, data: bytes) -> dict[str, Any]:
        try:
            value = json.loads(data.decode("utf-8"))
        except (UnicodeError, ValueError) as error:
            raise self._fail(
                MANIFEST_INVALID_CODE,
                f"manifest.json is not valid JSON: {type(error).__name__}",
            ) from error
        if not isinstance(value, dict):
            raise self._fail(MANIFEST_INVALID_CODE, "manifest.json is not a JSON object")
        return cast(dict[str, Any], value)

    async def _github_release_entry(
        self,
        release: Mapping[str, Any],
        image: str,
        version: str,
        *,
        error_code: str,
    ) -> FileStoreRelease | None:
        tar_name = self._tar_name(image, version)
        tar_asset = self._github_asset_by_name(release, tar_name)
        if tar_asset is None:
            return None
        manifest, sha256 = await self._github_manifest_and_checksum(
            release, image, version, error_code=error_code
        )
        size = _int_or_none(tar_asset.get("size"))
        title = _safe_manifest_text(manifest, "title") if manifest else None
        if title is None:
            release_name = release.get("name")
            if isinstance(release_name, str) and release_name:
                title = release_name
        created_at: datetime | None = None
        if manifest:
            created_at = _parse_datetime(manifest.get("createdAt", manifest.get("created_at")))
        if created_at is None:
            created_at = _parse_datetime(release.get("published_at") or release.get("created_at"))
        digest = _safe_manifest_text(manifest, "digest") if manifest else None
        html_url = release.get("html_url")
        reference = html_url if isinstance(html_url, str) and html_url else None
        return FileStoreRelease(
            image=image,
            version=version,
            size=size if size is not None else 0,
            sha256=sha256,
            created_at=created_at,
            title=title,
            digest=digest,
            reference=reference,
        )

    async def _list_github_releases(self) -> list[FileStoreRelease]:
        releases: list[dict[str, Any]] = []
        for page in range(1, GITHUB_MAX_PAGES + 1):
            url = f"{self._github_releases_url()}?per_page={GITHUB_PER_PAGE}&page={page}"
            response = await self._request("GET", url)
            if not 200 <= response.status_code < 300:
                self._raise_status("GET", url, response, CATALOG_FAILED_CODE)
            try:
                data = response.json()
            except ValueError as error:
                raise self._fail(
                    CATALOG_FAILED_CODE,
                    f"GitHub releases list is not valid JSON: {type(error).__name__}",
                ) from error
            if not isinstance(data, list):
                raise self._fail(CATALOG_FAILED_CODE, "GitHub releases list is not an array")
            items = [cast(dict[str, Any], item) for item in data if isinstance(item, dict)]
            releases.extend(items)
            if len(data) < GITHUB_PER_PAGE:
                break
        prefix = f"{self._namespace_tag}/"
        entries: list[FileStoreRelease] = []
        for release in releases:
            if release.get("draft"):
                continue
            tag = release.get("tag_name")
            if not isinstance(tag, str) or not tag.startswith(prefix):
                continue
            suffix = tag[len(prefix) :]
            image, sep, version = suffix.rpartition("-")
            if not sep or not image:
                continue
            if re.fullmatch(IMAGE_VERSION_PATTERN, version) is None:
                continue
            if _SIMPLE_NAME_RE.fullmatch(image) is None:
                continue
            entry = await self._github_release_entry(
                release, image, version, error_code=CATALOG_FAILED_CODE
            )
            if entry is not None:
                entries.append(entry)
        return entries

    async def _head_github(self, image: str, version: str) -> FileStoreHead:
        tag = self._github_tag(image, version)
        release = await self._github_find_release(tag, error_code=TRANSFER_FAILED_CODE)
        if release is None:
            return FileStoreHead(image=image, version=version, exists=False)
        tar_name = self._tar_name(image, version)
        tar_asset = self._github_asset_by_name(release, tar_name)
        if tar_asset is None:
            return FileStoreHead(image=image, version=version, exists=False)
        _manifest, sha256 = await self._github_manifest_and_checksum(
            release, image, version, error_code=TRANSFER_FAILED_CODE
        )
        return FileStoreHead(
            image=image,
            version=version,
            exists=True,
            size=_int_or_none(tar_asset.get("size")),
            etag=None,
            sha256=sha256,
        )

    async def _prepare_fetch_github(
        self, image: str, version: str
    ) -> tuple[dict[str, Any], str, int | None, list[str]]:
        tag = self._github_tag(image, version)
        release = await self._github_find_release(tag, error_code=TRANSFER_FAILED_CODE)
        if release is None:
            raise self._fail(
                NOT_FOUND_CODE,
                f"release {tag} is not found in the GitHub repository",
            )
        tar_name = self._tar_name(image, version)
        tar_asset = self._github_asset_by_name(release, tar_name)
        if tar_asset is None:
            raise self._fail(
                NOT_FOUND_CODE,
                f"release {tag} has no asset {tar_name}",
            )
        manifest: dict[str, Any] = {}
        manifest_sha: str | None = None
        manifest_size: int | None = None
        manifest_asset = self._github_asset_by_name(release, MANIFEST_FILE_NAME)
        if manifest_asset is not None:
            data = await self._github_asset_bytes(manifest_asset, error_code=TRANSFER_FAILED_CODE)
            if data is not None:
                manifest = self._parse_manifest_bytes(data)
                manifest_sha, manifest_size = self._validate_manifest_for_fetch(
                    manifest, image, version
                )
        sidecar_sha: str | None = None
        checksum_asset = self._github_asset_by_name(release, f"{tar_name}.sha256")
        if checksum_asset is not None:
            data = await self._github_asset_bytes(checksum_asset, error_code=TRANSFER_FAILED_CODE)
            if data is not None:
                sidecar_sha = _parse_checksum_bytes(data)
        if manifest_sha is not None and sidecar_sha is not None and manifest_sha != sidecar_sha:
            raise self._fail(
                DIGEST_MISMATCH_CODE,
                f"manifest sha256 {manifest_sha} does not match checksum file {sidecar_sha}",
                params={"expected": manifest_sha, "actual": sidecar_sha},
            )
        expected = manifest_sha or sidecar_sha
        if expected is None:
            raise self._fail(
                CHECKSUM_MISSING_CODE,
                f"release {tag} has neither manifest sha256 nor checksum asset",
            )
        urls = self._github_asset_urls(tar_asset)
        if not urls:
            raise self._fail(
                TRANSFER_FAILED_CODE,
                f"release {tag} asset {tar_name} has no download URL",
            )
        total_hint = manifest_size
        if total_hint is None:
            total_hint = _int_or_none(tar_asset.get("size"))
        return manifest, expected, total_hint, urls

    async def _publish_github(
        self,
        image: str,
        version: str,
        path: Path,
        prepared: dict[str, Any],
        *,
        size: int,
        progress: Callable[[DownloadProgress], None] | None,
        is_cancelled: Callable[[], bool] | None,
        overwrite: bool,
    ) -> FileStorePublishResult:
        sha256 = cast(str, prepared["sha256"])
        manifest_bytes = cast(bytes, prepared["manifest_bytes"])
        created_at = cast(datetime, prepared["created_at"])
        title = cast(str | None, prepared["title"])
        tag = self._github_tag(image, version)
        releases_url = self._github_releases_url()
        existing = await self._github_find_release(tag, error_code=TRANSFER_FAILED_CODE)
        _raise_if_cancelled(is_cancelled)
        if (
            existing is not None
            and not overwrite
            and self._github_release_has_files(existing, image, version)
        ):
            raise self._fail(
                TAG_EXISTS_CODE,
                f"release for tag {tag} already exists",
                params={"tag": tag},
            )
        old_id: str | None = None
        if existing is not None:
            old_id = self._github_release_id(existing, TRANSFER_FAILED_CODE)

        title_text = title or f"{image}-{version}"
        create_body = json.dumps(
            {"tag_name": tag, "name": title_text, "body": "", "draft": True},
            ensure_ascii=False,
        ).encode("utf-8")
        response = await self._request(
            "POST",
            releases_url,
            headers={"Content-Type": "application/json"},
            content=create_body,
        )
        if response.status_code == 422 and "already_exists" in self._response_text_lower(response):
            raise self._fail(
                TAG_EXISTS_CODE,
                f"release for tag {tag} already exists",
                params={"tag": tag},
            )
        if not 200 <= response.status_code < 300:
            self._raise_status("POST", releases_url, response, TRANSFER_FAILED_CODE)
        draft = self._json_object(response, TRANSFER_FAILED_CODE)
        new_id = self._github_release_id(draft, TRANSFER_FAILED_CODE)
        upload_url_value = draft.get("upload_url")
        upload_base = ""
        if isinstance(upload_url_value, str) and upload_url_value:
            upload_base = upload_url_value.split("{", 1)[0].rstrip("/")
        if not upload_base:
            upload_base = f"{releases_url}/{new_id}/assets"
        tar_name = self._tar_name(image, version)
        old_deleted = False
        html_url = ""
        try:
            _raise_if_cancelled(is_cancelled)
            await self._upload_github_asset(
                upload_base,
                tar_name,
                path=path,
                data=None,
                size=size,
                content_type="application/octet-stream",
                progress=progress,
                is_cancelled=is_cancelled,
            )
            _raise_if_cancelled(is_cancelled)
            await self._upload_github_asset(
                upload_base,
                MANIFEST_FILE_NAME,
                path=None,
                data=manifest_bytes,
                size=len(manifest_bytes),
                content_type="application/json",
                progress=None,
                is_cancelled=is_cancelled,
            )
            _raise_if_cancelled(is_cancelled)
            sidecar = _checksum_bytes(sha256, tar_name)
            await self._upload_github_asset(
                upload_base,
                f"{tar_name}.sha256",
                path=None,
                data=sidecar,
                size=len(sidecar),
                content_type="text/plain; charset=utf-8",
                progress=None,
                is_cancelled=is_cancelled,
            )
            _raise_if_cancelled(is_cancelled)
            if old_id is not None:
                await self._github_delete_release(old_id, error_code=TRANSFER_FAILED_CODE)
                old_deleted = True
            _raise_if_cancelled(is_cancelled)
            patch_url = f"{releases_url}/{new_id}"
            patch_response = await self._request(
                "PATCH",
                patch_url,
                headers={"Content-Type": "application/json"},
                content=b'{"draft": false}',
            )
            if patch_response.status_code == 422 and "already_exists" in (
                self._response_text_lower(patch_response)
            ):
                raise self._fail(
                    TAG_EXISTS_CODE,
                    f"release for tag {tag} already exists",
                    params={"tag": tag},
                )
            if not 200 <= patch_response.status_code < 300:
                self._raise_status("PATCH", patch_url, patch_response, TRANSFER_FAILED_CODE)
            published = self._json_object(patch_response, TRANSFER_FAILED_CODE)
            html_value = published.get("html_url") or draft.get("html_url")
            html_url = str(html_value) if isinstance(html_value, str) and html_value else patch_url
        except BaseException:
            if old_deleted:
                _logger.warning(
                    "publish failed after deleting release %s for tag %s; "
                    "draft release %s was left",
                    old_id,
                    tag,
                    new_id,
                )
            else:
                await self._github_delete_release_quietly(new_id)
            raise
        return FileStorePublishResult(
            image=image,
            version=version,
            url=html_url,
            size=size,
            sha256=sha256,
            created_at=created_at,
        )

    @staticmethod
    def _response_text_lower(response: httpx.Response) -> str:
        try:
            return response.text.lower()
        except UnicodeError:
            return ""

    def _github_release_id(self, release: Mapping[str, Any], error_code: str) -> str:
        value = release.get("id")
        if isinstance(value, bool):
            raise self._fail(error_code, "GitHub release response has no id")
        if isinstance(value, int):
            return str(value)
        if isinstance(value, str) and value:
            return value
        raise self._fail(error_code, "GitHub release response has no id")

    async def _upload_github_asset(
        self,
        upload_base: str,
        name: str,
        *,
        path: Path | None,
        data: bytes | None,
        size: int,
        content_type: str,
        progress: Callable[[DownloadProgress], None] | None,
        is_cancelled: Callable[[], bool] | None,
    ) -> None:
        url = f"{upload_base}?name={quote(name, safe='')}"
        if path is not None:
            response = await self._upload_file(
                "POST",
                url,
                path,
                content_type=content_type,
                payload_sha256=None,
                progress=progress,
                is_cancelled=is_cancelled,
                error_code=TRANSFER_FAILED_CODE,
            )
        else:
            payload = data if data is not None else b""
            response = await self._request(
                "POST",
                url,
                headers={
                    "Content-Type": content_type,
                    "Content-Length": str(size),
                },
                content=payload,
            )
        if not 200 <= response.status_code < 300:
            self._raise_status("POST", url, response, TRANSFER_FAILED_CODE)

    async def _github_delete_release(self, release_id: str, *, error_code: str) -> None:
        url = f"{self._github_releases_url()}/{release_id}"
        response = await self._request("DELETE", url)
        if response.status_code == 404:
            return
        if not 200 <= response.status_code < 300:
            self._raise_status("DELETE", url, response, error_code)

    async def _github_delete_release_quietly(self, release_id: str) -> None:
        url = f"{self._github_releases_url()}/{release_id}"
        with contextlib.suppress(Exception, asyncio.CancelledError):
            await self._client.delete(url, headers=self._request_headers("DELETE", url))


def _unlink_quietly(path: Path) -> None:
    with contextlib.suppress(OSError):
        path.unlink(missing_ok=True)


__all__ = [
    "CATALOG_FAILED_CODE",
    "CHECKSUM_MISSING_CODE",
    "DIGEST_MISMATCH_CODE",
    "INDEX_SCHEMA",
    "MANIFEST_INVALID_CODE",
    "NOT_FOUND_CODE",
    "S3_REGION",
    "TAG_EXISTS_CODE",
    "TLS_FAILED_CODE",
    "TRANSFER_FAILED_CODE",
    "UNAUTHORIZED_CODE",
    "UNREACHABLE_CODE",
    "FileStoreClient",
    "FileStoreFetchResult",
    "FileStoreHead",
    "FileStorePublishResult",
    "FileStoreRelease",
    "FileStoreType",
    "StoreCheckStep",
    "release_reference",
]
