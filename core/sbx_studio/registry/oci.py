"""Клиент OCI Distribution в ядре (T-3.1.3, FR-REG-04…07, 11.9 вариант А).

Собственный клиент без внешних программ и Docker Desktop:

- чтение OCI-layout тара потоково (`registry.oci_layout`), загрузка блобов
  `HEAD`-скипом, `POST`/`PATCH` с `Content-Range` и финальным `PUT` с digest,
  затем `PUT` манифеста с проверкой `Docker-Content-Digest`;
- скачивание манифеста, конфигурации и слоёв с проверкой sha256 каждого блоба,
  прогрессом и атомарной сборкой OCI-layout тара;
- проверка соединения по шагам `check_steps`: имя разрешается, TLS доверяет,
  авторизация принята, каталог читается; 401 без учётных данных — отдельный
  статус «требует входа» (исправный путь до реестра), таймаут и 502 — прокси
  или канал;
- каталог `_catalog` и `tags/list` с пагинацией `Link`, чтение подписей
  паспорта `io.sbx-studio.*` (`registry.oci_passport`), пропуск образов без
  паспорта;
- Basic и Bearer-обмен по `WWW-Authenticate`; пароль и токен не попадают в
  журналы, `technical` ошибок и `repr`.

Адрес: `endpoint` со схемой (`http://` или `https://`) берётся как есть,
иначе подставляется `https://`; `path_prefix` (например
`/repository/sbx-templates`) ставится перед `/v2/`. HTTP без TLS допустим для
loopback (явный `http://127.0.0.1:…`).

Отмена передаётся `is_cancelled`: между блоками и чанками клиент поднимает
`CodeError` с кодом `store.transfer_cancelled`; при ошибке или отмене
временный файл скачиваемого тара удаляется.
"""

from __future__ import annotations

import asyncio
import base64
import copy
import hashlib
import json
import logging
import os
import re
import socket
import ssl
import tempfile
import time
from collections.abc import AsyncIterator, Callable, Mapping
from contextlib import asynccontextmanager, suppress
from enum import StrEnum
from ipaddress import ip_address
from pathlib import Path
from typing import Any, BinaryIO, cast
from urllib.parse import quote, urljoin, urlsplit

import httpx
from pydantic import Field

from sbx_studio.platform.http import DEFAULT_TIMEOUT, create_client, is_loopback
from sbx_studio.registry.oci_layout import (
    DOCKER_MANIFEST_MEDIA_TYPE,
    MANIFEST_ACCEPT,
    OCI_MANIFEST_MEDIA_TYPE,
    BlobDescriptor,
    OciLayout,
    OciLayoutError,
    OciTarWriter,
    blob_member_name,
    digest_bytes,
    parse_image_manifest,
    unique_blob_descriptors,
    write_layout_trailer,
)
from sbx_studio.registry.oci_passport import (
    PASSPORT_LABEL_PREFIX,
    ReleasePassport,
    config_labels,
    passport_from_config,
    passport_from_labels,
    passport_to_labels,
)
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Params

logger = logging.getLogger("sbx_studio.registry.oci")

_CATALOG_PAGE_SIZE = 100
_CHUNK_SIZE = 8 * 1024 * 1024
#: Таймаут каждого HTTP-запроса к реестру (класс normal, как у HTTP-клиента ядра).
REQUEST_TIMEOUT = DEFAULT_TIMEOUT
_HASH_CHUNK_SIZE = 1024 * 1024
_PROGRESS_INTERVAL = 0.1
_ERROR_TEXT_LIMIT = 300
_BODY_SNIPPET_LIMIT = 200
_CHECK_TIMEOUT_SEC = 5.0
_CHANNEL_STATUSES = frozenset({407, 408, 502, 503, 504})
_AUTH_PARAM_RE = re.compile(
    r'([A-Za-z_][A-Za-z0-9_-]*)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^,\s]*))',
)
_TLS_MARKERS = (
    "certificate_verify_failed",
    "certificate verify failed",
    "ssl:",
    "[ssl",
    "self-signed",
    "self signed",
    "unknown certificate",
)

#: Артефакт профиля компании (5.12, FR-REG-14, T-3.14.16): репозиторий в том
#: же docker-хранилище, что и выпуски (namespace хранилища), тег `latest`.
COMPANY_PROFILE_IMAGE = "sbx-studio-company-profile"
COMPANY_PROFILE_TAG = "latest"
#: Медиатип слоя с YAML-профилем и метка роли в конфигурации образа.
COMPANY_PROFILE_LAYER_MEDIA_TYPE = "application/vnd.sbx-studio.company-profile.v1+yaml"
COMPANY_PROFILE_ROLE_LABEL = "io.sbx-studio.role"
COMPANY_PROFILE_ROLE = "company-profile"


class StepStatus(StrEnum):
    """Статус шага проверки соединения."""

    OK = "ok"
    REQUIRES_AUTH = "requires_auth"
    FAILED = "failed"
    SKIPPED = "skipped"


class StepResult(CamelModel):
    """Итог одного шага `check_steps` (FR-REG-04: объяснение кодом и действие).

    `name` — `dns`, `tls`, `auth` или `catalog`; `code` — код текста в
    интерфейсе (`store.step.*`); `hint` — код действия; `error` — технический
    текст для журнала без секретов и локальных путей.
    """

    name: str
    status: StepStatus
    code: str
    params: Params = Field(default_factory=dict)
    hint: str | None = None
    error: str | None = None


class ReleaseInfo(CamelModel):
    """Выпуск в каталоге реестра (FR-REG-05); образы без паспорта пропущены."""

    image: str
    version: str
    title: str = ""
    tag: str
    digest: str
    repository: str
    size: int | None = None
    created_at: str | None = None
    passport: ReleasePassport


class PublishResult(CamelModel):
    """Итог публикации: digest манифеста, размер содержимого, ссылка, счётчики."""

    image: str
    version: str
    tag: str
    repository: str
    digest: str
    size: int
    url: str
    manifest_media_type: str
    uploaded_blobs: int
    skipped_blobs: int


class FetchResult(CamelModel):
    """Итог скачивания: digest манифеста, размеры, паспорт и его метки."""

    image: str
    version: str
    tag: str
    repository: str
    digest: str
    size: int
    tar_size: int
    passport: ReleasePassport | None = None
    labels: dict[str, str] = Field(default_factory=dict)


class CompanyProfileArtifact(CamelModel):
    """Прочитанный артефакт профиля компании (5.12, T-3.14.16).

    `digest` — digest манифеста, `text` — текст YAML-слоя, `labels` — метки
    конфигурации образа (`io.sbx-studio.role` и подписи профиля).
    """

    digest: str
    text: str
    labels: dict[str, str] = Field(default_factory=dict)


def parse_www_authenticate(header: str | None) -> tuple[str, dict[str, str]]:
    """Разбирает `WWW-Authenticate`: схема и параметры в нижнем регистре ключей."""
    if not header:
        return "", {}
    scheme, _, rest = header.strip().partition(" ")
    params: dict[str, str] = {}
    for match in _AUTH_PARAM_RE.finditer(rest):
        key = match.group(1).lower()
        quoted = match.group(2)
        if quoted is not None:
            value = quoted.replace('\\"', '"').replace("\\\\", "\\")
        else:
            value = match.group(3) or ""
        params[key] = value
    return scheme.lower(), params


def _response_link(response: httpx.Response) -> str | None:
    values = response.headers.get_list("link")
    if not values:
        value = response.headers.get("Link")
        return value if value else None
    return ", ".join(values)


def parse_link_next(header: str | None, current_url: str) -> str | None:
    """Адрес следующей страницы из заголовка `Link: <…>; rel="next"`."""
    if not header:
        return None
    parts: list[str] = []
    start = 0
    in_angle = False
    for index, char in enumerate(header):
        if char == "<":
            in_angle = True
        elif char == ">":
            in_angle = False
        elif char == "," and not in_angle:
            parts.append(header[start:index])
            start = index + 1
    parts.append(header[start:])
    for part in parts:
        match = re.match(r"\s*<([^>]+)>\s*(.*)\s*$", part)
        if match is None:
            continue
        rel_match = re.search(
            r'(?:^|;)\s*rel\s*=\s*(?:"([^"]*)"|([^;,\s]+))',
            match.group(2),
            re.IGNORECASE,
        )
        if rel_match is None:
            continue
        rel_value = (rel_match.group(1) or rel_match.group(2) or "").lower()
        if "next" in rel_value.split():
            return str(urljoin(current_url, match.group(1).strip()))
    return None


def resolve_host(host: str, port: int) -> list[str]:
    """Разрешает имя хоста в адреса (для шага `dns` проверки соединения)."""
    infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    return sorted({str(info[4][0]) for info in infos})


def _is_ip_literal(host: str) -> bool:
    with suppress(ValueError):
        ip_address(host)
        return True
    return False


def _is_tls_error(error: BaseException) -> bool:
    current: BaseException | None = error
    seen: set[int] = set()
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, ssl.SSLError):
            return True
        text = str(current).lower()
        if any(marker in text for marker in _TLS_MARKERS):
            return True
        current = current.__cause__ or current.__context__
    return False


def _error_text(error: BaseException) -> str:
    return f"{type(error).__name__}: {error}"


def _limit_text(text: str, limit: int = _ERROR_TEXT_LIMIT) -> str:
    return text if len(text) <= limit else text[:limit]


def _layout_code_error(error: OciLayoutError) -> CodeError:
    params: Params = {}
    if error.expected is not None:
        params["expected"] = error.expected
    if error.actual is not None:
        params["actual"] = error.actual
    return CodeError(ErrorBody(code=error.code, params=params, technical=error.reason))


def _cancelled_error() -> CodeError:
    return CodeError(
        ErrorBody(code="store.transfer_cancelled", technical="transfer cancelled by caller"),
    )


def _ensure_not_cancelled(is_cancelled: Callable[[], bool] | None) -> None:
    if is_cancelled is not None and is_cancelled():
        raise _cancelled_error()


class _PatchUnsupported(Exception):
    """PATCH загрузки блоба отклонён реестром (405/501): нужен однократный путь."""

    def __init__(self, error: CodeError) -> None:
        super().__init__(error.body.technical)
        self.error = error


def _normalize_path_prefix(value: str | None) -> str:
    if not value:
        return ""
    stripped = value.strip()
    if not stripped or stripped == "/":
        return ""
    if not stripped.startswith("/"):
        stripped = "/" + stripped
    return stripped.rstrip("/")


def _append_query_param(url: str, name: str, value: str) -> str:
    separator = "&" if "?" in url else "?"
    if url.endswith(("?", "&")):
        separator = ""
    return f"{url}{separator}{name}={quote(value, safe=':')}"


def _config_with_passport(config_data: Mapping[str, Any], passport: ReleasePassport) -> bytes:
    """Конфигурация образа с метками паспорта: свои метки перезаписываются, чужие остаются."""
    merged = dict(config_labels(config_data))
    merged.update(passport_to_labels(passport))
    updated = copy.deepcopy(dict(config_data))
    block = updated.get("config")
    if isinstance(block, Mapping):
        config_block = dict(cast(Mapping[str, Any], block))
        config_block.pop("labels", None)
        config_block["Labels"] = merged
        updated["config"] = config_block
    else:
        updated.pop("labels", None)
        updated["Labels"] = merged
    return json.dumps(updated, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def _manifest_with_passport(
    layout: OciLayout, passport: ReleasePassport
) -> tuple[bytes, str, dict[str, bytes]]:
    """Новый манифест и конфигурация с подписями паспорта (11.5.2, 5.9.1).

    Возвращает байты манифеста, его digest и байты новой конфигурации по
    digest — старый config-блоб при публикации не отправляется.
    """
    config_bytes = _config_with_passport(layout.config_data, passport)
    config_digest = digest_bytes(config_bytes)
    manifest_data = copy.deepcopy(layout.manifest_data)
    descriptor = manifest_data.get("config")
    if not isinstance(descriptor, Mapping):
        raise OciLayoutError("manifest config descriptor is invalid")
    config_entry = dict(cast(Mapping[str, Any], descriptor))
    config_entry["digest"] = config_digest
    config_entry["size"] = len(config_bytes)
    manifest_data["config"] = config_entry
    manifest_bytes = json.dumps(manifest_data, ensure_ascii=False, separators=(",", ":")).encode(
        "utf-8"
    )
    return manifest_bytes, digest_bytes(manifest_bytes), {config_digest: config_bytes}


class _ProgressReporter:
    """Прогресс байтов: callback не чаще ~10 раз в секунду плюс начальное и финальное."""

    def __init__(
        self,
        callback: Callable[[int, int | None], None] | None,
        total: int | None,
        *,
        interval: float = _PROGRESS_INTERVAL,
    ) -> None:
        self._callback = callback
        self._total = total
        self._interval = interval
        self._last_emit = 0.0
        self._emitted = False

    def set_total(self, total: int | None) -> None:
        self._total = total

    def update(self, done: int, *, force: bool = False) -> None:
        if self._callback is None:
            return
        now = time.monotonic()
        if not force and self._emitted and now - self._last_emit < self._interval:
            return
        self._last_emit = now
        self._emitted = True
        self._callback(done, self._total)


class OciRegistryClient:
    """Клиент OCI Distribution для одного хранилища (11.3, 11.9 вариант А).

    `client` можно подменить готовым `httpx.AsyncClient` (тесты с
    `httpx.MockTransport`); если он не передан, создаётся через
    `platform.http.create_client` с системным прокси, доверием и фильтром
    сокрытия. `namespace` — префикс репозитория по умолчанию; методы
    `list_releases`, `publish`, `fetch`, `get_manifest_digest`, `tag_exists`
    принимают `namespace=` и для отдельных задач, а `list_releases` — позиционно.
    """

    def __init__(
        self,
        endpoint: str,
        namespace: str = "",
        *,
        path_prefix: str | None = None,
        username: str | None = None,
        password: str | None = None,
        client: httpx.AsyncClient | None = None,
        scrubber: SecretScrubber | None = None,
        page_size: int = _CATALOG_PAGE_SIZE,
        chunk_size: int = _CHUNK_SIZE,
        ca_file: Path | None = None,
    ) -> None:
        raw = endpoint.strip()
        if not raw:
            raise ValueError("registry endpoint is empty")
        endpoint_url = raw if raw.startswith(("http://", "https://")) else f"https://{raw}"
        parts = urlsplit(endpoint_url)
        if parts.scheme not in ("http", "https") or not parts.hostname:
            raise ValueError("invalid registry endpoint")
        if parts.username is not None or parts.password is not None:
            raise ValueError("registry endpoint must not contain credentials")
        try:
            port = parts.port
        except ValueError as error:
            raise ValueError("invalid registry endpoint port") from error
        self._scheme = parts.scheme
        self._host = parts.hostname
        self._port = port if port is not None else (443 if parts.scheme == "https" else 80)
        self._endpoint_path = parts.path.rstrip("/")
        self._prefix = _normalize_path_prefix(path_prefix)
        self._origin = f"{parts.scheme}://{parts.netloc}"
        self._base_url = f"{self._origin}{self._endpoint_path}{self._prefix}"
        self._reference_base = f"{parts.netloc}{self._endpoint_path}{self._prefix}"
        self._namespace = namespace.strip("/")
        self._page_size = max(1, page_size)
        self._chunk_size = max(1, chunk_size)
        self._username = username
        self._password = password if username is not None and password is not None else None
        if self._username is not None and self._password is not None:
            raw_credentials = f"{self._username}:{self._password}".encode()
            self._basic_auth: str | None = "Basic " + base64.b64encode(raw_credentials).decode(
                "ascii"
            )
        else:
            self._basic_auth = None
        self._token: str | None = None
        self._scrubber = scrubber if scrubber is not None else SecretScrubber()
        if self._password:
            self._scrubber.register(self._password)
        self._owns_client = client is None
        if client is not None:
            self._client = client
        else:
            self._client = create_client(
                timeout=REQUEST_TIMEOUT,
                scrubber=self._scrubber,
                ca_file=ca_file,
            )
        self._endpoint_display = parts.netloc + self._endpoint_path + self._prefix

    def __repr__(self) -> str:
        auth = "basic" if self._basic_auth is not None else "anonymous"
        return (
            f"OciRegistryClient(endpoint={self._endpoint_display!r}, "
            f"namespace={self._namespace!r}, auth={auth!r})"
        )

    async def aclose(self) -> None:
        """Закрывает HTTP-клиент, созданный этим экземпляром (внешний не трогает)."""
        if self._owns_client:
            await self._client.aclose()

    async def __aenter__(self) -> OciRegistryClient:
        return self

    async def __aexit__(self, *_exc: object) -> None:
        await self.aclose()

    # --- адреса и сокрытие --------------------------------------------------

    def _scrub(self, text: str) -> str:
        for secret in (self._password, self._token):
            if secret:
                text = text.replace(secret, "***")
        if self._basic_auth is not None:
            encoded = self._basic_auth.partition(" ")[2]
            if encoded:
                text = text.replace(encoded, "***")
        return self._scrubber.hide(text)

    def _repo_for(self, image: str, namespace: str | None) -> str:
        ns = self._namespace if namespace is None else namespace.strip("/")
        name = image.strip("/")
        if not name:
            raise ValueError("image name is empty")
        return f"{ns}/{name}" if ns else name

    def _v2_url(self, path: str) -> str:
        return f"{self._base_url}/v2/{path.lstrip('/')}"

    def _reference_url(self, repo: str, tag: str) -> str:
        return f"{self._reference_base}/{repo}:{tag}"

    def reference_for(self, repository: str, tag: str) -> str:
        """Ссылка выпуска для каталога: `<endpoint>/<pathPrefix?>/<repo>:<tag>`."""
        return self._reference_url(repository, tag)

    def _resolve_location(self, location: str) -> str:
        if location.startswith(("http://", "https://")):
            return location
        if location.startswith("/"):
            return f"{self._origin}{location}"
        return urljoin(f"{self._base_url}/", location)

    # --- транспорт и аутентификация ----------------------------------------

    async def _send_once(
        self,
        method: str,
        url: str,
        *,
        headers: Mapping[str, str] | None = None,
        content: bytes | None = None,
        params: Mapping[str, str] | None = None,
        stream: bool = False,
    ) -> httpx.Response:
        request = self._client.build_request(
            method,
            url,
            headers=headers,
            content=content,
            params=params,
        )
        return await self._client.send(request, stream=stream, follow_redirects=True)

    def _transport_error(self, error: Exception, *, operation: str) -> CodeError:
        tls = _is_tls_error(error)
        code = "store.tls_failed" if tls else "store.unreachable"
        hints = ["store.hint.check_certificate"] if tls else ["store.hint.check_proxy"]
        technical = _limit_text(
            self._scrub(f"{operation}: {_error_text(error)}"),
        )
        params: Params = {"operation": operation, "reason": type(error).__name__}
        return CodeError(
            ErrorBody(code=code, params=params, technical=technical, hints=hints),
        )

    def _error_for_response(
        self,
        response: httpx.Response,
        *,
        operation: str,
        failure_code: str = "store.transfer_failed",
        not_found: bool = False,
    ) -> CodeError:
        status = response.status_code
        body = ""
        with suppress(Exception):
            body = response.text[:_BODY_SNIPPET_LIMIT].strip()
        technical = self._scrub(
            f"{operation} failed with HTTP {status}" + (f": {body}" if body else ""),
        )
        params: Params = {"status": status, "operation": operation}
        if status in (401, 403):
            return CodeError(
                ErrorBody(
                    code="store.unauthorized",
                    params=params,
                    technical=technical,
                    hints=["store.hint.check_credentials"],
                )
            )
        if status == 404 and not_found:
            return CodeError(
                ErrorBody(code="store.release_not_found", params=params, technical=technical)
            )
        return CodeError(ErrorBody(code=failure_code, params=params, technical=technical))

    def _auth_headers(self, mode: str) -> dict[str, str]:
        if mode == "token" and self._token:
            return {"Authorization": f"Bearer {self._token}"}
        if mode == "basic" and self._basic_auth:
            return {"Authorization": self._basic_auth}
        return {}

    async def _fetch_token(
        self,
        realm: str,
        *,
        service: str | None,
        challenge_scope: str | None,
        fallback_scope: str | None,
    ) -> str:
        if realm.startswith(("http://", "https://")):
            token_url = realm
        else:
            token_url = urljoin(f"{self._base_url}/", realm)
        query: dict[str, str] = {}
        if service:
            query["service"] = service
        scope = challenge_scope or fallback_scope
        if scope:
            query["scope"] = scope
        headers: dict[str, str] = {}
        if self._basic_auth:
            headers["Authorization"] = self._basic_auth
        try:
            response = await self._send_once(
                "GET",
                token_url,
                headers=headers,
                params=query or None,
            )
        except (httpx.RequestError, OSError) as error:
            raise self._transport_error(error, operation="token") from error
        await response.aclose()
        logger.debug("registry token request -> %s", response.status_code)
        if response.status_code != 200:
            technical = self._scrub(f"token request failed with HTTP {response.status_code}")
            raise CodeError(
                ErrorBody(
                    code="store.unauthorized",
                    params={"status": response.status_code, "operation": "token"},
                    technical=technical,
                    hints=["store.hint.check_credentials"],
                )
            )
        try:
            data: Any = response.json()
        except ValueError as error:
            raise CodeError(
                ErrorBody(
                    code="store.unauthorized",
                    params={"operation": "token"},
                    technical="token endpoint returned invalid JSON",
                    hints=["store.hint.check_credentials"],
                )
            ) from error
        token: Any = None
        if isinstance(data, Mapping):
            mapping = cast(Mapping[str, Any], data)
            token = mapping.get("token") or mapping.get("access_token")
        if not isinstance(token, str) or not token:
            raise CodeError(
                ErrorBody(
                    code="store.unauthorized",
                    params={"operation": "token"},
                    technical="token endpoint returned no token",
                    hints=["store.hint.check_credentials"],
                )
            )
        self._scrubber.register(token)
        return token

    async def _auth_request(
        self,
        method: str,
        url: str,
        *,
        headers: Mapping[str, str] | None = None,
        content: bytes | None = None,
        params: Mapping[str, str] | None = None,
        scope: str | None = None,
        stream: bool = False,
    ) -> httpx.Response:
        base_headers = dict(headers or {})
        mode = "token" if self._token else ("basic" if self._basic_auth else "none")
        token_fetched = False
        basic_tried = mode == "basic"
        response: httpx.Response | None = None
        for _attempt in range(4):
            request_headers = dict(base_headers)
            request_headers.update(self._auth_headers(mode))
            response = await self._send_once(
                method,
                url,
                headers=request_headers,
                content=content,
                params=params,
                stream=stream,
            )
            if response.status_code != 401:
                return response
            scheme, challenge = parse_www_authenticate(response.headers.get("WWW-Authenticate"))
            await response.aclose()
            if scheme == "bearer" and not token_fetched:
                realm = challenge.get("realm")
                if realm:
                    token = await self._fetch_token(
                        realm,
                        service=challenge.get("service"),
                        challenge_scope=challenge.get("scope"),
                        fallback_scope=scope,
                    )
                    self._token = token
                    token_fetched = True
                    mode = "token"
                    continue
                return response
            if scheme == "basic" and self._basic_auth and not basic_tried:
                basic_tried = True
                mode = "basic"
                continue
            return response
        if response is None:  # pragma: no cover - цикл всегда выполняется хотя бы раз
            raise CodeError(
                ErrorBody(
                    code="store.unauthorized",
                    technical="authorization failed",
                    hints=["store.hint.check_credentials"],
                )
            )
        return response

    async def _request(
        self,
        method: str,
        url: str,
        *,
        headers: Mapping[str, str] | None = None,
        content: bytes | None = None,
        params: Mapping[str, str] | None = None,
        scope: str | None = None,
        stream: bool = False,
    ) -> httpx.Response:
        try:
            response = await self._auth_request(
                method,
                url,
                headers=headers,
                content=content,
                params=params,
                scope=scope,
                stream=stream,
            )
        except (httpx.RequestError, OSError) as error:
            raise self._transport_error(error, operation=f"{method} request") from error
        if not stream:
            await response.aclose()
        return response

    @asynccontextmanager
    async def _open_stream(
        self,
        method: str,
        url: str,
        *,
        headers: Mapping[str, str] | None = None,
        scope: str | None = None,
        operation: str = "transfer",
    ) -> AsyncIterator[httpx.Response]:
        try:
            response = await self._auth_request(
                method,
                url,
                headers=headers,
                content=None,
                params=None,
                scope=scope,
                stream=True,
            )
        except (httpx.RequestError, OSError) as error:
            raise self._transport_error(error, operation=operation) from error
        try:
            if response.status_code != 200:
                with suppress(Exception):
                    await response.aread()
                raise self._error_for_response(
                    response,
                    operation=operation,
                    failure_code="store.transfer_failed",
                    not_found=True,
                )
            yield response
        finally:
            await response.aclose()

    # --- проверка соединения по шагам --------------------------------------

    @staticmethod
    def _skipped_steps(names: tuple[str, ...]) -> list[StepResult]:
        return [
            StepResult(name=name, status=StepStatus.SKIPPED, code="store.step.skipped")
            for name in names
        ]

    async def check(self, _ctx: object | None = None) -> list[StepResult]:
        """Псевдоним `check_steps` для вызывающих, ожидающих имя `check`."""
        return await self.check_steps()

    async def check_steps(self) -> list[StepResult]:
        """Проверка соединения по шагам без исключений на ожидаемых сетевых сбоях.

        Возвращает четыре шага: `dns`, `tls`, `auth`, `catalog`. Статусы:
        `ok`, `requires_auth` (401 без учётных данных — исправный путь до
        реестра), `failed`, `skipped`. Таймаут и 502/504/407 объясняются кодом
        `store.step.channel_failed` с подсказкой про прокси или канал.
        """
        steps: list[StepResult] = []
        # 1. Имя разрешается (IP-литерал и localhost не требуют DNS-запроса).
        if not _is_ip_literal(self._host):
            try:
                await asyncio.wait_for(
                    asyncio.to_thread(resolve_host, self._host, self._port),
                    timeout=_CHECK_TIMEOUT_SEC,
                )
            except (OSError, TimeoutError) as error:
                steps.append(
                    StepResult(
                        name="dns",
                        status=StepStatus.FAILED,
                        code="store.step.dns_failed",
                        hint="store.hint.check_endpoint_network",
                        error=_limit_text(self._scrub(_error_text(error))),
                    )
                )
                steps.extend(self._skipped_steps(("tls", "auth", "catalog")))
                return steps
        steps.append(StepResult(name="dns", status=StepStatus.OK, code="store.step.dns_ok"))

        # 2. TLS доверяет: сырой запрос GET /v2/ без авторизации.
        probe_url = f"{self._base_url}/v2/"
        try:
            probe = await self._send_once("GET", probe_url)
            await probe.aclose()
        except (httpx.RequestError, OSError) as error:
            if _is_tls_error(error):
                steps.append(
                    StepResult(
                        name="tls",
                        status=StepStatus.FAILED,
                        code="store.step.tls_failed",
                        hint="store.hint.check_certificate",
                        error=_limit_text(self._scrub(_error_text(error))),
                    )
                )
            else:
                steps.append(
                    StepResult(
                        name="tls",
                        status=StepStatus.FAILED,
                        code="store.step.channel_failed",
                        hint="store.hint.check_proxy",
                        error=_limit_text(self._scrub(_error_text(error))),
                    )
                )
            steps.extend(self._skipped_steps(("auth", "catalog")))
            return steps
        if self._scheme == "http":
            if is_loopback(self._host):
                steps.append(
                    StepResult(name="tls", status=StepStatus.OK, code="store.step.tls_plain_http"),
                )
            else:
                # По HTTP без TLS демон sbx не отправляет учётные данные
                # реестра (FR-REG-16): проверка объясняет это и требует HTTPS.
                steps.append(
                    StepResult(
                        name="tls",
                        status=StepStatus.FAILED,
                        code="store.step.tls_plain_http_insecure",
                        hint="store.hint.use_https",
                    )
                )
                steps.extend(self._skipped_steps(("auth", "catalog")))
                return steps
        else:
            steps.append(StepResult(name="tls", status=StepStatus.OK, code="store.step.tls_ok"))
        raw_status = probe.status_code
        if raw_status in _CHANNEL_STATUSES or raw_status >= 500:
            channel = raw_status in _CHANNEL_STATUSES
            steps.append(
                StepResult(name="auth", status=StepStatus.SKIPPED, code="store.step.skipped")
            )
            steps.append(
                StepResult(
                    name="catalog",
                    status=StepStatus.FAILED,
                    code="store.step.channel_failed" if channel else "store.step.catalog_failed",
                    params={"status": raw_status},
                    hint="store.hint.check_proxy" if channel else None,
                    error=f"HTTP {raw_status}",
                )
            )
            return steps

        # 3. Авторизация принята (или 401 без учётных данных — требует входа).
        if self._basic_auth is not None:
            try:
                auth_response = await self._request(
                    "GET",
                    probe_url,
                    scope="registry:catalog:*",
                )
            except CodeError as error:
                is_auth = error.body.code == "store.unauthorized"
                steps.append(
                    StepResult(
                        name="auth",
                        status=StepStatus.FAILED,
                        code="store.step.auth_failed" if is_auth else "store.step.channel_failed",
                        hint=(
                            "store.hint.check_credentials" if is_auth else "store.hint.check_proxy"
                        ),
                        error=_limit_text(error.body.technical),
                    )
                )
                steps.extend(self._skipped_steps(("catalog",)))
                return steps
            auth_status = auth_response.status_code
            if 200 <= auth_status < 300:
                steps.append(
                    StepResult(name="auth", status=StepStatus.OK, code="store.step.auth_ok"),
                )
            elif auth_status in (401, 403):
                steps.append(
                    StepResult(
                        name="auth",
                        status=StepStatus.FAILED,
                        code="store.step.auth_failed",
                        params={"status": auth_status},
                        hint="store.hint.check_credentials",
                        error=f"HTTP {auth_status}",
                    )
                )
                steps.extend(self._skipped_steps(("catalog",)))
                return steps
            elif auth_status in _CHANNEL_STATUSES:
                steps.append(
                    StepResult(
                        name="auth",
                        status=StepStatus.FAILED,
                        code="store.step.channel_failed",
                        params={"status": auth_status},
                        hint="store.hint.check_proxy",
                        error=f"HTTP {auth_status}",
                    )
                )
                steps.extend(self._skipped_steps(("catalog",)))
                return steps
            elif auth_status >= 500:
                steps.append(
                    StepResult(
                        name="auth",
                        status=StepStatus.SKIPPED,
                        code="store.step.skipped",
                    )
                )
                steps.append(
                    StepResult(
                        name="catalog",
                        status=StepStatus.FAILED,
                        code="store.step.catalog_failed",
                        params={"status": auth_status},
                        error=f"HTTP {auth_status}",
                    )
                )
                return steps
            else:
                steps.append(
                    StepResult(name="auth", status=StepStatus.OK, code="store.step.auth_ok"),
                )
        else:
            if raw_status == 401:
                steps.append(
                    StepResult(
                        name="auth",
                        status=StepStatus.REQUIRES_AUTH,
                        code="store.step.auth_required",
                        hint="store.hint.add_credentials",
                    )
                )
                steps.append(
                    StepResult(name="catalog", status=StepStatus.SKIPPED, code="store.step.skipped")
                )
                return steps
            if raw_status == 403:
                steps.append(
                    StepResult(
                        name="auth",
                        status=StepStatus.FAILED,
                        code="store.step.auth_failed",
                        params={"status": raw_status},
                        hint="store.hint.add_credentials",
                        error=f"HTTP {raw_status}",
                    )
                )
                steps.append(
                    StepResult(name="catalog", status=StepStatus.SKIPPED, code="store.step.skipped")
                )
                return steps
            steps.append(StepResult(name="auth", status=StepStatus.OK, code="store.step.auth_ok"))

        # 4. Каталог читается.
        try:
            catalog_response = await self._request(
                "GET",
                f"{self._base_url}/v2/_catalog",
                params={"n": "1"},
                scope="registry:catalog:*",
            )
        except CodeError as error:
            is_auth = error.body.code == "store.unauthorized"
            steps.append(
                StepResult(
                    name="catalog",
                    status=StepStatus.FAILED,
                    code="store.step.catalog_failed",
                    hint="store.hint.check_credentials" if is_auth else "store.hint.check_proxy",
                    error=_limit_text(error.body.technical),
                )
            )
            return steps
        catalog_status = catalog_response.status_code
        if catalog_status == 200:
            valid = False
            with suppress(ValueError, TypeError):
                payload: Any = catalog_response.json()
                valid = isinstance(payload, Mapping) and isinstance(
                    cast(Mapping[str, Any], payload).get("repositories"), list
                )
            if valid:
                steps.append(
                    StepResult(name="catalog", status=StepStatus.OK, code="store.step.catalog_ok"),
                )
            else:
                steps.append(
                    StepResult(
                        name="catalog",
                        status=StepStatus.FAILED,
                        code="store.step.catalog_failed",
                        error="invalid catalog response",
                    )
                )
            return steps
        if catalog_status in (401, 403):
            if self._basic_auth is None and catalog_status == 401:
                steps.append(
                    StepResult(
                        name="catalog",
                        status=StepStatus.REQUIRES_AUTH,
                        code="store.step.auth_required",
                        hint="store.hint.add_credentials",
                    )
                )
            else:
                steps.append(
                    StepResult(
                        name="catalog",
                        status=StepStatus.FAILED,
                        code="store.step.catalog_failed",
                        params={"status": catalog_status},
                        hint="store.hint.check_credentials",
                        error=f"HTTP {catalog_status}",
                    )
                )
            return steps
        if catalog_status in _CHANNEL_STATUSES:
            steps.append(
                StepResult(
                    name="catalog",
                    status=StepStatus.FAILED,
                    code="store.step.channel_failed",
                    params={"status": catalog_status},
                    hint="store.hint.check_proxy",
                    error=f"HTTP {catalog_status}",
                )
            )
            return steps
        steps.append(
            StepResult(
                name="catalog",
                status=StepStatus.FAILED,
                code="store.step.catalog_failed",
                params={"status": catalog_status},
                hint="store.hint.check_endpoint_network" if catalog_status in (404, 405) else None,
                error=f"HTTP {catalog_status}",
            )
        )
        return steps

    # --- каталог ------------------------------------------------------------

    async def _get_json_object(
        self,
        url: str,
        *,
        params: Mapping[str, str] | None = None,
        headers: Mapping[str, str] | None = None,
        scope: str | None = None,
        operation: str,
        failure_code: str = "store.catalog_failed",
    ) -> tuple[httpx.Response, dict[str, Any], str]:
        response = await self._request(
            "GET",
            url,
            params=params,
            headers=headers,
            scope=scope,
        )
        if response.status_code != 200:
            raise self._error_for_response(
                response,
                operation=operation,
                failure_code=failure_code,
            )
        try:
            payload: Any = response.json()
        except ValueError as error:
            raise CodeError(
                ErrorBody(
                    code=failure_code,
                    params={"operation": operation},
                    technical=self._scrub(f"invalid JSON in {operation} response"),
                )
            ) from error
        if not isinstance(payload, Mapping):
            raise CodeError(
                ErrorBody(
                    code=failure_code,
                    params={"operation": operation},
                    technical=self._scrub(f"{operation} response is not an object"),
                )
            )
        current_url = str(response.url) if response.request is not None else url
        return response, dict(cast(Mapping[str, Any], payload)), current_url

    async def _catalog_repositories(
        self,
        namespace: str | None,
        *,
        is_cancelled: Callable[[], bool] | None = None,
    ) -> list[str]:
        ns_value = self._namespace if namespace is None else namespace
        prefix = f"{ns_value.strip('/')}/" if ns_value.strip("/") else ""
        url = self._v2_url("_catalog")
        params: dict[str, str] | None = {"n": str(self._page_size)}
        repositories: list[str] = []
        seen: set[str] = set()
        while True:
            _ensure_not_cancelled(is_cancelled)
            if url in seen:
                break
            seen.add(url)
            response, payload, current_url = await self._get_json_object(
                url,
                params=params,
                scope="registry:catalog:*",
                operation="catalog",
            )
            raw = payload.get("repositories")
            if not isinstance(raw, list) or any(not isinstance(item, str) for item in raw):
                raise CodeError(
                    ErrorBody(
                        code="store.catalog_failed",
                        params={"operation": "catalog"},
                        technical="invalid catalog response",
                    )
                )
            for item in cast(list[str], raw):
                if prefix and not item.startswith(prefix):
                    continue
                repositories.append(item)
            next_url = parse_link_next(_response_link(response), current_url)
            if not next_url:
                break
            url = next_url
            params = None
        return repositories

    async def _tags_for_repository(
        self,
        repo: str,
        *,
        is_cancelled: Callable[[], bool] | None = None,
    ) -> list[str]:
        repo_path = quote(repo, safe="/")
        url = self._v2_url(f"{repo_path}/tags/list")
        params: dict[str, str] | None = {"n": str(self._page_size)}
        tags: list[str] = []
        seen: set[str] = set()
        while True:
            _ensure_not_cancelled(is_cancelled)
            if url in seen:
                break
            seen.add(url)
            response, payload, current_url = await self._get_json_object(
                url,
                params=params,
                scope=f"repository:{repo}:pull",
                operation="tags",
            )
            raw = payload.get("tags")
            if raw is None:
                raw = []
            if not isinstance(raw, list) or any(not isinstance(item, str) for item in raw):
                raise CodeError(
                    ErrorBody(
                        code="store.catalog_failed",
                        params={"operation": "tags", "repository": repo},
                        technical="invalid tags response",
                    )
                )
            tags.extend(cast(list[str], raw))
            next_url = parse_link_next(_response_link(response), current_url)
            if not next_url:
                break
            url = next_url
            params = None
        return tags

    async def _fetch_manifest_for_catalog(
        self,
        repo: str,
        tag: str,
    ) -> tuple[str, BlobDescriptor] | None:
        url = self._v2_url(
            f"{quote(repo, safe='/')}/manifests/{quote(tag, safe='')}",
        )
        response = await self._request(
            "GET",
            url,
            headers={"Accept": MANIFEST_ACCEPT},
            scope=f"repository:{repo}:pull",
        )
        if response.status_code == 404:
            return None
        if response.status_code != 200:
            raise self._error_for_response(
                response,
                operation="manifest",
                failure_code="store.catalog_failed",
            )
        raw = response.content
        header_digest = response.headers.get("Docker-Content-Digest")
        digest = (
            header_digest.strip().lower()
            if header_digest and header_digest.strip()
            else digest_bytes(raw)
        )
        try:
            _, config, _ = parse_image_manifest(raw)
        except OciLayoutError as error:
            raise CodeError(
                ErrorBody(
                    code="store.catalog_failed",
                    params={"operation": "manifest", "repository": repo},
                    technical=error.reason,
                )
            ) from error
        return digest, config

    async def _fetch_config_for_catalog(
        self,
        repo: str,
        descriptor: BlobDescriptor,
    ) -> dict[str, Any]:
        url = self._v2_url(
            f"{quote(repo, safe='/')}/blobs/{quote(descriptor.digest, safe=':')}",
        )
        response = await self._request(
            "GET",
            url,
            scope=f"repository:{repo}:pull",
        )
        if response.status_code != 200:
            raise self._error_for_response(
                response,
                operation="config",
                failure_code="store.catalog_failed",
                not_found=True,
            )
        raw = response.content
        actual = digest_bytes(raw)
        if actual != descriptor.digest:
            raise CodeError(
                ErrorBody(
                    code="store.digest_mismatch",
                    params={"expected": descriptor.digest, "actual": actual},
                    technical=self._scrub("config blob digest mismatch"),
                )
            )
        try:
            payload: Any = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise CodeError(
                ErrorBody(
                    code="store.catalog_failed",
                    params={"operation": "config", "repository": repo},
                    technical="config is not valid JSON",
                )
            ) from error
        if not isinstance(payload, Mapping):
            raise CodeError(
                ErrorBody(
                    code="store.catalog_failed",
                    params={"operation": "config", "repository": repo},
                    technical="config is not a JSON object",
                )
            )
        return dict(cast(Mapping[str, Any], payload))

    async def list_releases(
        self,
        namespace: str | None = None,
        *,
        is_cancelled: Callable[[], bool] | None = None,
        on_progress: Callable[[int, int | None], None] | None = None,
    ) -> list[ReleaseInfo]:
        """Каталог выпусков реестра (FR-REG-05): `_catalog`, `tags/list`, манифест, конфиг.

        Репозитории фильтруются по префиксу `<namespace>/` (пустой namespace —
        все). Для каждого тега читается манифест и конфигурация; выпуски без
        подписей паспорта (`io.sbx-studio.image` и `io.sbx-studio.version`)
        пропускаются. `size` берётся из подписи паспорта, если она есть, иначе
        `None` (реестр размеров образа не отдаёт). Пустой каталог — пустой список.
        `is_cancelled` проверяется между страницами каталога и тегов, между
        репозиториями и тегами; отмена поднимает `store.transfer_cancelled`.
        `on_progress` вызывается после каждого обработанного репозитория
        числом прочитанных и общим числом репозиториев (если известно, иначе `None`).
        """
        repositories = await self._catalog_repositories(namespace, is_cancelled=is_cancelled)
        total = len(repositories)
        config_cache: dict[tuple[str, str], dict[str, Any]] = {}
        releases: list[ReleaseInfo] = []
        for index, repo in enumerate(repositories, start=1):
            _ensure_not_cancelled(is_cancelled)
            tags = await self._tags_for_repository(repo, is_cancelled=is_cancelled)
            for tag in tags:
                _ensure_not_cancelled(is_cancelled)
                fetched = await self._fetch_manifest_for_catalog(repo, tag)
                if fetched is None:
                    continue
                digest, config_descriptor = fetched
                cache_key = (repo, config_descriptor.digest)
                config_data = config_cache.get(cache_key)
                if config_data is None:
                    config_data = await self._fetch_config_for_catalog(repo, config_descriptor)
                    config_cache[cache_key] = config_data
                labels = config_labels(config_data)
                try:
                    passport = passport_from_labels(labels)
                except ValueError:
                    passport = None
                if passport is None:
                    continue
                created_at = passport.created_at
                if not created_at:
                    raw_created = config_data.get("created")
                    created_at = raw_created if isinstance(raw_created, str) else None
                releases.append(
                    ReleaseInfo(
                        image=passport.image,
                        version=passport.version,
                        title=passport.title,
                        tag=tag,
                        digest=digest,
                        repository=repo,
                        size=passport.size,
                        created_at=created_at,
                        passport=passport,
                    )
                )
            if on_progress is not None:
                on_progress(index, total)
        releases.sort(
            key=lambda item: (item.repository, item.tag, item.image, item.version, item.digest),
        )
        return releases

    # --- профиль компании ---------------------------------------------------

    async def fetch_company_profile(
        self,
        namespace: str | None = None,
    ) -> CompanyProfileArtifact | None:
        """Читает артефакт профиля компании из `<namespace>/sbx-studio-company-profile:latest`.

        Артефакт — обычный OCI/Docker-манифест образа (5.12): конфигурация с
        меткой роли `company-profile` и один слой
        `application/vnd.sbx-studio.company-profile.v1+yaml` с текстом YAML.
        Нет репозитория или тега (404) — `None`; ошибка входа — существующая
        `store.unauthorized`; не тот манифест, метка роли или слой —
        `company.profile_invalid`.
        """
        repo = self._repo_for(COMPANY_PROFILE_IMAGE, namespace)
        url = self._v2_url(
            f"{quote(repo, safe='/')}/manifests/{quote(COMPANY_PROFILE_TAG, safe='')}",
        )
        scope = f"repository:{repo}:pull"
        response = await self._request(
            "GET",
            url,
            headers={"Accept": MANIFEST_ACCEPT},
            scope=scope,
        )
        if response.status_code == 404:
            return None
        if response.status_code != 200:
            raise self._error_for_response(
                response,
                operation="company profile manifest",
                failure_code="store.catalog_failed",
            )
        raw = response.content
        header_digest = response.headers.get("Docker-Content-Digest")
        digest = (
            header_digest.strip().lower()
            if header_digest and header_digest.strip()
            else digest_bytes(raw)
        )
        try:
            manifest_data, config_descriptor, layers = parse_image_manifest(raw)
        except OciLayoutError as error:
            raise _company_profile_invalid(
                f"company profile manifest is invalid: {error.reason}"
            ) from error
        if manifest_data.get("schemaVersion") != 2:
            raise _company_profile_invalid("company profile manifest schemaVersion must be 2")
        media_type = manifest_data.get("mediaType")
        if media_type not in (None, OCI_MANIFEST_MEDIA_TYPE, DOCKER_MANIFEST_MEDIA_TYPE):
            raise _company_profile_invalid(
                f"unsupported company profile manifest mediaType: {media_type}"
            )
        if len(layers) != 1 or layers[0].media_type != COMPANY_PROFILE_LAYER_MEDIA_TYPE:
            raise _company_profile_invalid(
                "company profile artifact must contain one profile layer"
            )
        try:
            config_data = await self._fetch_config_for_catalog(repo, config_descriptor)
        except CodeError as error:
            if error.body.code in ("store.release_not_found", "store.catalog_failed"):
                raise _company_profile_invalid(
                    f"company profile config is unreadable: {error.body.technical}"
                ) from error
            raise
        labels = config_labels(config_data)
        if labels.get(COMPANY_PROFILE_ROLE_LABEL) != COMPANY_PROFILE_ROLE:
            raise _company_profile_invalid(
                f"company profile config has no {COMPANY_PROFILE_ROLE_LABEL}="
                f"{COMPANY_PROFILE_ROLE} label"
            )
        try:
            blob = await self._download_blob_bytes(
                repo,
                layers[0],
                scope=scope,
                is_cancelled=None,
            )
        except CodeError as error:
            if error.body.code == "store.release_not_found":
                raise _company_profile_invalid("company profile layer is missing") from error
            raise
        try:
            text = blob.decode("utf-8")
        except UnicodeDecodeError as error:
            raise _company_profile_invalid("company profile layer is not UTF-8 text") from error
        return CompanyProfileArtifact(digest=digest, text=text, labels=labels)

    # --- наличие тега и digest ----------------------------------------------

    async def get_manifest_digest(
        self,
        image: str,
        version: str,
        *,
        namespace: str | None = None,
    ) -> str | None:
        """Digest манифеста тега через HEAD; `None`, если тега нет (404)."""
        repo = self._repo_for(image, namespace)
        tag = version.strip()
        if not tag:
            raise ValueError("version is empty")
        url = self._v2_url(
            f"{quote(repo, safe='/')}/manifests/{quote(tag, safe='')}",
        )
        scope = f"repository:{repo}:pull"
        response = await self._request(
            "HEAD",
            url,
            headers={"Accept": MANIFEST_ACCEPT},
            scope=scope,
        )
        if response.status_code == 404:
            return None
        if response.status_code != 200:
            raise self._error_for_response(
                response,
                operation="manifest head",
                failure_code="store.transfer_failed",
            )
        digest = response.headers.get("Docker-Content-Digest")
        if digest and digest.strip():
            return str(digest.strip())
        fallback = await self._request(
            "GET",
            url,
            headers={"Accept": MANIFEST_ACCEPT},
            scope=scope,
        )
        if fallback.status_code == 404:
            return None
        if fallback.status_code != 200:
            raise self._error_for_response(
                fallback,
                operation="manifest get",
                failure_code="store.transfer_failed",
            )
        return digest_bytes(fallback.content)

    async def tag_exists(
        self,
        image: str,
        version: str,
        *,
        namespace: str | None = None,
    ) -> bool:
        """Есть ли тег в реестре (HEAD манифеста); перезапись решает вызывающий."""
        repo = self._repo_for(image, namespace)
        tag = version.strip()
        if not tag:
            raise ValueError("version is empty")
        url = self._v2_url(
            f"{quote(repo, safe='/')}/manifests/{quote(tag, safe='')}",
        )
        response = await self._request(
            "HEAD",
            url,
            headers={"Accept": MANIFEST_ACCEPT},
            scope=f"repository:{repo}:pull",
        )
        if response.status_code == 200:
            return True
        if response.status_code == 404:
            return False
        raise self._error_for_response(
            response,
            operation="manifest head",
            failure_code="store.transfer_failed",
        )

    # --- публикация ---------------------------------------------------------

    async def _verify_layout_blob(
        self,
        layout: OciLayout,
        descriptor: BlobDescriptor,
        *,
        is_cancelled: Callable[[], bool] | None,
    ) -> None:
        try:
            handle = layout.open_blob(descriptor.digest)
        except OciLayoutError as error:
            raise _layout_code_error(error) from error
        hasher = hashlib.sha256()
        total = 0
        try:
            while True:
                _ensure_not_cancelled(is_cancelled)
                chunk = await asyncio.to_thread(handle.read, _HASH_CHUNK_SIZE)
                if not chunk:
                    break
                hasher.update(chunk)
                total += len(chunk)
        finally:
            with suppress(Exception):
                handle.close()
        actual = f"sha256:{hasher.hexdigest()}"
        if actual != descriptor.digest:
            raise CodeError(
                ErrorBody(
                    code="store.digest_mismatch",
                    params={"expected": descriptor.digest, "actual": actual},
                    technical=self._scrub("local blob digest mismatch before upload"),
                )
            )
        if total != descriptor.size:
            raise CodeError(
                ErrorBody(
                    code="store.digest_mismatch",
                    params={"expected": descriptor.digest, "actual": actual},
                    technical=self._scrub("local blob size mismatch before upload"),
                )
            )

    async def _upload_blob_chunks(
        self,
        layout: OciLayout,
        descriptor: BlobDescriptor,
        upload_url: str,
        *,
        scope: str,
        chunk_size: int,
        is_cancelled: Callable[[], bool] | None,
        on_progress: Callable[[int], None],
        data: bytes | None = None,
    ) -> str:
        handle: BinaryIO | None = None
        if data is None:
            try:
                handle = layout.open_blob(descriptor.digest)
            except OciLayoutError as error:
                raise _layout_code_error(error) from error
        current_url = upload_url
        offset = 0
        try:
            while offset < descriptor.size:
                _ensure_not_cancelled(is_cancelled)
                if data is not None:
                    chunk = data[offset : offset + chunk_size]
                else:
                    assert handle is not None
                    chunk = await asyncio.to_thread(handle.read, chunk_size)
                if not chunk:
                    break
                if offset + len(chunk) > descriptor.size:
                    raise CodeError(
                        ErrorBody(
                            code="store.digest_mismatch",
                            params={"expected": descriptor.digest},
                            technical=self._scrub("local blob is longer than manifest descriptor"),
                        )
                    )
                end = offset + len(chunk) - 1
                response = await self._request(
                    "PATCH",
                    current_url,
                    content=chunk,
                    headers={
                        "Content-Type": "application/octet-stream",
                        "Content-Range": f"{offset}-{end}",
                    },
                    scope=scope,
                )
                if response.status_code in (405, 501):
                    raise _PatchUnsupported(
                        self._error_for_response(
                            response,
                            operation="blob upload",
                            failure_code="store.transfer_failed",
                        )
                    )
                if response.status_code != 202:
                    raise self._error_for_response(
                        response,
                        operation="blob upload",
                        failure_code="store.transfer_failed",
                    )
                location = response.headers.get("Location")
                if location:
                    current_url = self._resolve_location(location)
                offset += len(chunk)
                on_progress(offset)
            if offset != descriptor.size:
                raise CodeError(
                    ErrorBody(
                        code="store.digest_mismatch",
                        params={"expected": descriptor.digest},
                        technical=self._scrub("local blob is shorter than manifest descriptor"),
                    )
                )
        finally:
            if handle is not None:
                with suppress(Exception):
                    handle.close()
        return current_url

    async def _upload_blob_monolithic(
        self,
        layout: OciLayout,
        descriptor: BlobDescriptor,
        repo_url: str,
        *,
        scope: str,
        is_cancelled: Callable[[], bool] | None,
        on_progress: Callable[[int], None],
        data: bytes | None = None,
    ) -> None:
        """Однократная загрузка блоба: ``POST …/blobs/uploads/?digest=…`` с телом.

        Запасной путь OCI Distribution для реестров, отклоняющих PATCH (405/501).
        """
        _ensure_not_cancelled(is_cancelled)
        if data is None:
            try:
                content = layout.read_blob(descriptor.digest)
            except OciLayoutError as error:
                raise _layout_code_error(error) from error
        else:
            content = data
        url = _append_query_param(f"{repo_url}/blobs/uploads/", "digest", descriptor.digest)
        response = await self._request(
            "POST",
            url,
            content=content,
            headers={"Content-Type": "application/octet-stream"},
            scope=scope,
        )
        if response.status_code != 201:
            raise self._error_for_response(
                response,
                operation="blob upload",
                failure_code="store.transfer_failed",
            )
        on_progress(len(content))

    async def publish(
        self,
        layout_tar_path: Path | str,
        image: str,
        version: str,
        *,
        namespace: str | None = None,
        progress: Callable[[int, int | None], None] | None = None,
        is_cancelled: Callable[[], bool] | None = None,
        chunk_size: int | None = None,
        passport: ReleasePassport | None = None,
    ) -> PublishResult:
        """Публикует OCI-layout тар в `<namespace>/<image>:<version>`.

        Блобы: `HEAD` (200 — скип), `POST /blobs/uploads/`, `PATCH` чанками с
        `Content-Range`, финальный `PUT` с `digest=…`; затем `PUT` манифеста с
        `Content-Type` манифеста. Digest каждого блоба проверяется до отправки;
        при обрыве повторный вызов пропускает уже загруженные блобы по HEAD.
        После `PUT` манифеста `Docker-Content-Digest` (если есть) сверяется с
        локальным digest. `progress(done, total)` — суммарно по байтам не чаще
        ~10 раз/с; `is_cancelled` между чанками поднимает `store.transfer_cancelled`.
        `passport` (необязательно) добавляет подписи `io.sbx-studio.*` в
        конфигурацию образа: метки сливаются с существующими, digest
        конфигурации и манифеста пересчитываются, загружается новый
        config-блоб, возвращаемый digest — digest нового манифеста.
        """
        repo = self._repo_for(image, namespace)
        tag = version.strip()
        if not tag:
            raise ValueError("version is empty")
        blob_chunk = self._chunk_size if chunk_size is None else chunk_size
        if blob_chunk <= 0:
            raise ValueError("chunk_size must be positive")
        _ensure_not_cancelled(is_cancelled)
        try:
            layout = await asyncio.to_thread(OciLayout, layout_tar_path)
        except OciLayoutError as error:
            raise _layout_code_error(error) from error
        try:
            manifest_bytes = layout.manifest_bytes
            manifest_digest = layout.manifest_digest
            manifest_media_type = layout.manifest_media_type or OCI_MANIFEST_MEDIA_TYPE
            config_overrides: dict[str, bytes] = {}
            try:
                if passport is not None:
                    manifest_bytes, manifest_digest, config_overrides = _manifest_with_passport(
                        layout, passport
                    )
                _manifest_data, config_descriptor, layer_descriptors = parse_image_manifest(
                    manifest_bytes
                )
                unique = unique_blob_descriptors(config_descriptor, layer_descriptors)
            except OciLayoutError as error:
                raise _layout_code_error(error) from error
            manifest_size = len(manifest_bytes)
            total = manifest_size + sum(item.size for item in unique)
            reporter = _ProgressReporter(progress, total)
            reporter.update(0, force=True)
            scope = f"repository:{repo}:pull,push"
            repo_url = self._v2_url(quote(repo, safe="/"))
            uploaded = 0
            skipped = 0
            done = 0
            for descriptor in unique:
                _ensure_not_cancelled(is_cancelled)
                blob_url = f"{repo_url}/blobs/{quote(descriptor.digest, safe=':')}"
                head = await self._request("HEAD", blob_url, scope=scope)
                if head.status_code == 200:
                    skipped += 1
                    done += descriptor.size
                    reporter.update(done)
                    continue
                if head.status_code != 404:
                    raise self._error_for_response(
                        head,
                        operation="blob check",
                        failure_code="store.transfer_failed",
                    )
                override = config_overrides.get(descriptor.digest)
                if override is None:
                    await self._verify_layout_blob(layout, descriptor, is_cancelled=is_cancelled)
                else:
                    actual = digest_bytes(override)
                    if actual != descriptor.digest or len(override) != descriptor.size:
                        raise CodeError(
                            ErrorBody(
                                code="store.digest_mismatch",
                                params={"expected": descriptor.digest, "actual": actual},
                                technical=self._scrub("local config digest mismatch before upload"),
                            )
                        )
                post = await self._request(
                    "POST",
                    f"{repo_url}/blobs/uploads/",
                    content=b"",
                    scope=scope,
                )
                if post.status_code != 202:
                    raise self._error_for_response(
                        post,
                        operation="blob upload start",
                        failure_code="store.transfer_failed",
                    )
                location = post.headers.get("Location")
                if not location:
                    raise CodeError(
                        ErrorBody(
                            code="store.transfer_failed",
                            params={"operation": "blob upload", "digest": descriptor.digest},
                            technical=self._scrub("upload location is missing"),
                        )
                    )
                upload_url = self._resolve_location(location)

                def report_chunk(offset: int, base: int = done) -> None:
                    reporter.update(base + offset)

                try:
                    final_location = await self._upload_blob_chunks(
                        layout,
                        descriptor,
                        upload_url,
                        scope=scope,
                        chunk_size=blob_chunk,
                        is_cancelled=is_cancelled,
                        on_progress=report_chunk,
                        data=override,
                    )
                except _PatchUnsupported as unsupported:
                    try:
                        await self._upload_blob_monolithic(
                            layout,
                            descriptor,
                            repo_url,
                            scope=scope,
                            is_cancelled=is_cancelled,
                            on_progress=report_chunk,
                            data=override,
                        )
                    except CodeError as fallback_error:
                        if fallback_error.body.code == "store.transfer_cancelled":
                            raise
                        raise unsupported.error from fallback_error
                    uploaded += 1
                    done += descriptor.size
                    reporter.update(done)
                    continue
                _ensure_not_cancelled(is_cancelled)
                final_url = _append_query_param(final_location, "digest", descriptor.digest)
                finish = await self._request(
                    "PUT",
                    final_url,
                    content=b"",
                    scope=scope,
                )
                if finish.status_code != 201:
                    raise self._error_for_response(
                        finish,
                        operation="blob upload finish",
                        failure_code="store.transfer_failed",
                    )
                uploaded += 1
                done += descriptor.size
                reporter.update(done)
            _ensure_not_cancelled(is_cancelled)
            manifest_url = f"{repo_url}/manifests/{quote(tag, safe='')}"
            put_manifest = await self._request(
                "PUT",
                manifest_url,
                content=manifest_bytes,
                headers={"Content-Type": manifest_media_type},
                scope=scope,
            )
            if put_manifest.status_code != 201:
                raise self._error_for_response(
                    put_manifest,
                    operation="manifest upload",
                    failure_code="store.transfer_failed",
                )
            header_digest = put_manifest.headers.get("Docker-Content-Digest")
            if header_digest and header_digest.strip():
                declared = header_digest.strip().lower()
                if declared != manifest_digest:
                    raise CodeError(
                        ErrorBody(
                            code="store.digest_mismatch",
                            params={
                                "expected": manifest_digest,
                                "actual": declared,
                                "manifestSent": True,
                            },
                            technical=self._scrub("manifest digest mismatch after upload"),
                        )
                    )
            reporter.update(total, force=True)
            return PublishResult(
                image=image,
                version=version,
                tag=tag,
                repository=repo,
                digest=manifest_digest,
                size=total,
                url=self._reference_url(repo, tag),
                manifest_media_type=manifest_media_type,
                uploaded_blobs=uploaded,
                skipped_blobs=skipped,
            )
        finally:
            layout.close()

    # --- скачивание ---------------------------------------------------------

    async def _download_blob_bytes(
        self,
        repo: str,
        descriptor: BlobDescriptor,
        *,
        scope: str,
        is_cancelled: Callable[[], bool] | None,
    ) -> bytes:
        _ensure_not_cancelled(is_cancelled)
        blob_url = self._v2_url(
            f"{quote(repo, safe='/')}/blobs/{quote(descriptor.digest, safe=':')}",
        )
        response = await self._request("GET", blob_url, scope=scope)
        if response.status_code != 200:
            raise self._error_for_response(
                response,
                operation="config blob fetch",
                failure_code="store.transfer_failed",
                not_found=True,
            )
        raw = response.content
        actual = digest_bytes(raw)
        if actual != descriptor.digest or len(raw) != descriptor.size:
            raise CodeError(
                ErrorBody(
                    code="store.digest_mismatch",
                    params={"expected": descriptor.digest, "actual": actual},
                    technical=self._scrub("config blob digest or size mismatch"),
                )
            )
        return raw

    async def _stream_blob_into_tar(
        self,
        writer: OciTarWriter,
        repo: str,
        descriptor: BlobDescriptor,
        *,
        scope: str,
        reporter: _ProgressReporter,
        base_done: int,
        is_cancelled: Callable[[], bool] | None,
    ) -> None:
        _ensure_not_cancelled(is_cancelled)
        blob_url = self._v2_url(
            f"{quote(repo, safe='/')}/blobs/{quote(descriptor.digest, safe=':')}",
        )
        async with self._open_stream(
            "GET",
            blob_url,
            scope=scope,
            operation="blob fetch",
        ) as response:
            writer.begin_file(blob_member_name(descriptor.digest), descriptor.size)
            hasher = hashlib.sha256()
            count = 0
            try:
                async for chunk in response.aiter_bytes(self._chunk_size):
                    _ensure_not_cancelled(is_cancelled)
                    hasher.update(chunk)
                    count += len(chunk)
                    if count > descriptor.size:
                        raise CodeError(
                            ErrorBody(
                                code="store.digest_mismatch",
                                params={"expected": descriptor.digest},
                                technical=self._scrub(
                                    "blob is larger than manifest descriptor",
                                ),
                            )
                        )
                    writer.write(chunk)
                    reporter.update(base_done + count)
                if count != descriptor.size:
                    raise CodeError(
                        ErrorBody(
                            code="store.digest_mismatch",
                            params={"expected": descriptor.digest},
                            technical=self._scrub(
                                "blob size does not match manifest descriptor",
                            ),
                        )
                    )
                writer.end_file()
            except (httpx.RequestError, OSError) as error:
                raise self._transport_error(error, operation="blob fetch") from error
        actual = f"sha256:{hasher.hexdigest()}"
        if actual != descriptor.digest:
            raise CodeError(
                ErrorBody(
                    code="store.digest_mismatch",
                    params={"expected": descriptor.digest, "actual": actual},
                    technical=self._scrub("blob digest mismatch"),
                )
            )

    async def fetch(
        self,
        image: str,
        version: str,
        dest_tar_path: Path | str,
        *,
        namespace: str | None = None,
        progress: Callable[[int, int | None], None] | None = None,
        is_cancelled: Callable[[], bool] | None = None,
    ) -> FetchResult:
        """Скачивает выпуск и собирает OCI-layout тар в `dest_tar_path`.

        Манифест, конфигурация и слои качаются с проверкой sha256 каждого
        блоба; tar пишется во временный файл и заменяет цель атомарно
        (`os.replace`). При ошибке или отмене временный файл удаляется. Возврат:
        digest манифеста, суммарный размер содержимого `size`, размер тара
        `tar_size`, паспорт и его метки `io.sbx-studio.*`. Пути в тексты ошибок
        не попадают.
        """
        repo = self._repo_for(image, namespace)
        tag = version.strip()
        if not tag:
            raise ValueError("version is empty")
        _ensure_not_cancelled(is_cancelled)
        scope = f"repository:{repo}:pull"
        repo_url = self._v2_url(quote(repo, safe="/"))
        manifest_url = f"{repo_url}/manifests/{quote(tag, safe='')}"
        reporter = _ProgressReporter(progress, None)
        reporter.update(0, force=True)
        manifest_response = await self._request(
            "GET",
            manifest_url,
            headers={"Accept": MANIFEST_ACCEPT},
            scope=scope,
        )
        if manifest_response.status_code == 404:
            raise CodeError(
                ErrorBody(
                    code="store.release_not_found",
                    params={"image": image, "version": version, "status": 404},
                    technical=self._scrub(f"manifest {tag} not found"),
                )
            )
        if manifest_response.status_code != 200:
            raise self._error_for_response(
                manifest_response,
                operation="manifest fetch",
                failure_code="store.transfer_failed",
            )
        _ensure_not_cancelled(is_cancelled)
        manifest_bytes = manifest_response.content
        computed_digest = digest_bytes(manifest_bytes)
        header_digest = manifest_response.headers.get("Docker-Content-Digest")
        if header_digest and header_digest.strip():
            declared = header_digest.strip().lower()
            if declared != computed_digest:
                raise CodeError(
                    ErrorBody(
                        code="store.digest_mismatch",
                        params={"expected": declared, "actual": computed_digest},
                        technical=self._scrub("manifest digest mismatch"),
                    )
                )
            manifest_digest = declared
        else:
            manifest_digest = computed_digest
        try:
            manifest_data, config, layers = parse_image_manifest(manifest_bytes)
        except OciLayoutError as error:
            raise CodeError(
                ErrorBody(
                    code="store.invalid_layout",
                    params={"operation": "manifest"},
                    technical=error.reason,
                )
            ) from error
        declared_media = manifest_data.get("mediaType")
        content_type = manifest_response.headers.get("Content-Type", "").split(";", 1)[0].strip()
        if isinstance(declared_media, str) and declared_media:
            manifest_media_type = declared_media
        elif content_type:
            manifest_media_type = content_type
        else:
            manifest_media_type = OCI_MANIFEST_MEDIA_TYPE
        unique = unique_blob_descriptors(config, layers)
        total = len(manifest_bytes) + sum(item.size for item in unique)
        reporter.set_total(total)
        done = len(manifest_bytes)
        reporter.update(done, force=True)
        config_bytes = await self._download_blob_bytes(
            repo,
            config,
            scope=scope,
            is_cancelled=is_cancelled,
        )
        _ensure_not_cancelled(is_cancelled)
        try:
            config_payload: Any = json.loads(config_bytes.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise CodeError(
                ErrorBody(
                    code="store.invalid_layout",
                    params={"operation": "config"},
                    technical="config is not valid JSON",
                )
            ) from error
        if not isinstance(config_payload, Mapping):
            raise CodeError(
                ErrorBody(
                    code="store.invalid_layout",
                    params={"operation": "config"},
                    technical="config is not a JSON object",
                )
            )
        config_data = dict(cast(Mapping[str, Any], config_payload))
        try:
            passport = passport_from_config(config_data)
        except ValueError:
            passport = None
        labels = {
            key: value
            for key, value in config_labels(config_data).items()
            if key.startswith(PASSPORT_LABEL_PREFIX)
        }
        done += len(config_bytes)
        reporter.update(done)

        destination = Path(dest_tar_path)
        temp_path: Path | None = None
        stream: BinaryIO | None = None
        try:
            try:
                destination.parent.mkdir(parents=True, exist_ok=True)
                fd, temp_name = tempfile.mkstemp(
                    prefix=f"{destination.name}.",
                    suffix=".part",
                    dir=destination.parent,
                )
                temp_path = Path(temp_name)
                stream = os.fdopen(fd, "wb")
            except OSError as error:
                raise CodeError(
                    ErrorBody(
                        code="store.transfer_failed",
                        params={"operation": "fetch"},
                        technical=self._scrub(
                            f"cannot create destination temp file: {type(error).__name__}",
                        ),
                    )
                ) from error
            writer = OciTarWriter(stream)
            writer.add_dir("blobs")
            writer.add_dir("blobs/sha256")
            writer.add_bytes(blob_member_name(manifest_digest), manifest_bytes)
            writer.add_bytes(blob_member_name(config.digest), config_bytes)
            written = {manifest_digest, config.digest}
            for descriptor in unique:
                if descriptor.digest in written:
                    continue
                await self._stream_blob_into_tar(
                    writer,
                    repo,
                    descriptor,
                    scope=scope,
                    reporter=reporter,
                    base_done=done,
                    is_cancelled=is_cancelled,
                )
                done += descriptor.size
                written.add(descriptor.digest)
            _ensure_not_cancelled(is_cancelled)
            write_layout_trailer(
                writer,
                manifest_digest=manifest_digest,
                manifest_bytes=manifest_bytes,
                manifest_media_type=manifest_media_type,
                config=config,
                layers=layers,
                image=image,
                version=version,
            )
            writer.finish()
            _ensure_not_cancelled(is_cancelled)
            try:
                stream.flush()
                os.fsync(stream.fileno())
                stream.close()
                stream = None
                os.replace(temp_path, destination)
                temp_path = None
            except OSError as error:
                raise CodeError(
                    ErrorBody(
                        code="store.transfer_failed",
                        params={"operation": "fetch"},
                        technical=self._scrub(
                            f"cannot finish destination tar: {type(error).__name__}",
                        ),
                    )
                ) from error
        except BaseException:
            if stream is not None:
                with suppress(OSError):
                    stream.close()
            if temp_path is not None:
                with suppress(OSError):
                    temp_path.unlink(missing_ok=True)
            raise
        reporter.update(total, force=True)
        try:
            tar_size = destination.stat().st_size
        except OSError as error:
            raise CodeError(
                ErrorBody(
                    code="store.transfer_failed",
                    params={"operation": "fetch"},
                    technical=self._scrub(
                        f"cannot read destination tar: {type(error).__name__}",
                    ),
                )
            ) from error
        return FetchResult(
            image=image,
            version=version,
            tag=tag,
            repository=repo,
            digest=manifest_digest,
            size=total,
            tar_size=tar_size,
            passport=passport,
            labels=labels,
        )


def _company_profile_invalid(technical: str) -> CodeError:
    return CodeError(ErrorBody(code="company.profile_invalid", technical=technical))


#: Псевдоним имени класса для кода, использующего термин «хранилище».
OciStoreClient = OciRegistryClient

__all__ = [
    "COMPANY_PROFILE_IMAGE",
    "COMPANY_PROFILE_LAYER_MEDIA_TYPE",
    "COMPANY_PROFILE_ROLE",
    "COMPANY_PROFILE_ROLE_LABEL",
    "COMPANY_PROFILE_TAG",
    "CompanyProfileArtifact",
    "FetchResult",
    "OciRegistryClient",
    "OciStoreClient",
    "PublishResult",
    "ReleaseInfo",
    "ReleasePassport",
    "StepResult",
    "StepStatus",
    "parse_link_next",
    "parse_www_authenticate",
    "resolve_host",
]
