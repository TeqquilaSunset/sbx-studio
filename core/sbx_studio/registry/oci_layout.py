"""Чтение и сборка OCI-layout тара шаблона (T-3.1.3, 11.2 факт 5).

`sbx template save` отдаёт tar с `oci-layout`, `index.json`, `manifest.json` и
`blobs/sha256/...`; манифест лежит блобом, на который ссылается дескриптор
`index.json`, а `manifest.json` несёт старые теги (`RepoTags`). Чтение идёт
потоково через `tarfile` без распаковки на диск; сборка пишет tar потоково
блоками, не держа его целиком в памяти.

Ошибки — `OciLayoutError` с кодом `store.*`; локальные пути в текст ошибок не
попадают (в них может быть имя пользователя).
"""

from __future__ import annotations

import hashlib
import json
import os
import tarfile
import tempfile
from collections.abc import Iterable, Iterator, Mapping, Sequence
from contextlib import ExitStack, suppress
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, BinaryIO, cast

OCI_LAYOUT_VERSION = "1.0.0"
OCI_MANIFEST_MEDIA_TYPE = "application/vnd.oci.image.manifest.v1+json"
OCI_INDEX_MEDIA_TYPE = "application/vnd.oci.image.index.v1+json"
OCI_CONFIG_MEDIA_TYPE = "application/vnd.oci.image.config.v1+json"
OCI_LAYER_MEDIA_TYPE = "application/vnd.oci.image.layer.v1.tar+gzip"
DOCKER_MANIFEST_MEDIA_TYPE = "application/vnd.docker.distribution.manifest.v2+json"
DOCKER_MANIFEST_LIST_MEDIA_TYPE = "application/vnd.docker.distribution.manifest.list.v2+json"
#: Что просим у реестра, когда нужен манифест образа (11.2, CH-20).
MANIFEST_ACCEPT = f"{OCI_MANIFEST_MEDIA_TYPE}, {DOCKER_MANIFEST_MEDIA_TYPE}"

DIGEST_ALGORITHM = "sha256"
_HEX_CHARS = frozenset("0123456789abcdefABCDEF")
_MANIFEST_SCAN_LIMIT = 2 * 1024 * 1024
_INDEX_DEPTH_LIMIT = 5


class OciLayoutError(Exception):
    """Ошибка формата OCI-layout тара; `code` — код ошибки ядра (`store.*`)."""

    def __init__(
        self,
        reason: str,
        *,
        code: str = "store.invalid_layout",
        expected: str | None = None,
        actual: str | None = None,
    ) -> None:
        super().__init__(reason)
        self.reason = reason
        self.code = code
        self.expected = expected
        self.actual = actual


@dataclass(slots=True)
class BlobDescriptor:
    """Дескриптор блоба из манифеста или индекса OCI."""

    media_type: str
    digest: str
    size: int
    annotations: dict[str, str] = field(default_factory=dict)


@dataclass(slots=True)
class BuiltOciLayout:
    """Итог сборки OCI-layout тара."""

    manifest_digest: str
    manifest_size: int
    content_size: int
    tar_size: int
    tar_path: Path


@dataclass(slots=True)
class _ResolvedManifest:
    digest: str
    media_type: str
    raw: bytes
    data: dict[str, Any]
    annotations: dict[str, str]


def canonical_digest(digest: str) -> str:
    """Проверяет `sha256:<64 hex>` и возвращает каноническую запись."""
    algorithm, sep, value = digest.partition(":")
    if (
        sep != ":"
        or algorithm != DIGEST_ALGORITHM
        or len(value) != 64
        or any(char not in _HEX_CHARS for char in value)
    ):
        raise OciLayoutError(f"unsupported or invalid digest: {digest}")
    return f"{DIGEST_ALGORITHM}:{value.lower()}"


def digest_bytes(data: bytes) -> str:
    """Digest sha256 для байтов."""
    return f"{DIGEST_ALGORITHM}:{hashlib.sha256(data).hexdigest()}"


def blob_member_name(digest: str) -> str:
    """Путь блоба внутри OCI-layout тара: `blobs/sha256/<hex>`."""
    _, _, hex_value = canonical_digest(digest).partition(":")
    return f"blobs/sha256/{hex_value}"


def parse_image_manifest(
    data: bytes,
) -> tuple[dict[str, Any], BlobDescriptor, list[BlobDescriptor]]:
    """Разбирает OCI/Docker image manifest: объект, конфигурация, слои."""
    manifest = _parse_json_object(data, "manifest")
    config = _descriptor_from_mapping(
        manifest.get("config"),
        default_media_type=OCI_CONFIG_MEDIA_TYPE,
        where="manifest config",
    )
    raw_layers = manifest.get("layers")
    if not isinstance(raw_layers, list):
        raise OciLayoutError("manifest has no layers list")
    layers = [
        _descriptor_from_mapping(
            item,
            default_media_type=OCI_LAYER_MEDIA_TYPE,
            where="manifest layers",
        )
        for item in raw_layers
    ]
    return manifest, config, layers


def unique_blob_descriptors(
    config: BlobDescriptor,
    layers: Sequence[BlobDescriptor],
) -> list[BlobDescriptor]:
    """Уникальные блобы конфигурации и слоёв в порядке манифеста."""
    result: list[BlobDescriptor] = []
    seen: dict[str, BlobDescriptor] = {}
    for descriptor in (config, *layers):
        previous = seen.get(descriptor.digest)
        if previous is not None:
            if previous.size != descriptor.size:
                raise OciLayoutError(
                    f"conflicting sizes for blob {descriptor.digest}",
                )
            continue
        seen[descriptor.digest] = descriptor
        result.append(descriptor)
    return result


def _parse_json(data: bytes, label: str) -> Any:
    try:
        return json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise OciLayoutError(f"{label} is not valid JSON: {type(error).__name__}") from error


def _parse_json_object(data: bytes, label: str) -> dict[str, Any]:
    value = _parse_json(data, label)
    if not isinstance(value, Mapping):
        raise OciLayoutError(f"{label} is not a JSON object")
    return dict(cast(Mapping[str, Any], value))


def _json_bytes(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def _annotations_from_mapping(raw: Any) -> dict[str, str]:
    if not isinstance(raw, Mapping):
        return {}
    return {str(key): str(value) for key, value in raw.items() if isinstance(key, str)}


def _descriptor_from_mapping(
    raw: Any,
    *,
    default_media_type: str,
    where: str,
) -> BlobDescriptor:
    if not isinstance(raw, Mapping):
        raise OciLayoutError(f"invalid descriptor in {where}")
    mapping = cast(Mapping[str, Any], raw)
    digest_raw = mapping.get("digest")
    if not isinstance(digest_raw, str):
        raise OciLayoutError(f"descriptor in {where} has no digest")
    digest = canonical_digest(digest_raw)
    size = mapping.get("size")
    if isinstance(size, bool) or not isinstance(size, int) or size < 0:
        raise OciLayoutError(f"descriptor {digest} in {where} has invalid size")
    media_raw = mapping.get("mediaType")
    if media_raw is None:
        media_type = default_media_type
    elif isinstance(media_raw, str) and media_raw:
        media_type = media_raw
    else:
        raise OciLayoutError(f"descriptor {digest} in {where} has invalid mediaType")
    return BlobDescriptor(
        media_type=media_type,
        digest=digest,
        size=size,
        annotations=_annotations_from_mapping(mapping.get("annotations")),
    )


def _normalize_member_name(name: str) -> str:
    normalized = name.replace("\\", "/")
    while normalized.startswith("./"):
        normalized = normalized[2:]
    return normalized


def _legacy_ref_to_digest(reference: str) -> str:
    normalized = _normalize_member_name(reference)
    if normalized.startswith("blobs/"):
        parts = normalized.split("/")
        if len(parts) == 3 and parts[1] == DIGEST_ALGORITHM:
            return canonical_digest(f"{DIGEST_ALGORITHM}:{parts[2]}")
        raise OciLayoutError(f"unsupported blob reference in manifest.json: {reference}")
    if normalized.startswith(f"{DIGEST_ALGORITHM}:"):
        return canonical_digest(normalized)
    raise OciLayoutError(f"unsupported blob reference in manifest.json: {reference}")


class OciLayout:
    """OCI-layout тар: манифест, конфигурация, список блобов (чтение `tarfile`)."""

    def __init__(self, path: Path | str) -> None:
        self._path = Path(path)
        self._tar: tarfile.TarFile | None = None
        self._stack: ExitStack | None = None
        self._closed = False
        self._members: dict[str, tarfile.TarInfo] = {}
        self._manifest_bytes: bytes = b""
        self._manifest_digest: str = ""
        self._manifest_media_type: str = OCI_MANIFEST_MEDIA_TYPE
        self._manifest_data: dict[str, Any] = {}
        self._config: BlobDescriptor | None = None
        self._layers: list[BlobDescriptor] = []
        self._legacy_tags: tuple[str, ...] = ()
        self._legacy_entries: list[dict[str, Any]] = []
        self._config_bytes: bytes | None = None
        self._config_data: dict[str, Any] | None = None
        try:
            self._open()
        except BaseException:
            self.close()
            raise

    # --- открытие и контекст ------------------------------------------------

    def __enter__(self) -> OciLayout:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        self._tar = None
        stack = self._stack
        self._stack = None
        if stack is not None:
            stack.close()

    @property
    def closed(self) -> bool:
        return self._closed

    def _require_tar(self) -> tarfile.TarFile:
        if self._tar is None:
            raise OciLayoutError("layout tar is closed")
        return self._tar

    def _open(self) -> None:
        try:
            self._stack = ExitStack()
            self._tar = self._stack.enter_context(
                tarfile.open(self._path, mode="r:"),  # noqa: SIM115 - tar живёт до close()
            )
        except (OSError, tarfile.TarError) as error:
            raise OciLayoutError(f"cannot open layout tar: {type(error).__name__}") from error
        try:
            tar = self._require_tar()
            for member in tar.getmembers():
                if not member.isfile():
                    continue
                name = _normalize_member_name(member.name)
                self._members[name] = member
        except (OSError, tarfile.TarError) as error:
            raise OciLayoutError(f"cannot list layout tar: {type(error).__name__}") from error
        self._read_layout()

    # --- метаданные ---------------------------------------------------------

    @property
    def manifest_digest(self) -> str:
        return self._manifest_digest

    @property
    def manifest_size(self) -> int:
        return len(self._manifest_bytes)

    @property
    def manifest_media_type(self) -> str:
        return self._manifest_media_type

    @property
    def manifest_bytes(self) -> bytes:
        return self._manifest_bytes

    @property
    def manifest_data(self) -> dict[str, Any]:
        return self._manifest_data

    @property
    def config(self) -> BlobDescriptor:
        if self._config is None:
            raise OciLayoutError("layout is not opened")
        return self._config

    @property
    def layers(self) -> tuple[BlobDescriptor, ...]:
        return tuple(self._layers)

    @property
    def blobs(self) -> tuple[BlobDescriptor, ...]:
        """Уникальные блобы конфигурации и слоёв (без манифеста)."""
        return tuple(unique_blob_descriptors(self.config, self._layers))

    @property
    def manifest_descriptor(self) -> BlobDescriptor:
        return BlobDescriptor(
            media_type=self._manifest_media_type,
            digest=self._manifest_digest,
            size=len(self._manifest_bytes),
        )

    @property
    def legacy_tags(self) -> tuple[str, ...]:
        return self._legacy_tags

    @property
    def config_bytes(self) -> bytes:
        """Байты конфигурации с проверкой sha256 и размера по дескриптору."""
        if self._config_bytes is None:
            data = self.read_blob(self.config.digest)
            self._verify_bytes(self.config, data)
            self._config_bytes = data
        return self._config_bytes

    @property
    def config_data(self) -> dict[str, Any]:
        if self._config_data is None:
            self._config_data = _parse_json_object(self.config_bytes, "config")
        return self._config_data

    def _read_layout(self) -> None:
        layout_raw = self._read_member("oci-layout")
        if layout_raw is None:
            raise OciLayoutError("oci-layout is missing in layout tar")
        layout_doc = _parse_json_object(layout_raw, "oci-layout")
        version = layout_doc.get("imageLayoutVersion")
        if not isinstance(version, str) or not version:
            raise OciLayoutError("oci-layout has no imageLayoutVersion")
        self._read_legacy_manifest()
        resolved: _ResolvedManifest | None = None
        index_raw = self._read_member("index.json")
        if index_raw is not None:
            index_doc = _parse_json(index_raw, "index.json")
            resolved = self._resolve_index(index_doc, depth=0)
        if resolved is None and self._legacy_entries:
            resolved = self._resolve_legacy(self._legacy_entries)
        if resolved is None:
            raise OciLayoutError("layout has no image manifest")
        self._apply_manifest(resolved)

    def _apply_manifest(self, resolved: _ResolvedManifest) -> None:
        computed = digest_bytes(resolved.raw)
        if computed != resolved.digest:
            raise OciLayoutError(
                "manifest digest mismatch",
                code="store.digest_mismatch",
                expected=resolved.digest,
                actual=computed,
            )
        manifest_data, config, layers = parse_image_manifest(resolved.raw)
        digest = computed
        media_type = resolved.media_type
        if not media_type:
            declared = manifest_data.get("mediaType")
            media_type = (
                declared if isinstance(declared, str) and declared else OCI_MANIFEST_MEDIA_TYPE
            )
        for descriptor in (config, *layers):
            if blob_member_name(descriptor.digest) not in self._members:
                raise OciLayoutError(f"blob {descriptor.digest} is missing in layout")
        self._manifest_bytes = resolved.raw
        self._manifest_digest = digest
        self._manifest_media_type = media_type
        self._manifest_data = manifest_data
        self._config = config
        self._layers = list(layers)

    def _read_legacy_manifest(self) -> None:
        legacy_raw = self._read_member("manifest.json")
        if legacy_raw is None:
            return
        legacy_doc = _parse_json(legacy_raw, "manifest.json")
        if isinstance(legacy_doc, Mapping):
            entries_raw: list[Any] = [legacy_doc]
        elif isinstance(legacy_doc, list):
            entries_raw = legacy_doc
        else:
            raise OciLayoutError("manifest.json is not a list or object")
        entries: list[dict[str, Any]] = []
        tags: list[str] = []
        for item in entries_raw:
            if not isinstance(item, Mapping):
                continue
            mapping = dict(cast(Mapping[str, Any], item))
            entries.append(mapping)
            repo_tags = mapping.get("RepoTags")
            if isinstance(repo_tags, list):
                for tag in repo_tags:
                    if isinstance(tag, str) and tag:
                        tags.append(tag)
        self._legacy_entries = entries
        self._legacy_tags = tuple(tags)

    def _resolve_index(self, index_doc: Any, *, depth: int) -> _ResolvedManifest | None:
        if depth > _INDEX_DEPTH_LIMIT:
            raise OciLayoutError("index nesting is too deep")
        if not isinstance(index_doc, Mapping):
            raise OciLayoutError("index.json is not a JSON object")
        mapping = cast(Mapping[str, Any], index_doc)
        entries = mapping.get("manifests")
        if not isinstance(entries, list):
            raise OciLayoutError("index.json has no manifests list")
        for entry in entries:
            resolved = self._resolve_index_descriptor(entry, depth=depth)
            if resolved is not None:
                return resolved
        return None

    def _resolve_index_descriptor(self, entry: Any, *, depth: int) -> _ResolvedManifest | None:
        if not isinstance(entry, Mapping):
            raise OciLayoutError("invalid index descriptor")
        mapping = cast(Mapping[str, Any], entry)
        digest_raw = mapping.get("digest")
        if not isinstance(digest_raw, str):
            raise OciLayoutError("index descriptor has no digest")
        digest = canonical_digest(digest_raw)
        size = mapping.get("size")
        if size is not None and (isinstance(size, bool) or not isinstance(size, int) or size < 0):
            raise OciLayoutError(f"descriptor {digest} has invalid size")
        raw = self._read_member(blob_member_name(digest))
        if raw is None:
            raise OciLayoutError(f"blob {digest} is missing in layout")
        computed = digest_bytes(raw)
        if computed != digest:
            raise OciLayoutError(
                "manifest digest mismatch",
                code="store.digest_mismatch",
                expected=digest,
                actual=computed,
            )
        if isinstance(size, int) and size != len(raw):
            raise OciLayoutError(f"manifest size mismatch for {digest}")
        data = _parse_json_object(raw, "manifest")
        if isinstance(data.get("manifests"), list) and "config" not in data:
            return self._resolve_index(data, depth=depth + 1)
        if "config" not in data or "layers" not in data:
            raise OciLayoutError(f"blob {digest} is not an image manifest")
        media_raw = mapping.get("mediaType")
        declared = data.get("mediaType")
        if isinstance(media_raw, str) and media_raw:
            media_type = media_raw
        elif isinstance(declared, str) and declared:
            media_type = declared
        else:
            media_type = OCI_MANIFEST_MEDIA_TYPE
        return _ResolvedManifest(
            digest=digest,
            media_type=media_type,
            raw=raw,
            data=data,
            annotations=_annotations_from_mapping(mapping.get("annotations")),
        )

    def _resolve_legacy(self, entries: Sequence[dict[str, Any]]) -> _ResolvedManifest:
        for entry in entries:
            config_ref = entry.get("Config")
            layers_ref = entry.get("Layers")
            if not isinstance(config_ref, str) or not isinstance(layers_ref, list):
                continue
            config_digest = _legacy_ref_to_digest(config_ref)
            layer_digests: list[str] = []
            for item in layers_ref:
                if not isinstance(item, str):
                    raise OciLayoutError("manifest.json has a non-string layer reference")
                layer_digests.append(_legacy_ref_to_digest(item))
            config = BlobDescriptor(
                media_type=OCI_CONFIG_MEDIA_TYPE,
                digest=config_digest,
                size=self._blob_member_size(config_digest),
            )
            layers = [
                BlobDescriptor(
                    media_type=OCI_LAYER_MEDIA_TYPE,
                    digest=digest,
                    size=self._blob_member_size(digest),
                )
                for digest in layer_digests
            ]
            found = self._find_legacy_manifest_blob(config, layers)
            if found is not None:
                return found
            synthetic: dict[str, Any] = {
                "schemaVersion": 2,
                "mediaType": OCI_MANIFEST_MEDIA_TYPE,
                "config": {
                    "mediaType": config.media_type,
                    "digest": config.digest,
                    "size": config.size,
                },
                "layers": [
                    {"mediaType": layer.media_type, "digest": layer.digest, "size": layer.size}
                    for layer in layers
                ],
            }
            raw = _json_bytes(synthetic)
            return _ResolvedManifest(
                digest=digest_bytes(raw),
                media_type=OCI_MANIFEST_MEDIA_TYPE,
                raw=raw,
                data=synthetic,
                annotations={},
            )
        raise OciLayoutError("manifest.json has no usable image entry")

    def _find_legacy_manifest_blob(
        self,
        config: BlobDescriptor,
        layers: Sequence[BlobDescriptor],
    ) -> _ResolvedManifest | None:
        expected_layers = [layer.digest for layer in layers]
        for name, member in self._members.items():
            if not name.startswith("blobs/") or member.size > _MANIFEST_SCAN_LIMIT:
                continue
            raw = self._read_member(name)
            if raw is None:
                continue
            try:
                value = _parse_json(raw, "blob")
            except OciLayoutError:
                continue
            if not isinstance(value, Mapping):
                continue
            mapping = cast(Mapping[str, Any], value)
            config_raw = mapping.get("config")
            if not isinstance(config_raw, Mapping):
                continue
            config_map = cast(Mapping[str, Any], config_raw)
            digest_raw = config_map.get("digest")
            if not isinstance(digest_raw, str):
                continue
            try:
                candidate_config = canonical_digest(digest_raw)
            except OciLayoutError:
                continue
            if candidate_config != config.digest:
                continue
            layers_raw = mapping.get("layers")
            if not isinstance(layers_raw, list):
                continue
            candidate_layers: list[str] = []
            valid = True
            for item in layers_raw:
                if not isinstance(item, Mapping):
                    valid = False
                    break
                item_map = cast(Mapping[str, Any], item)
                item_digest = item_map.get("digest")
                if not isinstance(item_digest, str):
                    valid = False
                    break
                try:
                    candidate_layers.append(canonical_digest(item_digest))
                except OciLayoutError:
                    valid = False
                    break
            if not valid or candidate_layers != expected_layers:
                continue
            digest = digest_bytes(raw)
            declared = mapping.get("mediaType")
            media_type = (
                declared if isinstance(declared, str) and declared else OCI_MANIFEST_MEDIA_TYPE
            )
            return _ResolvedManifest(
                digest=digest,
                media_type=media_type,
                raw=raw,
                data=dict(mapping),
                annotations={},
            )
        return None

    # --- блобы --------------------------------------------------------------

    def _member_for_blob(self, digest: str) -> tarfile.TarInfo:
        name = blob_member_name(digest)
        member = self._members.get(name)
        if member is None:
            raise OciLayoutError(f"blob {canonical_digest(digest)} is missing in layout")
        return member

    def _blob_member_size(self, digest: str) -> int:
        return self._member_for_blob(digest).size

    def _read_member(self, name: str) -> bytes | None:
        member = self._members.get(name)
        if member is None:
            return None
        tar = self._require_tar()
        try:
            handle = tar.extractfile(member)
            if handle is None:
                raise OciLayoutError(f"cannot read {name} from layout tar")
            with handle:
                return handle.read()
        except (OSError, tarfile.TarError) as error:
            raise OciLayoutError(
                f"cannot read {name} from layout tar: {type(error).__name__}",
            ) from error

    def open_blob(self, digest: str) -> BinaryIO:
        """Открывает блоб для потокового чтения; закрывает вызывающий."""
        member = self._member_for_blob(digest)
        tar = self._require_tar()
        try:
            handle = tar.extractfile(member)
        except (OSError, tarfile.TarError) as error:
            raise OciLayoutError(
                f"cannot open blob {canonical_digest(digest)}: {type(error).__name__}",
            ) from error
        if handle is None:
            raise OciLayoutError(f"cannot open blob {canonical_digest(digest)}")
        return cast(BinaryIO, handle)

    def blob_size(self, digest: str) -> int:
        return self._blob_member_size(digest)

    def read_blob(self, digest: str) -> bytes:
        """Читает блоб целиком в память (для манифеста и конфигурации)."""
        raw = self._read_member(blob_member_name(digest))
        if raw is None:
            raise OciLayoutError(f"blob {canonical_digest(digest)} is missing in layout")
        return raw

    def iter_blob(self, digest: str, chunk_size: int = 1024 * 1024) -> Iterator[bytes]:
        """Потоковое чтение блоба блоками."""
        handle = self.open_blob(digest)
        try:
            while True:
                chunk = handle.read(chunk_size)
                if not chunk:
                    break
                yield chunk
        finally:
            handle.close()

    def _verify_bytes(self, descriptor: BlobDescriptor, data: bytes) -> None:
        computed = digest_bytes(data)
        if computed != descriptor.digest:
            raise OciLayoutError(
                "blob digest mismatch",
                code="store.digest_mismatch",
                expected=descriptor.digest,
                actual=computed,
            )
        if len(data) != descriptor.size:
            raise OciLayoutError(f"blob {descriptor.digest} size mismatch")

    def verify_blob(self, digest: str, chunk_size: int = 1024 * 1024) -> None:
        """Сверяет sha256 и размер блоба с дескриптором; иначе `OciLayoutError`."""
        expected = canonical_digest(digest)
        descriptor: BlobDescriptor | None = None
        for item in (*self.blobs, self.manifest_descriptor):
            if item.digest == expected:
                descriptor = item
                break
        hasher = hashlib.sha256()
        total = 0
        for chunk in self.iter_blob(expected, chunk_size):
            hasher.update(chunk)
            total += len(chunk)
        actual = f"{DIGEST_ALGORITHM}:{hasher.hexdigest()}"
        if actual != expected:
            raise OciLayoutError(
                "blob digest mismatch",
                code="store.digest_mismatch",
                expected=expected,
                actual=actual,
            )
        if descriptor is not None and total != descriptor.size:
            raise OciLayoutError(f"blob {expected} size mismatch")


# --- сборка OCI-layout тара -------------------------------------------------


class OciTarWriter:
    """Потоковая запись tar: заголовок, данные блоба, выравнивание, конец архива."""

    def __init__(self, stream: BinaryIO) -> None:
        self._stream = stream
        self._file_size: int | None = None
        self._written = 0
        self._finished = False

    def _ensure_idle(self) -> None:
        if self._file_size is not None:
            raise OciLayoutError("previous tar entry is not finished")

    @staticmethod
    def _header(name: str, size: int, *, kind: bytes, mode: int) -> bytes:
        info = tarfile.TarInfo(name)
        info.type = kind
        info.mode = mode
        info.size = size
        info.mtime = 0
        return info.tobuf(format=tarfile.USTAR_FORMAT)

    def add_dir(self, name: str, *, mode: int = 0o755) -> None:
        self._ensure_idle()
        self._stream.write(
            self._header(name.rstrip("/") + "/", 0, kind=tarfile.DIRTYPE, mode=mode),
        )

    def add_bytes(self, name: str, data: bytes) -> None:
        self.begin_file(name, len(data))
        self.write(data)
        self.end_file()

    def begin_file(self, name: str, size: int) -> None:
        self._ensure_idle()
        if size < 0:
            raise OciLayoutError("tar entry size is negative")
        self._stream.write(
            self._header(name, size, kind=tarfile.REGTYPE, mode=0o644),
        )
        self._file_size = size
        self._written = 0

    def write(self, chunk: bytes) -> None:
        if self._file_size is None:
            raise OciLayoutError("tar entry is not started")
        if self._written + len(chunk) > self._file_size:
            raise OciLayoutError(
                "tar entry is longer than declared",
                code="store.digest_mismatch",
            )
        self._stream.write(chunk)
        self._written += len(chunk)

    def end_file(self) -> None:
        if self._file_size is None:
            raise OciLayoutError("tar entry is not started")
        if self._written != self._file_size:
            raise OciLayoutError(
                "tar entry size mismatch",
                code="store.digest_mismatch",
            )
        padding = (-self._file_size) % 512
        if padding:
            self._stream.write(b"\0" * padding)
        self._file_size = None
        self._written = 0

    def finish(self) -> None:
        self._ensure_idle()
        if self._finished:
            return
        self._stream.write(b"\0" * 1024)
        self._stream.flush()
        self._finished = True


def _index_document(
    *,
    manifest_digest: str,
    manifest_size: int,
    manifest_media_type: str,
    version: str,
) -> dict[str, Any]:
    descriptor: dict[str, Any] = {
        "mediaType": manifest_media_type,
        "digest": manifest_digest,
        "size": manifest_size,
    }
    if version:
        descriptor["annotations"] = {"org.opencontainers.image.ref.name": version}
    return {
        "schemaVersion": 2,
        "mediaType": OCI_INDEX_MEDIA_TYPE,
        "manifests": [descriptor],
    }


def _legacy_document(
    *,
    config: BlobDescriptor,
    layers: Sequence[BlobDescriptor],
    image: str,
    version: str,
) -> list[dict[str, Any]]:
    entry: dict[str, Any] = {
        "Config": blob_member_name(config.digest),
        "Layers": [blob_member_name(layer.digest) for layer in layers],
    }
    if image and version:
        entry["RepoTags"] = [f"{image}:{version}"]
    return [entry]


def write_layout_trailer(
    writer: OciTarWriter,
    *,
    manifest_digest: str,
    manifest_bytes: bytes,
    manifest_media_type: str,
    config: BlobDescriptor,
    layers: Sequence[BlobDescriptor],
    image: str,
    version: str,
) -> None:
    """Пишет служебные файлы OCI-layout тара после блобов."""
    writer.add_bytes(
        "oci-layout",
        _json_bytes({"imageLayoutVersion": OCI_LAYOUT_VERSION}),
    )
    writer.add_bytes(
        "index.json",
        _json_bytes(
            _index_document(
                manifest_digest=manifest_digest,
                manifest_size=len(manifest_bytes),
                manifest_media_type=manifest_media_type,
                version=version,
            )
        ),
    )
    writer.add_bytes(
        "manifest.json",
        _json_bytes(
            _legacy_document(
                config=config,
                layers=layers,
                image=image,
                version=version,
            )
        ),
    )


def _chunks_of(source: bytes | Iterable[bytes]) -> Iterator[bytes]:
    if isinstance(source, (bytes, bytearray)):
        yield bytes(source)
        return
    for chunk in source:
        if not isinstance(chunk, (bytes, bytearray)):
            raise OciLayoutError("blob source yields non-bytes chunk")
        yield bytes(chunk)


def build_oci_layout_tar(
    destination: Path | str,
    *,
    manifest_bytes: bytes,
    image: str,
    version: str,
    blobs: Mapping[str, bytes | Iterable[bytes]],
    manifest_media_type: str | None = None,
) -> BuiltOciLayout:
    """Собирает OCI-layout тар из манифеста, конфигурации и слоёв.

    Каждый блоб сверяется с sha256 и размером из манифеста при записи; tar
    пишется атомарно (временный файл и `os.replace`) и не держится в памяти.
    Ошибка или отмена удаляет временный файл.
    """
    manifest_data, config, layers = parse_image_manifest(manifest_bytes)
    declared_media = manifest_data.get("mediaType")
    media_type = (
        manifest_media_type
        if manifest_media_type
        else (
            declared_media
            if isinstance(declared_media, str) and declared_media
            else OCI_MANIFEST_MEDIA_TYPE
        )
    )
    manifest_digest = digest_bytes(manifest_bytes)
    unique = unique_blob_descriptors(config, layers)
    content_size = len(manifest_bytes) + sum(item.size for item in unique)
    dest = Path(destination)
    temp_path: Path | None = None
    stream: BinaryIO | None = None
    try:
        try:
            dest.parent.mkdir(parents=True, exist_ok=True)
            fd, temp_name = tempfile.mkstemp(
                prefix=f"{dest.name}.",
                suffix=".part",
                dir=dest.parent,
            )
            temp_path = Path(temp_name)
            stream = os.fdopen(fd, "wb")
        except OSError as error:
            raise OciLayoutError(
                f"cannot write layout tar: {type(error).__name__}",
                code="store.transfer_failed",
            ) from error
        writer = OciTarWriter(stream)
        writer.add_dir("blobs")
        writer.add_dir("blobs/sha256")
        writer.add_bytes(blob_member_name(manifest_digest), manifest_bytes)
        for descriptor in unique:
            if descriptor.digest not in blobs:
                raise OciLayoutError(f"blob {descriptor.digest} is missing")
            writer.begin_file(blob_member_name(descriptor.digest), descriptor.size)
            hasher = hashlib.sha256()
            written = 0
            for chunk in _chunks_of(blobs[descriptor.digest]):
                hasher.update(chunk)
                written += len(chunk)
                writer.write(chunk)
            writer.end_file()
            actual = f"{DIGEST_ALGORITHM}:{hasher.hexdigest()}"
            if actual != descriptor.digest:
                raise OciLayoutError(
                    "blob digest mismatch during layout build",
                    code="store.digest_mismatch",
                    expected=descriptor.digest,
                    actual=actual,
                )
            if written != descriptor.size:
                raise OciLayoutError(f"blob {descriptor.digest} size mismatch")
        write_layout_trailer(
            writer,
            manifest_digest=manifest_digest,
            manifest_bytes=manifest_bytes,
            manifest_media_type=media_type,
            config=config,
            layers=layers,
            image=image,
            version=version,
        )
        writer.finish()
        try:
            stream.flush()
            os.fsync(stream.fileno())
            stream.close()
            stream = None
            os.replace(temp_path, dest)
            temp_path = None
        except OSError as error:
            raise OciLayoutError(
                f"cannot finish layout tar: {type(error).__name__}",
                code="store.transfer_failed",
            ) from error
    except BaseException:
        if stream is not None:
            with suppress(OSError):
                stream.close()
        if temp_path is not None:
            with suppress(OSError):
                temp_path.unlink(missing_ok=True)
        raise
    try:
        tar_size = dest.stat().st_size
    except OSError as error:
        raise OciLayoutError(
            f"cannot read built layout tar: {type(error).__name__}",
            code="store.transfer_failed",
        ) from error
    return BuiltOciLayout(
        manifest_digest=manifest_digest,
        manifest_size=len(manifest_bytes),
        content_size=content_size,
        tar_size=tar_size,
        tar_path=dest,
    )


__all__ = [
    "DIGEST_ALGORITHM",
    "DOCKER_MANIFEST_LIST_MEDIA_TYPE",
    "DOCKER_MANIFEST_MEDIA_TYPE",
    "MANIFEST_ACCEPT",
    "OCI_CONFIG_MEDIA_TYPE",
    "OCI_INDEX_MEDIA_TYPE",
    "OCI_LAYER_MEDIA_TYPE",
    "OCI_LAYOUT_VERSION",
    "OCI_MANIFEST_MEDIA_TYPE",
    "BlobDescriptor",
    "BuiltOciLayout",
    "OciLayout",
    "OciLayoutError",
    "OciTarWriter",
    "blob_member_name",
    "build_oci_layout_tar",
    "canonical_digest",
    "digest_bytes",
    "parse_image_manifest",
    "unique_blob_descriptors",
    "write_layout_trailer",
]
