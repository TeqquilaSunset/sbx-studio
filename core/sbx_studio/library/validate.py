"""Проверка файлов библиотеки: синтаксис, схема, ссылки, правила значений (10.7.3).

Результат — список `Issue`: файл, ключ, строка, столбец, код, параметры, подсказка.
Интерфейс показывает код рядом с полем и в исходнике (FR-LIB-04, FR-LIB-05).

Схема: ошибка проверки Pydantic превращается в номер строки по позициям узлов
ruamel. Ссылки: группы, провайдеры, сертификаты и инструменты должны существовать;
обратные ссылки для защиты от удаления собирает `refs.py`. Коды предупреждений
перечислены в `WARNING_CODES` — они не делают проверку неудачной.
"""

from __future__ import annotations

import ipaddress
import re
from collections.abc import Iterable
from pathlib import Path
from typing import Any, cast
from urllib.parse import urlsplit

from pydantic import ValidationError
from ruamel.yaml.comments import CommentedBase, CommentedMap, CommentedSeq

from sbx_studio.certificates.parse import detect_secret_material
from sbx_studio.library.models import (
    IMAGE_NAME_PATTERN,
    Image,
    LibraryManifest,
    NetworkGroup,
    Provider,
    Store,
)
from sbx_studio.library.yaml_io import (
    YamlDecodeError,
    YamlReadError,
    has_mixed_newlines,
    load_file,
    to_plain,
)
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import Issue
from sbx_studio.shared.text import Params

# Инструменты, известные ядру, пока каталог инструментов не принёс пакет рендера (WP-1.6).
KNOWN_TOOLS: frozenset[str] = frozenset({"dotnet", "python", "node"})

# Коды, которые не делают проверку неудачной (FR-LIB-04: дубликаты и покрытие — предупреждения).
WARNING_CODES: frozenset[str] = frozenset(
    {"host.duplicate", "host.covered", "volume.inside_workspace"}
)

ENV_NAME_PATTERN = r"^[A-Za-z_][A-Za-z0-9_]*$"

# Размер тома образа: число с единицей ёмкости (2g, 512mb, 1.5 GB).
VOLUME_SIZE_PATTERN = re.compile(r"^\d+(\.\d+)?\s?(b|kb|k|mb|m|gb|g|tb|t)$", re.IGNORECASE)

# Права тома: восьмеричная запись из 3-4 цифр (0755, 755, 1777).
VOLUME_MODE_PATTERN = re.compile(r"^[0-7]{3,4}$")

# Сегмент пространства имён, префикса пути и репозитория хранилища: латинские буквы,
# цифры, точка, дефис и подчёркивание; начинается с буквы или цифры (5.9, T-3.1.1).
STORE_SEGMENT_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")

# Каталог данных Docker: том под ним конфликтует с возможностью dockerd@1 (спецификация китов v3).
DOCKER_DATA_DIR = "/var/lib/docker"

# Рабочая папка агента: том внутри неё закрывает содержимое, пришедшее из образа.
AGENT_HOME = "/home/agent"
AGENT_HOME_PREFIX = "/home/agent/"

KINDS: tuple[str, ...] = ("manifest", "group", "provider", "image", "store", "certificate")
DIR_BY_KIND: dict[str, str] = {
    "manifest": ".",
    "group": "groups",
    "provider": "providers",
    "image": "images",
    "store": "stores",
    "certificate": "certs",
}
MODEL_BY_KIND: dict[str, type[CamelModel]] = {
    "manifest": LibraryManifest,
    "group": NetworkGroup,
    "provider": Provider,
    "image": Image,
    "store": Store,
}


class ValidationResult:
    """Итог проверки: ошибки в ``issues``, предупреждения — в ``warnings``.

    ``ok`` не учитывает предупреждения: они объясняют последствия и не мешают
    сохранить файл (FR-ENV-02, FR-LIB-04).
    """

    def __init__(self, issues: list[Issue], warnings: list[Issue] | None = None) -> None:
        self.issues = issues
        self.warnings = warnings or []

    @property
    def ok(self) -> bool:
        # Проверка успешна, когда все найденные проблемы — предупреждения.
        return all(issue.code in WARNING_CODES for issue in self.issues)

    def __repr__(self) -> str:  # для отладки
        return f"ValidationResult(ok={self.ok}, issues={len(self.issues)})"


def validate_library(root: Path, *, known_tools: Iterable[str] = KNOWN_TOOLS) -> ValidationResult:
    """Проверка всех файлов библиотеки (FR-LIB-05), включая ссылки между файлами."""
    issues: list[Issue] = []
    warnings: list[Issue] = []
    models: dict[str, dict[str, Any]] = {kind: {} for kind in KINDS}
    nodes: dict[str, dict[str, CommentedMap]] = {kind: {} for kind in KINDS}
    present: dict[str, set[str]] = {}
    for kind in KINDS:
        directory = DIR_BY_KIND[kind]
        folder = root if directory == "." else root / directory
        if not folder.is_dir():
            continue
        found = sorted(folder.glob("*.pem" if kind == "certificate" else "*.yaml"))
        present[kind] = {path.stem for path in found}
        if kind == "certificate":
            # Закрытые ключи и PKCS#12 в certs/ не дают сохранить образ и собрать
            # (FR-CRT-10, NFR-SEC-14); содержимое файла в ошибку не попадает.
            for path in found:
                issues.extend(_certificate_secret_issues(root, path))
            continue
        for path in found:
            relative = path.relative_to(root).as_posix()
            issues.extend(_mixed_newlines_issue(relative, path))
            try:
                node, _ = load_file(path)
            except YamlDecodeError as error:
                # Файл вне UTF-8: одна ошибка с файлом, а не падение проверки (10.7.3).
                issues.append(_issue(relative, "file.not_text", params={"message": error.message}))
                continue
            except YamlReadError as error:
                issues.append(
                    _issue(
                        relative,
                        "yaml.syntax",
                        line=error.line,
                        column=error.column,
                        params={"message": error.message},
                    )
                )
                continue
            except OSError as error:
                issues.append(_issue(relative, "yaml.unreadable", params={"message": str(error)}))
                continue
            name = path.stem
            if kind == "image" and re.fullmatch(IMAGE_NAME_PATTERN, name) is None:
                issues.append(_issue(relative, "image.name_invalid", params={"name": name}))
            result = validate_document_result(kind, name, node)
            issues.extend(result.issues)
            warnings.extend(result.warnings)
            model = _validated_model(kind, node)
            if model is not None:
                models[kind][name] = model
                nodes[kind][name] = node
    issues.extend(
        _reference_issues(
            cast("dict[str, Image]", models["image"]),
            nodes["image"],
            cast("dict[str, Provider]", models["provider"]),
            nodes["provider"],
            cast("dict[str, Store]", models["store"]),
            nodes["store"],
            known_groups=present.get("group", set()),
            known_providers=present.get("provider", set()),
            known_certificates=present.get("certificate", set()),
            known_tools=known_tools,
        )
    )
    issues.sort(key=lambda issue: (issue.file or "", issue.line or 0, issue.key or ""))
    warnings.sort(key=lambda issue: (issue.file or "", issue.line or 0, issue.key or ""))
    return ValidationResult(issues, warnings)


def _certificate_secret_issues(root: Path, path: Path) -> list[Issue]:
    """Секретный материал в файле сертификата: ``certificate.private_key``."""
    try:
        raw = path.read_bytes()
    except OSError:
        return []  # недоступный файл не мешает проверке прочих документов
    if detect_secret_material(raw) is None:
        return []
    relative = path.relative_to(root).as_posix()
    return [_issue(relative, "certificate.private_key", params={"name": path.stem})]


def _issue(
    file: str,
    code: str,
    *,
    key: str | None = None,
    line: int | None = None,
    column: int | None = None,
    params: Params | None = None,
    hint: str | None = None,
) -> Issue:
    return Issue(
        file=file, key=key, line=line, column=column, code=code, params=params or {}, hint=hint
    )


def validate_document(kind: str, name: str | None, node: CommentedMap) -> list[Issue]:
    """Проверка одного документа: схема и правила значений (без ссылок на другие файлы).

    Возвращает только ошибки (включая прежние предупреждения-коды схемы):
    предупреждения значений — в ``validate_document_result`` (FR-ENV-02).
    """
    return validate_document_result(kind, name, node).issues


def validate_document_result(kind: str, name: str | None, node: CommentedMap) -> ValidationResult:
    """Проверка одного документа: ошибки и предупреждения раздельно."""
    file = _file_name(kind, name)
    issues = _schema_issues(file, node, MODEL_BY_KIND[kind])
    warnings: list[Issue] = []
    if _validated_model(kind, node) is not None:
        value_issues, value_warnings = _value_rules(kind, name, node)
        issues.extend(value_issues)
        warnings.extend(value_warnings)
    warnings.sort(key=lambda issue: (issue.file or "", issue.line or 0, issue.key or ""))
    return ValidationResult(issues, warnings)


def validate_document_warnings(kind: str, name: str | None, node: CommentedMap) -> list[Issue]:
    """Только предупреждения проверки одного документа (не мешают сохранению)."""
    if _validated_model(kind, node) is None:
        return []
    warnings = _value_rules(kind, name, node)[1]
    warnings.sort(key=lambda issue: (issue.file or "", issue.line or 0, issue.key or ""))
    return warnings


def check_host_entry(entry: str) -> tuple[str, Params] | None:
    """Правило записи хоста (FR-LIB-04): возвращает (код, параметры) или None.

    Допустимы: точный домен, `*.domain` (один уровень), `**.domain`, IPv4/IPv6,
    CIDR, `хост:порт`. Запрещены: схема, путь, пробелы, звёзды внутри имени,
    верхний регистр.
    """
    if entry == "":
        return "host.empty", {}
    if entry != entry.strip():
        return "host.spaces", {"value": entry}
    if "://" in entry:
        return "host.scheme", {"value": entry}
    # IP и CIDR проверяются раньше пути: в CIDR есть слэш.
    try:
        ipaddress.ip_address(entry)
        return None
    except ValueError:
        pass
    try:
        ipaddress.ip_network(entry, strict=False)
        return None
    except ValueError:
        pass
    if "/" in entry:
        return "host.path", {"value": entry}
    host_part = entry
    port: str | None = None
    if entry.startswith("["):
        match = re.match(r"^\[(.+)\]:(\d+)$", entry)
        if match is None:
            return "host.port_invalid", {"value": entry}
        host_part, port = match.group(1), match.group(2)
    elif ":" in entry:
        host_part, _, port = entry.rpartition(":")
        if not port.isdigit():
            return "host.port_invalid", {"value": entry}
    if port is not None and not 1 <= int(port) <= 65535:
        return "host.port_invalid", {"value": entry}
    # Хост после отделения порта может оказаться адресом IPv6 (например, [::1]:443).
    try:
        ipaddress.ip_address(host_part)
        return None
    except ValueError:
        pass
    if entry != entry.lower():
        return "host.uppercase", {"value": entry}
    if host_part.startswith("**."):
        domain = host_part[3:]
    elif host_part.startswith("*."):
        domain = host_part[2:]
    elif "*" in host_part:
        return "host.wildcard_position", {"value": entry}
    else:
        domain = host_part
    if not _is_domain(domain):
        return "host.domain_invalid", {"value": entry}
    return None


def _is_domain(domain: str) -> bool:
    """Домен: метки из букв, цифр и дефисов (включая кириллицу), без дефисов по краям."""
    if not domain:
        return False
    for label in domain.split("."):
        if not 1 <= len(label) <= 63:
            return False
        if label != label.strip("-") or re.fullmatch(r"[\w-]+", label, re.UNICODE) is None:
            return False
    return True


def host_is_covered(entry: str, entries: list[str]) -> bool:
    """Покрыт ли точный хост шаблоном или CIDR из того же списка (предупреждение)."""
    if "*" in entry or "/" in entry:
        return False
    for other in entries:
        if other in (entry, f"*.{entry}", f"**.{entry}"):
            continue
        if other.startswith("*.") and entry.endswith("." + other[2:]):
            return True
        if other.startswith("**.") and entry.endswith("." + other[3:]):
            return True
        if "/" in other:
            try:
                if ipaddress.ip_address(entry) in ipaddress.ip_network(other, strict=False):
                    return True
            except ValueError:
                continue
    return False


# --- Правила значений ---


def _value_rules(
    kind: str, name: str | None, node: CommentedMap
) -> tuple[list[Issue], list[Issue]]:
    """Правила значений документа: (ошибки, предупреждения)."""
    file = _file_name(kind, name)
    if kind == "group":
        return _group_rules(file, node), []
    if kind == "image":
        warnings = _image_env_warnings(file, node) + _image_volume_warnings(file, node)
        return _image_rules(file, node), warnings
    if kind == "store":
        return _store_rules(file, node), []
    return [], []


def _group_rules(file: str, node: CommentedMap) -> list[Issue]:
    issues = _check_host_list(file, node, ["hosts"])
    probe = node.get("probe")
    if probe is not None and re.match(r"^https?://", str(probe)) is None:
        line, column = _find_position(node, ["probe"])
        issues.append(
            _issue(
                file,
                "probe.invalid",
                key="probe",
                line=line,
                column=column,
                params={"value": str(probe)},
            )
        )
    return issues


def _image_rules(file: str, node: CommentedMap) -> list[Issue]:
    issues = _check_host_list(file, node, ["network", "allow"])
    issues.extend(_check_host_list(file, node, ["network", "deny"]))
    env = node.get("env")
    if isinstance(env, CommentedMap):
        seen_env: dict[str, str] = {}
        for key in env:
            key_text = str(key)
            line, column = _find_position(node, ["env", key_text])
            if re.fullmatch(ENV_NAME_PATTERN, key_text) is None:
                issues.append(
                    _issue(
                        file,
                        "env.invalid_name",
                        key=f"env.{key_text}",
                        line=line,
                        column=column,
                        params={"name": key_text},
                    )
                )
            # На Windows имена переменных нечувствительны к регистру: дубликат
            # по нижнему регистру отклоняется до сохранения (FR-ENV-02).
            lowered = key_text.lower()
            first = seen_env.get(lowered)
            if first is not None:
                issues.append(
                    _issue(
                        file,
                        "env.duplicate_name",
                        key=f"env.{key_text}",
                        line=line,
                        column=column,
                        params={"key": key_text, "first": first},
                    )
                )
            else:
                seen_env[lowered] = key_text
    names = _tool_names(node)
    seen: set[str] = set()
    for index, tool in enumerate(names):
        if tool in seen:
            line, column = _find_position(node, ["tools", index])
            issues.append(
                _issue(
                    file,
                    "tool.duplicate",
                    key=f"tools[{index}]",
                    line=line,
                    column=column,
                    params={"value": tool},
                )
            )
        seen.add(tool)
    issues.extend(_image_volume_issues(file, node))
    return issues


def _normalize_volume_path(path: str) -> str:
    """Абсолютный путь POSIX без пустых частей, `.` и хвостового слэша."""
    parts = [part for part in path.split("/") if part not in ("", ".")]
    return "/" + "/".join(parts) if parts else "/"


def volume_path_problem(path: str) -> str | None:
    """Причина непригодности пути тома или ``None``.

    Путь обязан быть абсолютным POSIX, без ``..``, не корнем и не внутри
    каталога данных Docker — там он конфликтует с ``dockerd@1`` (спецификация
    китов v3).
    """
    if not path.startswith("/"):
        return "not_absolute"
    if any(part == ".." for part in path.split("/")):
        return "parent_reference"
    normalized = _normalize_volume_path(path)
    if normalized == "/":
        return "root"
    if normalized == DOCKER_DATA_DIR or normalized.startswith(DOCKER_DATA_DIR + "/"):
        return "docker_data_dir"
    return None


def _volume_size_valid(size: str) -> bool:
    """Размер тома: шаблон ``число+единица`` и значение больше нуля."""
    if VOLUME_SIZE_PATTERN.fullmatch(size) is None:
        return False
    match = re.match(r"\d+(?:\.\d+)?", size)
    return match is not None and float(match.group(0)) > 0


def _image_volume_issues(file: str, node: CommentedMap) -> list[Issue]:
    """Правила томов образа: путь, дубликат, размер, права."""
    volumes = node.get("volumes")
    if not isinstance(volumes, CommentedSeq):
        return []
    issues: list[Issue] = []
    seen: dict[str, int] = {}
    for index, entry in enumerate(volumes):
        if not isinstance(entry, CommentedMap):
            continue
        path = entry.get("path")
        if isinstance(path, str):
            line, column = _find_position(node, ["volumes", index, "path"])
            key = f"volumes[{index}].path"
            if volume_path_problem(path) is not None:
                issues.append(
                    _issue(
                        file,
                        "volume.path_invalid",
                        key=key,
                        line=line,
                        column=column,
                        params={"value": path},
                    )
                )
            normalized = _normalize_volume_path(path)
            first = seen.get(normalized)
            if first is not None:
                issues.append(
                    _issue(
                        file,
                        "volume.duplicate",
                        key=key,
                        line=line,
                        column=column,
                        params={"value": path, "firstAt": f"volumes[{first}].path"},
                    )
                )
            else:
                seen[normalized] = index
        size = entry.get("size")
        if isinstance(size, str) and not _volume_size_valid(size):
            line, column = _find_position(node, ["volumes", index, "size"])
            issues.append(
                _issue(
                    file,
                    "volume.size_invalid",
                    key=f"volumes[{index}].size",
                    line=line,
                    column=column,
                    params={"value": size},
                )
            )
        mode = entry.get("mode")
        if isinstance(mode, str) and VOLUME_MODE_PATTERN.fullmatch(mode) is None:
            line, column = _find_position(node, ["volumes", index, "mode"])
            issues.append(
                _issue(
                    file,
                    "volume.mode_invalid",
                    key=f"volumes[{index}].mode",
                    line=line,
                    column=column,
                    params={"value": mode},
                )
            )
    return issues


def _image_volume_warnings(file: str, node: CommentedMap) -> list[Issue]:
    """Предупреждение: том внутри `/home/agent/` закрывает содержимое этой папки образа."""
    volumes = node.get("volumes")
    if not isinstance(volumes, CommentedSeq):
        return []
    warnings: list[Issue] = []
    for index, entry in enumerate(volumes):
        if not isinstance(entry, CommentedMap):
            continue
        path = entry.get("path")
        if not isinstance(path, str) or volume_path_problem(path) is not None:
            continue
        normalized = _normalize_volume_path(path)
        if normalized == AGENT_HOME or normalized.startswith(AGENT_HOME_PREFIX):
            line, column = _find_position(node, ["volumes", index, "path"])
            warnings.append(
                _issue(
                    file,
                    "volume.inside_workspace",
                    key=f"volumes[{index}].path",
                    line=line,
                    column=column,
                    params={"value": path},
                )
            )
    return warnings


#: Переменные прокси, которые ``sbx`` задаёт в песочнице сам (FR-ENV-02).
PROXY_ENV_NAMES: frozenset[str] = frozenset({"HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY"})

#: Служебные переменные, которые задаёт сам ``sbx`` (справка CLI, раздел 7.4).
SBX_MANAGED_ENV_NAMES: frozenset[str] = frozenset(
    {
        "BASH_ENV",
        "NODE_EXTRA_CA_CERTS",
        "JAVA_TOOL_OPTIONS",
        "PROXY_CA_CERT_B64",
        "SSL_CERT_FILE",
        "REQUESTS_CA_BUNDLE",
    }
)


def _image_env_warnings(file: str, node: CommentedMap) -> list[Issue]:
    """Предупреждения переменных образа: пустое значение, PATH, прокси, служебные sbx."""
    env = node.get("env")
    if not isinstance(env, CommentedMap):
        return []
    warnings: list[Issue] = []
    for key in env:
        key_text = str(key)
        line, column = _find_position(node, ["env", key_text])
        value = env.get(key)
        if value is None or str(value) == "":
            warnings.append(
                _issue(
                    file,
                    "env.empty_value",
                    key=f"env.{key_text}",
                    line=line,
                    column=column,
                    params={"name": key_text},
                )
            )
        upper = key_text.upper()
        warning_code: str | None = None
        if upper == "PATH":
            warning_code = "env.warning.path"
        elif upper in PROXY_ENV_NAMES:
            warning_code = "env.warning.proxy"
        elif upper in SBX_MANAGED_ENV_NAMES:
            warning_code = "env.warning.sbx_managed"
        if warning_code is not None:
            warnings.append(
                _issue(
                    file,
                    warning_code,
                    key=f"env.{key_text}",
                    line=line,
                    column=column,
                    params={"name": key_text},
                )
            )
    return warnings


def _store_text_clean(value: str) -> bool:
    """Строка без пробелов и управляющих символов по краям и внутри."""
    if value == "" or value != value.strip():
        return False
    return not any(
        ch.isspace() or ord(ch) < 32 or ord(ch) == 127 or ch in "\x85\u2028\u2029" for ch in value
    )


def _store_file_endpoint_valid(endpoint: str) -> bool:
    """Базовый адрес файлового хранилища — абсолютный http/https URL без userinfo и хвостов."""
    if not _store_text_clean(endpoint) or "?" in endpoint or "#" in endpoint:
        return False
    try:
        parts = urlsplit(endpoint)
        port = parts.port
    except ValueError:
        return False
    if parts.scheme not in ("http", "https"):
        return False
    if not parts.netloc or not parts.hostname:
        return False
    if parts.username is not None or parts.password is not None:
        return False
    if parts.query or parts.fragment or parts.netloc.endswith(":"):
        return False
    return port is None or 1 <= port <= 65535


def _store_relative_path_valid(value: str, *, allow_leading_slash: bool = False) -> bool:
    """Путь хранилища: непустые сегменты через `/`, без `..`, пробелов и управляющих."""
    if not _store_text_clean(value):
        return False
    if "\\" in value or "?" in value or "#" in value or ".." in value:
        return False
    if value.startswith("/"):
        if not allow_leading_slash:
            return False
        value = value[1:]
    if value == "" or value.endswith("/"):
        return False
    parts = value.split("/")
    if any(part in ("", ".", "..") for part in parts):
        return False
    return all(STORE_SEGMENT_PATTERN.fullmatch(part) is not None for part in parts)


def _store_path_prefix_valid(value: str) -> bool:
    """Префикс пути перед `/v2/`: начинается с `/`, без `..`, пробелов и управляющих."""
    return value.startswith("/") and _store_relative_path_valid(value, allow_leading_slash=True)


def _store_rules(file: str, node: CommentedMap) -> list[Issue]:
    plain = to_plain(node)
    if not isinstance(plain, dict):
        return []
    issues: list[Issue] = []
    kind = plain.get("kind")
    endpoint = plain.get("endpoint")
    if kind == "oci":
        endpoint_text = str(endpoint) if endpoint is not None else ""
        match = re.fullmatch(r"([\w.-]+)(?::(\d{1,5}))?", endpoint_text)
        port = match.group(2) if match else None
        # Порт реестра — как в записи хоста: 1-65535 (5.2.3), не любая комбинация цифр.
        if match is None or (port is not None and not 1 <= int(port) <= 65535):
            line, column = _find_position(node, ["endpoint"])
            issues.append(
                _issue(
                    file,
                    "store.endpoint_invalid",
                    key="endpoint",
                    line=line,
                    column=column,
                    params={"value": endpoint_text},
                )
            )
    elif kind == "file" and isinstance(endpoint, str) and not _store_file_endpoint_valid(endpoint):
        line, column = _find_position(node, ["endpoint"])
        issues.append(
            _issue(
                file,
                "store.endpoint_invalid",
                key="endpoint",
                line=line,
                column=column,
                params={"value": endpoint},
            )
        )
    namespace = plain.get("namespace")
    if isinstance(namespace, str) and not _store_relative_path_valid(namespace):
        line, column = _find_position(node, ["namespace"])
        issues.append(
            _issue(
                file,
                "store.namespace_invalid",
                key="namespace",
                line=line,
                column=column,
                params={"value": namespace},
            )
        )
    path_prefix = plain.get("pathPrefix")
    if (
        isinstance(path_prefix, str)
        and path_prefix != ""
        and not _store_path_prefix_valid(path_prefix)
    ):
        line, column = _find_position(node, ["pathPrefix"])
        issues.append(
            _issue(
                file,
                "store.path_prefix_invalid",
                key="pathPrefix",
                line=line,
                column=column,
                params={"value": path_prefix},
            )
        )
    if kind == "file":
        file_block = plain.get("file")
        if isinstance(file_block, dict):
            repository = file_block.get("repository")
            if isinstance(repository, str) and not _store_relative_path_valid(repository):
                line, column = _find_position(node, ["file", "repository"])
                issues.append(
                    _issue(
                        file,
                        "store.repository_invalid",
                        key="file.repository",
                        line=line,
                        column=column,
                        params={"value": repository},
                    )
                )
    auth = plain.get("auth")
    if isinstance(auth, dict) and auth.get("method") == "anonymous" and auth.get("username"):
        line, column = _find_position(node, ["auth", "username"])
        issues.append(
            _issue(
                file,
                "store.unused_username",
                key="auth.username",
                line=line,
                column=column,
                params={},
            )
        )
    return issues


def _check_host_list(file: str, node: CommentedMap, key_path: list[str]) -> list[Issue]:
    """Правила значений для списка хостов: запись, дубликаты, покрытие шаблоном."""
    parent: Any = node
    for part in key_path[:-1]:
        parent = parent.get(part) if isinstance(parent, CommentedMap) else None
        if parent is None:
            return []
    last = key_path[-1]
    entries = parent.get(last) if isinstance(parent, CommentedMap) else None
    if not isinstance(entries, CommentedSeq):
        return []
    issues: list[Issue] = []
    plain = [str(item) for item in entries]
    seen: dict[str, int] = {}
    for index, value in enumerate(plain):
        line, column = _position(entries, index)
        rule = check_host_entry(value)
        if rule is not None:
            code, params = rule
            issues.append(
                _issue(
                    file,
                    code,
                    key=_key_path(key_path, index),
                    line=line,
                    column=column,
                    params=params,
                )
            )
        if value in seen:
            issues.append(
                _issue(
                    file,
                    "host.duplicate",
                    key=_key_path(key_path, index),
                    line=line,
                    column=column,
                    params={"value": value, "firstAt": _key_path(key_path, seen[value])},
                )
            )
        else:
            seen[value] = index
        if host_is_covered(value, plain):
            issues.append(
                _issue(
                    file,
                    "host.covered",
                    key=_key_path(key_path, index),
                    line=line,
                    column=column,
                    params={"value": value},
                )
            )
    return issues


def _tool_names(node: CommentedMap) -> list[str]:
    """Имена инструментов из записей образа: строка или отображение с одним ключом."""
    tools = node.get("tools")
    names: list[str] = []
    if not isinstance(tools, list):
        return names
    for entry in tools:
        if isinstance(entry, str):
            names.append(entry)
        elif isinstance(entry, dict) and entry:
            names.append(str(next(iter(entry))))
    return names


# --- Ссылки между файлами (FR-LIB-03) ---


def _reference_issues(
    images: dict[str, Image],
    image_nodes: dict[str, CommentedMap],
    providers: dict[str, Provider],
    provider_nodes: dict[str, CommentedMap],
    stores: dict[str, Store],
    store_nodes: dict[str, CommentedMap],
    *,
    known_groups: set[str],
    known_providers: set[str],
    known_certificates: set[str],
    known_tools: Iterable[str],
) -> list[Issue]:
    """Ссылки должны существовать: группы, провайдеры, сертификаты, инструменты."""
    issues: list[Issue] = []
    known = set(known_tools)
    for image_id, image in images.items():
        file = f"images/{image_id}.yaml"
        node = image_nodes.get(image_id)
        if node is None:
            continue
        for position, group_id in enumerate(image.network.groups):
            if group_id not in known_groups:
                issues.append(
                    _ref_issue(
                        file, node, ["network", "groups", position], "group.not_found", group_id
                    )
                )
        for position, cert in enumerate(image.certificates):
            if cert not in known_certificates:
                issues.append(
                    _ref_issue(
                        file, node, ["certificates", position], "certificate.not_found", cert
                    )
                )
        if image.provider and image.provider not in known_providers:
            issues.append(
                _ref_issue(file, node, ["provider"], "provider.not_found", image.provider)
            )
        for position, name in enumerate(_tool_names(node)):
            if name not in known:
                issues.append(_ref_issue(file, node, ["tools", position], "tool.not_found", name))
    for provider_id, provider in providers.items():
        file = f"providers/{provider_id}.yaml"
        node = provider_nodes.get(provider_id)
        if node is None:
            continue
        for position, group_id in enumerate(provider.network.groups):
            if group_id not in known_groups:
                issues.append(
                    _ref_issue(
                        file, node, ["network", "groups", position], "group.not_found", group_id
                    )
                )
        for position, cert in enumerate(provider.certificates):
            if cert not in known_certificates:
                issues.append(
                    _ref_issue(
                        file, node, ["certificates", position], "certificate.not_found", cert
                    )
                )
        model_ids = [model.id for model in provider.models]
        if provider.default_model and provider.default_model not in model_ids:
            line, column = _find_position(node, ["defaultModel"])
            issues.append(
                _issue(
                    file,
                    "provider.default_model_unknown",
                    key="defaultModel",
                    line=line,
                    column=column,
                    params={"value": provider.default_model},
                )
            )
    for store_id, store in stores.items():
        file = f"stores/{store_id}.yaml"
        node = store_nodes.get(store_id)
        if node is None:
            continue
        if store.ca and store.ca not in known_certificates:
            issues.append(_ref_issue(file, node, ["ca"], "certificate.not_found", store.ca))
    return issues


def _ref_issue(
    file: str, node: CommentedMap, path: list[str | int], code: str, value: str
) -> Issue:
    line, column = _find_position(node, path)
    return _issue(
        file,
        code,
        key=_key_path_str(path),
        line=line,
        column=column,
        params={"value": value},
    )


# --- Схема: ошибка Pydantic -> строка по позициям узлов ruamel ---


def _schema_issues(file: str, node: CommentedMap, model: type[CamelModel]) -> list[Issue]:
    try:
        model.model_validate(to_plain(node))
    except ValidationError as error:
        return [_schema_issue(file, node, item) for item in error.errors(include_url=False)]
    return []


def _schema_issue(file: str, node: CommentedMap, error: Any) -> Issue:
    loc = error.get("loc", ())
    key, line, column = _locate(node, loc)
    error_type = str(error.get("type", ""))
    if error_type == "missing":
        code = "schema.field_required"
    elif error_type == "extra_forbidden":
        code = "schema.unknown_field"
    else:
        code = "schema.field_invalid"
    params: Params = {"reason": error_type, "message": str(error.get("msg", ""))}
    value = error.get("input")
    if value is not None and code != "schema.field_required":
        params["value"] = str(value)
    return _issue(file, code, key=key, line=line, column=column, params=params)


def _locate(node: CommentedMap, loc: tuple[Any, ...]) -> tuple[str | None, int | None, int | None]:
    """Проходит по пути ошибки и возвращает (ключ, строка, столбец) узла."""
    key_parts: list[str] = []
    current: Any = node
    line: int | None = None
    column: int | None = None
    for step in loc:
        if isinstance(step, bool):
            break
        if isinstance(step, int) and isinstance(current, CommentedSeq):
            line, column = _position(current, step)
            key_parts.append(f"[{step}]")
            current = current[step] if step < len(current) else None
        elif isinstance(step, str) and isinstance(current, CommentedMap):
            line, column = _position(current, step)
            key_parts.append(str(step))
            current = current.get(step, None)
        else:
            break  # метка варианта объединения (например, тег типа в union)
    return (".".join(key_parts) if key_parts else None), line, column


def _position(collection: Any, step: Any) -> tuple[int | None, int | None]:
    """Позиция ключа или элемента в узле ruamel (в человеческом счёте с 1)."""
    position: tuple[int, int] | None = None
    try:
        if isinstance(collection, CommentedMap):
            position = collection.lc.key(step)
        elif isinstance(collection, CommentedSeq):
            position = collection.lc.item(step)
    except (KeyError, IndexError, TypeError):
        position = None
    if position is not None:
        return position[0] + 1, position[1] + 1
    # Ключа или элемента нет (ошибка missing): позиция самого отображения/списка.
    if isinstance(collection, CommentedBase):
        line = getattr(collection.lc, "line", None)
        column = getattr(collection.lc, "col", None)
        if isinstance(line, int) and isinstance(column, int):
            return line + 1, column + 1
    return None, None


def _find_position(node: CommentedMap, path: list[str | int]) -> tuple[int | None, int | None]:
    """Позиция последнего ключа/элемента по пути; None, если путь не найден."""
    current: Any = node
    line: int | None = None
    column: int | None = None
    for step in path:
        line, column = _position(current, step)
        if isinstance(current, CommentedMap):
            current = current[step] if isinstance(step, str) and step in current else None
        elif isinstance(current, CommentedSeq) and isinstance(step, int) and step < len(current):
            current = current[step]
        else:
            current = None
        if current is None:
            break
    return line, column


def _validated_model(kind: str, node: CommentedMap) -> CamelModel | None:
    try:
        return MODEL_BY_KIND[kind].model_validate(to_plain(node))
    except ValidationError:
        return None


def _mixed_newlines_issue(relative: str, path: Path) -> list[Issue]:
    if has_mixed_newlines(path.read_bytes()):
        return [
            _issue(
                relative,
                "yaml.mixed_newlines",
                params={"message": "file mixes CRLF and LF line endings"},
            )
        ]
    return []


def _key_path(base: list[str], index: int) -> str:
    return ".".join(base) + f"[{index}]"


def _key_path_str(path: list[str | int]) -> str:
    parts: list[str] = []
    for step in path:
        parts.append(f"[{step}]" if isinstance(step, int) else str(step))
    return ".".join(parts).replace(".[", "[")


def _file_name(kind: str, name: str | None) -> str:
    if kind == "manifest":
        return "library.yaml"
    if name is None:
        return DIR_BY_KIND[kind]
    return f"{DIR_BY_KIND[kind]}/{name}.yaml"


__all__ = [
    "AGENT_HOME_PREFIX",
    "DIR_BY_KIND",
    "DOCKER_DATA_DIR",
    "KNOWN_TOOLS",
    "MODEL_BY_KIND",
    "PROXY_ENV_NAMES",
    "SBX_MANAGED_ENV_NAMES",
    "VOLUME_MODE_PATTERN",
    "VOLUME_SIZE_PATTERN",
    "WARNING_CODES",
    "ValidationResult",
    "check_host_entry",
    "host_is_covered",
    "validate_document",
    "validate_document_result",
    "validate_document_warnings",
    "validate_library",
    "volume_path_problem",
]
