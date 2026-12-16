"""Подложки для тестов рендера: мини-каталог, библиотека, кэш и загрузчики.

Мини-каталог собирается через `build_catalog` загрузчика — данные проходят те
же проверки, что и встроенные каталоги. Хеши ассетов x64 соответствуют
содержимому `FAKE_ASSET_CONTENT`: подложка загрузчика кладёт на диск файл,
чья хеш-сумма совпадает с объявленной (проверку ассетов делает и `verify_kit`).
"""

from __future__ import annotations

import hashlib
import tempfile
from pathlib import Path
from typing import Any

from ruamel.yaml import YAML

from sbx_studio.catalogs.loader import build_catalog
from sbx_studio.catalogs.models import Catalog, Release
from sbx_studio.library.models import Image, NetworkGroup, Provider
from sbx_studio.render.ports import (
    AssetProgressCallback,
    AssetRef,
    CertificateSource,
    GroupSource,
    LibraryPort,
    MetadataFetcher,
    ProviderSource,
)
from sbx_studio.shared.models import DownloadProgress
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue

# Содержимое, чьи sha256 равны хешам ассетов x64 в мини-каталоге.
FAKE_ASSET_CONTENT = b"fake-asset-content"
FAKE_ASSET_DIGEST = hashlib.sha256(FAKE_ASSET_CONTENT).hexdigest()
AGENT_ASSET_CONTENT = b"opencode-asset-content"
AGENT_ASSET_DIGEST = hashlib.sha256(AGENT_ASSET_CONTENT).hexdigest()

_FAKE_ARM_DIGEST = "bb" * 32

AGENTS_YAML = f"""\
agents:
  opencode:
    id: opencode
    title: Opencode test
    summary: Test agent with a server on 4096.
    versionKind: release-table
    serverPort: 4096
    baseTemplate:
      image: example/opencode:tag
      digest: sha256:{AGENT_ASSET_DIGEST}
    releases:
      - version: "1.0.0"
        default: true
        assets:
          - id: opencode
            name: opencode-1.0.0-linux-x64.tar.gz
            url: https://example.com/opencode-1.0.0-linux-x64.tar.gz
            digest: {{algorithm: sha256, value: {AGENT_ASSET_DIGEST}}}
            arch: x64
          - id: opencode
            name: opencode-1.0.0-linux-arm64.tar.gz
            url: https://example.com/opencode-1.0.0-linux-arm64.tar.gz
            digest: {{algorithm: sha256, value: {AGENT_ASSET_DIGEST}}}
            arch: arm64
      - version: "0.9.0"
        assets:
          - id: opencode
            name: opencode-0.9.0-linux-x64.tar.gz
            url: https://example.com/opencode-0.9.0-linux-x64.tar.gz
            digest: {{algorithm: sha256, value: {_FAKE_ARM_DIGEST}}}
            arch: x64
          - id: opencode
            name: opencode-0.9.0-linux-arm64.tar.gz
            url: https://example.com/opencode-0.9.0-linux-arm64.tar.gz
            digest: {{algorithm: sha256, value: {_FAKE_ARM_DIGEST}}}
            arch: arm64
    recipe:
      dockerfile:
        - user: root
          line: COPY assets/{{asset:opencode}} /tmp/opencode.tgz
        - user: root
          line: RUN echo opencode-{{version}}-{{port}}
        - user: agent
          line: RUN opencode service set port {{port}}
      env: {{}}
      network:
        domains: [opencode.example.com:443]
        ports: [4096]
      checks:
        - id: opencode-version
          command: opencode --version
          expect: "^{{version}}$"
      instructions: "Opencode agent {{version}}."

  shell:
    id: shell
    title: Shell test
    summary: Test agent without a server and versions.
    versionKind: none
    baseTemplate:
      image: example/shell:tag
      digest: sha256:{_FAKE_ARM_DIGEST}
    releases: []
    recipe:
      dockerfile: []
      env: {{}}
      network:
        domains: []
        ports: []
      checks: []
      instructions: ""
"""

TOOLS_YAML = f"""\
tools:
  fake:
    id: fake
    title: Fake
    summary: Test tool with a fixed release.
    versionKind: fixed
    paramsSchema:
      type: object
      properties: {{}}
      additionalProperties: false
    releases:
      - version: "2.0.0"
        default: true
        assets:
          - id: fake
            name: fake-2.0.0-linux-x64.tar.gz
            url: https://example.com/fake-2.0.0-linux-x64.tar.gz
            digest: {{algorithm: sha256, value: {FAKE_ASSET_DIGEST}}}
            arch: x64
          - id: fake
            name: fake-2.0.0-linux-arm64.tar.gz
            url: https://example.com/fake-2.0.0-linux-arm64.tar.gz
            digest: {{algorithm: sha256, value: {_FAKE_ARM_DIGEST}}}
            arch: arm64
    recipe:
      dockerfile:
        - user: root
          line: COPY assets/{{asset:fake}} /tmp/fake.tgz
        - user: root
          line: RUN echo fake-{{version}}
      env:
        FAKE_HOME: /opt/fake
      network:
        domains: [fake.example.com:443]
        ports: []
      checks:
        - id: fake-version
          command: fake --version
          expect: "^{{version}}$"
      instructions: "Fake tool {{version}}."

  met:
    id: met
    title: Met
    summary: Test tool with live release metadata.
    versionKind: metadata
    paramsSchema:
      type: object
      properties:
        sdk:
          type: string
          pattern: "^[0-9]+\\\\.[0-9]+\\\\.[0-9]+$"
      required: [sdk]
      additionalProperties: false
    defaultParams:
      sdk: "1.0.0"
    versionSource:
      url: https://example.com/met/{{channel}}/releases.json
      assetId: met
      assetName: met-{{sdk}}-linux-{{arch}}.tar.gz
      digestAlgorithm: sha256
    releases:
      - version: "1.0.0"
        default: true
        assets:
          - id: met
            name: met-1.0.0-linux-x64.tar.gz
            url: https://example.com/met-1.0.0-linux-x64.tar.gz
            digest: {{algorithm: sha256, value: {_FAKE_ARM_DIGEST}}}
            arch: x64
          - id: met
            name: met-1.0.0-linux-arm64.tar.gz
            url: https://example.com/met-1.0.0-linux-arm64.tar.gz
            digest: {{algorithm: sha256, value: {_FAKE_ARM_DIGEST}}}
            arch: arm64
    recipe:
      dockerfile:
        - user: root
          line: COPY assets/{{asset:met}} /tmp/met.tgz
        - user: root
          line: RUN echo met-{{sdk}}
      env: {{}}
      network:
        domains: [met.example.com:443]
        ports: []
      checks:
        - id: met-version
          command: met --version
          expect: "^{{sdk}}$"
      instructions: "Met tool {{sdk}}."
"""


def mini_catalog() -> Catalog:
    """Мини-каталог для тестов: агенты mini и bare, инструмент fake."""
    loader = YAML(typ="safe", pure=True)
    agents = loader.load(AGENTS_YAML)
    tools = loader.load(TOOLS_YAML)
    return build_catalog(agents, tools)


class FakeLibrary(LibraryPort):
    """Библиотека в памяти; отсутствие сущности — CodeError с кодом library.*."""

    def __init__(
        self,
        images: dict[str, Image] | None = None,
        groups: dict[str, NetworkGroup] | None = None,
        providers: dict[str, Provider] | None = None,
        certificates: dict[str, str] | None = None,
        cert_paths: dict[str, Path] | None = None,
        issues: list[Issue] | None = None,
    ) -> None:
        self.images = images or {}
        self.groups = groups or {}
        self.providers = providers or {}
        self.certificates = certificates or {}
        self.cert_paths = cert_paths or {}
        self.issues = issues or []

    def image(self, name: str) -> Image:
        if name not in self.images:
            raise CodeError(ErrorBody(code="library.image_not_found", params={"name": name}))
        return self.images[name]

    def network_groups(self, ids: Any) -> list[GroupSource]:
        sources: list[GroupSource] = []
        for group_id in ids:
            if group_id not in self.groups:
                raise CodeError(
                    ErrorBody(code="library.group_not_found", params={"name": group_id})
                )
            sources.append(GroupSource(group_id, self.groups[group_id]))
        return sources

    def provider(self, name: str) -> ProviderSource:
        if name not in self.providers:
            raise CodeError(ErrorBody(code="library.provider_not_found", params={"name": name}))
        return ProviderSource(name, self.providers[name])

    def certificate(self, name: str) -> CertificateSource:
        if name not in self.certificates:
            raise CodeError(ErrorBody(code="library.certificate_not_found", params={"name": name}))
        return CertificateSource(name, self.certificates[name], path=self.cert_paths.get(name))

    def validate_issues(self) -> list[Issue]:
        return list(self.issues)


class FakeFetcher:
    """Загрузчик ассетов-заглушка: кладёт содержание, чей хеш объявлен ассетом."""

    def __init__(self, payload: bytes = FAKE_ASSET_CONTENT) -> None:
        self.payload = payload
        self.fetched: list[str] = []
        self.progress_calls = 0

    async def fetch(
        self,
        asset: AssetRef,
        destination: Path,
        *,
        on_progress: AssetProgressCallback | None = None,
    ) -> Path:
        self.fetched.append(asset.target)
        destination.parent.mkdir(parents=True, exist_ok=True)
        content = {
            FAKE_ASSET_DIGEST: FAKE_ASSET_CONTENT,
            AGENT_ASSET_DIGEST: AGENT_ASSET_CONTENT,
        }.get(asset.digest, self.payload)
        if on_progress is not None:
            on_progress(DownloadProgress(done=len(content), total=len(content), rate=1.0))
            self.progress_calls += 1
        destination.write_bytes(content)
        return destination


class FakeStore:
    """Кэш ассетов-заглушка: заданные файлы по хешу и записи в свой каталог."""

    def __init__(self, files: dict[str, Path] | None = None) -> None:
        self.files = files or {}
        self.stored: list[tuple[str, Path]] = []
        # Свой каталог вне кита: запись кита убирает из `assets/` лишние файлы.
        self._root = Path(tempfile.mkdtemp(prefix="fake-store-"))

    def locate(self, digest: str) -> Path | None:
        known = self.files.get(digest)
        if known is not None:
            return known
        written = self._root / digest
        return written if written.is_file() else None

    def store(self, digest: str, source: Path) -> None:
        self.stored.append((digest, source))
        target = self._root / digest
        target.write_bytes(source.read_bytes())
        self.files[digest] = target


class FakeMetadata(MetadataFetcher):
    """Метаданные выпусков-подложка: ответы по адресам."""

    def __init__(self, responses: dict[str, object]) -> None:
        self.responses = responses
        self.requested: list[str] = []

    async def fetch_json(self, url: str) -> object:
        self.requested.append(url)
        if url not in self.responses:
            raise CodeError(ErrorBody(code="render.metadata_fetch_failed", params={"url": url}))
        return self.responses[url]


def metadata_payload(version: str, file_name: str, digest: str) -> dict[str, Any]:
    """Ответ releases.json в формате Microsoft с одним SDK-выпуском."""
    return {
        "releases": [
            {
                "release-version": "1.0." + version.rsplit(".", 1)[-1],
                "release-date": "2026-12-01",
                "sdks": [
                    {
                        "version": version,
                        "files": [
                            {
                                "name": file_name,
                                "rid": "linux-x64",
                                "url": f"https://example.com/{file_name}",
                                "hash": digest,
                            }
                        ],
                    }
                ],
            }
        ]
    }


def resolved_release(version: str, name: str, digest: str, asset_id: str = "met") -> Release:
    """Разрешённый выпуск для передачи в чистый рендер напрямую."""
    from sbx_studio.catalogs.models import AssetArch, AssetDigest, RecipeAsset

    return Release(
        version=version,
        released_at=None,
        default=False,
        assets=[
            RecipeAsset(
                id=asset_id,
                name=name,
                url=f"https://example.com/{name}",
                digest=AssetDigest(value=digest),
                arch=AssetArch.X64,
            )
        ],
    )
