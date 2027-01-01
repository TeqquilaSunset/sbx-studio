"""Паспорт выпуска из образа библиотеки и обратное описание образа (T-3.1.6, T-3.14.7).

`release_passport_for_image` собирает `ReleasePassport` схемы 2 (5.9.1, 11.5.2)
по документу `images/<id>.yaml` текущей библиотеки: образ, версия, название,
агент, порт сервера, эффективные разрешённые хосты (тот же сборщик, что у
`GET /images/{id}/hosts`), имена переменных окружения (без значений), провайдер,
имена сертификатов, версии `sbx` и схемы, дата, размер и сумма тара; схема 2
добавляет описание провайдера образа, открытые сертификаты (PEM) сертификатов
образа и провайдера, рекомендуемые ресурсы и постоянные тома образа. Значений
ключей в паспорте нет:
`env` — только имена, описание провайдера хранит лишь ссылку `auth.secret.host`/
`env`, а сертификаты — открытые части.

Для OCI-реестра паспорт кодируется подписями `io.sbx-studio.*`
(`oci_passport.py`), для файлового хранилища — файлом `manifest.json`:
`manifest_json_for_passport` отдаёт плоский словарь camelCase-полей модели
(`ReleasePassport.model_dump(by_alias=True)`), как у `TarPassport`.

Обратный путь — `image_document_from_passport`: документ `images/<образ>.yaml`,
из которого собирается профиль запуска. Разрешённые хосты паспорта кладутся
прямо в `network.allow` образа (сеть без групп), открытые дубликаты, покрытые
шаблоном, отбрасываются, чтобы документ прошёл проверку. Паспорт схемы 2
переносит провайдера (когда он один или явно назван), имена сертификатов из
`certificatePems` (или `certificates`), имена `env` с пустыми значениями
(`env.empty_value` — предупреждение, а не ошибка), ресурсы и тома (`volumes`).
Схема 1 читается как прежде: провайдер, сертификаты, `env` и тома не
переносятся. `ensure_image_from_passport`
создаёт недостающие документы провайдеров и файлы сертификатов из паспорта
(существующие не перезаписываются), затем пишет документ образа и не
перезаписывает существующий образ.

Коды ошибок — существующие: `render.image_not_found`, `image.name_invalid`,
`library.validation_failed`, `library.file_changed`, `provider.name_invalid`,
`library.path_escape`.
"""

from __future__ import annotations

import re
from typing import Any, cast

from sbx_studio.library.models import IMAGE_NAME_PATTERN, Image, Provider
from sbx_studio.library.service import DOCUMENT_NAME_PATTERN, Library, LibraryService
from sbx_studio.library.validate import host_is_covered, validate_document
from sbx_studio.library.yaml_io import new_map
from sbx_studio.network.hosts import effective_hosts
from sbx_studio.pipeline.models import TarPassport
from sbx_studio.registry.oci_passport import (
    PassportCertificate,
    PassportProvider,
    ReleasePassport,
)
from sbx_studio.render.ports import GroupSource, ProviderSource
from sbx_studio.shared.models import format_utc, utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue

#: Версия схемы документа образа (`schema: 1`, 5.2.5).
IMAGE_SCHEMA_VERSION = 1

#: Версия схемы паспорта выпуска (5.9.1): 2 — провайдеры, сертификаты, ресурсы.
PASSPORT_SCHEMA_VERSION = 2


def network_allow_for_image(bound: Library, image: Image) -> list[str]:
    """Эффективные разрешённые хосты образа: общий сборщик с `GET /images/{id}/hosts`.

    Группы образа и провайдера, отдельные хосты, службы хоста и домены рецептов
    агента и инструментов сводятся тем же `effective_hosts`, что и `allow` в
    `kit.yaml`; список отсортирован и без дублей.
    """
    return _network_allow(bound, image, _provider_for_image(bound, image))


def _network_allow(bound: Library, image: Image, provider_model: Provider | None) -> list[str]:
    group_ids = list(image.network.groups)
    provider: ProviderSource | None = None
    if provider_model is not None and image.provider is not None:
        provider = ProviderSource(image.provider, provider_model)
        for group_id in provider_model.network.groups:
            if group_id not in group_ids:
                group_ids.append(group_id)
    groups = [
        GroupSource(group_id, bound.read_document("group", group_id).model)
        for group_id in group_ids
    ]
    hosts = effective_hosts(image, groups, provider=provider)
    return sorted(entry.host for entry in hosts)


def _provider_for_image(bound: Library, image: Image) -> Provider | None:
    """Документ провайдера образа; нет провайдера — `None`."""
    if not image.provider:
        return None
    return cast(Provider, bound.read_document("provider", image.provider).model)


def release_passport_for_image(
    library: Library | LibraryService,
    image_id: str,
    *,
    version: str | None = None,
    sbx_version: str | None = None,
    library_schema: int = 1,
    size: int | None = None,
    sha256: str | None = None,
) -> ReleasePassport:
    """Паспорт выпуска образа библиотеки схемы 2 (5.9.1).

    `version` по умолчанию — версия из документа образа; `size` и `sha256` —
    параметры тара (для OCI-выпуска могут быть `None`). Дата — текущее время
    UTC ISO 8601 с миллисекундами, как в остальных файлах (10.9).
    """
    bound = _bound_library(library)
    image = _library_image(bound, image_id)
    provider = _provider_for_image(bound, image)
    return ReleasePassport(
        schema=PASSPORT_SCHEMA_VERSION,
        image=image_id,
        version=version if version is not None else image.version,
        title=image.title,
        agent_kind=image.agent.kind,
        agent_release=image.agent.release,
        server_port=image.server.port,
        network_allow=_network_allow(bound, image, provider),
        env=sorted(image.env),
        provider=image.provider,
        certificates=list(image.certificates),
        sbx_version=sbx_version,
        library_schema=library_schema,
        created_at=format_utc(utcnow()),
        size=size,
        sha256=sha256,
        providers=(
            [_passport_provider(image.provider, provider)]
            if provider is not None and image.provider is not None
            else []
        ),
        certificate_pems=_certificate_pems(bound, _passport_certificate_names(image, provider)),
        resources=image.resources.model_copy() if image.resources is not None else None,
        volumes=[volume.model_copy(deep=True) for volume in image.volumes],
    )


def _passport_provider(provider_id: str, provider: Provider) -> PassportProvider:
    """Описание провайдера для паспорта: документ 5.2.3 с идентификатором-именем файла."""
    data = provider.model_dump(by_alias=True, exclude_none=True)
    data["id"] = provider_id
    return PassportProvider.model_validate(data)


def _passport_certificate_names(image: Image, provider: Provider | None) -> list[str]:
    """Сертификаты образа и провайдера без дублей: сначала образа, потом провайдера."""
    names: list[str] = []
    seen: set[str] = set()
    candidates = list(image.certificates)
    if provider is not None:
        candidates.extend(provider.certificates)
    for name in candidates:
        if name not in seen:
            seen.add(name)
            names.append(name)
    return names


def _certificate_pems(bound: Library, names: list[str]) -> list[PassportCertificate]:
    """Содержимое `certs/<имя>.pem` как текст; отсутствующий файл не выдумывается."""
    pems: list[PassportCertificate] = []
    for name in names:
        try:
            raw = bound.read_certificate(name)
        except CodeError as error:
            if error.body.code == "file.not_found":
                continue  # ссылка на отсутствующий файл: содержимого нет, не придумываем
            raise
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError:
            continue  # не текст PEM — в паспорт не попадает
        pems.append(PassportCertificate(name=name, pem=text))
    return pems


def release_passport_from_tar_passport(passport: TarPassport) -> ReleasePassport:
    """Паспорт из файла тара в модели реестрового паспорта выпуска (5.9.1)."""
    return ReleasePassport(
        schema=passport.schema,
        image=passport.image,
        version=passport.version,
        title=passport.title,
        agent_kind=passport.agent_kind,
        agent_release=passport.agent_release,
        server_port=passport.server_port,
        network_allow=list(passport.network_allow),
        env=list(passport.env),
        provider=passport.provider,
        certificates=list(passport.certificates),
        sbx_version=passport.sbx_version,
        library_schema=passport.library_schema,
        created_at=format_utc(passport.created_at),
        size=passport.size,
        sha256=passport.sha256,
    )


def save_image_from_passport(
    library: Library | LibraryService,
    passport: ReleasePassport,
    *,
    replace: bool = False,
) -> tuple[str, bool]:
    """Создаёт или обновляет `images/<образ>.yaml` из паспорта выпуска.

    Возвращает `(image_id, created)`; `created=False` — существующий образ
    обновлён при `replace=True`. Существующий образ без `replace` не
    перезаписывается — `image.already_exists` с именем образа.
    """
    bound = _bound_library(library)
    name = passport.image
    exists = False
    existing_hash: str | None = None
    try:
        existing = bound.read_document("image", name, check_changes=False)
    except CodeError as error:
        if error.body.code == "file.not_found":
            exists = False
        elif error.body.code in ("file.invalid", "file.unreadable"):
            exists = True  # файл есть, но испорчен — заменяем только по replace
        else:
            raise
    else:
        exists = True
        existing_hash = existing.hash
    if exists:
        if not replace:
            raise _image_already_exists(name)
        document = image_document_from_passport(passport)
        _ensure_passport_assets(bound, passport)
        if existing_hash is None:
            try:
                bound.delete_document("image", name)
            except CodeError as error:
                if error.body.code != "file.not_found":
                    raise
            bound.write_document("image", name, document, None)
        else:
            bound.write_document("image", name, document, existing_hash)
        return name, False
    created_name, created = ensure_image_from_passport(bound, passport)
    if not created:
        raise _image_already_exists(created_name)
    return created_name, created


def manifest_json_for_passport(passport: ReleasePassport) -> dict[str, Any]:
    """Документ `manifest.json` файлового хранилища (5.9.1).

    Плоские поля паспорта в camelCase — ровно `ReleasePassport.model_dump(by_alias=True)`;
    `FileStoreClient.publish` сверяет по ним `sha256`, `size`, `image` и `version`.
    """
    return passport.model_dump(by_alias=True)


def image_document_from_passport(passport: ReleasePassport) -> dict[str, Any]:
    """Документ `images/<образ>.yaml`, пригодный для запуска профиля.

    Хосты `network.allow` без групп; открытые дубликаты, покрытые шаблоном или
    CIDR из того же списка, опускаются (политика не меняется, проверка не ругается).
    Паспорт схемы 2 (или с заполненными новыми полями) переносит провайдера,
    имена сертификатов из `certificatePems` (или `certificates`), имена `env` с
    пустыми значениями и ресурсы. Схема 1 ведёт себя как прежде: провайдер,
    сертификаты и `env` не переносятся — в паспорте только имена.
    """
    agent: dict[str, Any] = {"kind": passport.agent_kind}
    if passport.agent_kind == "opencode" and passport.agent_release:
        agent["release"] = passport.agent_release
    document: dict[str, Any] = {
        "schema": IMAGE_SCHEMA_VERSION,
        "title": passport.title or passport.image,
        "version": passport.version,
        "agent": agent,
    }
    allow = _allowed_hosts(passport.network_allow)
    if allow:
        document["network"] = {"allow": allow}
    if passport.server_port is not None:
        document["server"] = {"port": passport.server_port}
    if _is_schema2(passport):
        _apply_schema2_content(document, passport)
    issues = validate_document("image", passport.image, new_map(document))
    if issues:
        raise CodeError(
            ErrorBody(
                code="library.validation_failed",
                params={"file": f"images/{passport.image}.yaml"},
                details=list(issues),
                technical="release passport cannot be represented as a valid image document",
            )
        )
    return document


def _is_schema2(passport: ReleasePassport) -> bool:
    """Паспорт схемы 2 или с заполненными новыми полями (T-3.14.7, T-3.14.11)."""
    return (
        passport.schema >= PASSPORT_SCHEMA_VERSION
        or bool(passport.providers)
        or bool(passport.certificate_pems)
        or passport.resources is not None
        or bool(passport.volumes)
    )


def _apply_schema2_content(document: dict[str, Any], passport: ReleasePassport) -> None:
    provider = _provider_id_from_passport(passport)
    if provider is not None:
        document["provider"] = provider
    certificates = _certificate_names_from_passport(passport)
    if certificates:
        document["certificates"] = certificates
    env = _env_from_passport(passport.env)
    if env:
        document["env"] = env
    if passport.resources is not None:
        document["resources"] = passport.resources.model_dump(by_alias=True, exclude_none=True)
    if passport.volumes:
        document["volumes"] = [
            volume.model_dump(by_alias=True, exclude_none=True) for volume in passport.volumes
        ]


def _provider_id_from_passport(passport: ReleasePassport) -> str | None:
    """Провайдер образа по паспорту: только однозначный выбор, иначе не угадываем."""
    ids = [provider.id for provider in passport.providers]
    if not ids:
        return None
    if passport.provider is not None:
        return passport.provider if passport.provider in ids else None
    if len(ids) == 1:
        return ids[0]
    return None


def _certificate_names_from_passport(passport: ReleasePassport) -> list[str]:
    """Имена сертификатов: из `certificatePems`, а без них — из `certificates`."""
    if passport.certificate_pems:
        candidates = [item.name for item in passport.certificate_pems]
    else:
        candidates = list(passport.certificates)
    names: list[str] = []
    for name in candidates:
        if name and name not in names:
            names.append(name)
    return names


def _env_from_passport(names: list[str]) -> dict[str, str]:
    """Имена переменных образа с пустыми значениями; проверка ловит недопустимые имена."""
    return dict.fromkeys(names, "")


def ensure_image_from_passport(
    library: Library | LibraryService, passport: ReleasePassport
) -> tuple[str, bool]:
    """Создаёт `images/<образ>.yaml` из паспорта, если файла ещё нет.

    Возвращает `(image_id, created)`. Существующий файл (в том числе несовпадающий
    или испорченный) не перезаписывается — результат `(image_id, False)`.
    Недостающие документы провайдеров и файлы сертификатов паспорта создаются до
    записи образа; существующие файлы не перезаписываются.
    """
    bound = _bound_library(library)
    name = passport.image
    try:
        bound.read_document("image", name, check_changes=False)
    except CodeError as error:
        if error.body.code == "file.not_found":
            pass
        elif error.body.code in ("file.invalid", "file.unreadable"):
            return name, False  # файл уже есть, но испорчен — не затираем
        else:
            raise
    else:
        return name, False
    document = image_document_from_passport(passport)
    _ensure_passport_assets(bound, passport)
    try:
        bound.write_document("image", name, document, None)
    except CodeError as error:
        if error.body.code == "library.file_changed":
            return name, False  # файл появился между проверкой и записью
        raise
    return name, True


def _ensure_passport_assets(bound: Library, passport: ReleasePassport) -> None:
    """Провайдеры и сертификаты паспорта в библиотеке: недостающее создаётся."""
    for provider in passport.providers:
        _ensure_provider(bound, provider)
    for certificate in passport.certificate_pems:
        _ensure_certificate(bound, certificate)


def _ensure_provider(bound: Library, provider: PassportProvider) -> None:
    try:
        bound.read_document("provider", provider.id, check_changes=False)
    except CodeError as error:
        if error.body.code == "file.not_found":
            pass
        elif error.body.code in ("file.invalid", "file.unreadable"):
            return  # существующий файл не перезаписываем
        else:
            raise
    else:
        return
    # Идентификатор провайдера — имя файла `providers/<id>.yaml`, в документ он не пишется (5.2.3).
    data = provider.model_dump(by_alias=True, exclude_none=True, exclude={"id"})
    try:
        bound.write_document("provider", provider.id, data, None)
    except CodeError:
        raise
    except OSError as error:
        raise _asset_write_failed(f"providers/{provider.id}.yaml", type(error).__name__) from error


def _ensure_certificate(bound: Library, certificate: PassportCertificate) -> None:
    relative = f"certs/{certificate.name}.pem"
    if re.fullmatch(DOCUMENT_NAME_PATTERN, certificate.name) is None:
        raise _asset_write_failed(relative, "invalid certificate name")
    if bound.certificate_path(certificate.name).is_file():
        return  # существующий файл не перезаписываем
    try:
        bound.write_certificate(certificate.name, certificate.pem.encode("utf-8"))
    except CodeError:
        raise
    except OSError as error:
        raise _asset_write_failed(relative, type(error).__name__) from error


def _asset_write_failed(file: str, reason: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="library.validation_failed",
            params={"file": file},
            details=[Issue(file=file, code="file.unreadable", params={"file": file})],
            technical=f"cannot write release asset {file}: {reason}",
        )
    )


def _bound_library(library: Library | LibraryService) -> Library:
    """Привязанная библиотека: `Library` как есть, у `LibraryService` — текущая."""
    if isinstance(library, LibraryService):
        return library.current()
    return library


def _library_image(bound: Library, image_id: str) -> Image:
    """Описание образа библиотеки; неизвестный или неверное имя — `render.image_not_found`."""
    if re.fullmatch(IMAGE_NAME_PATTERN, image_id) is None:
        raise _image_not_found(image_id)
    try:
        document = bound.read_document("image", image_id)
    except (CodeError, OSError) as error:
        raise _image_not_found(image_id) from error
    return cast(Image, document.model)


def _allowed_hosts(hosts: list[str]) -> list[str]:
    """Уникальные хосты по порядку без точных записей, покрытых шаблоном или CIDR."""
    ordered = sorted({host for host in hosts if host})
    return [host for host in ordered if not host_is_covered(host, ordered)]


def _image_not_found(name: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="render.image_not_found",
            params={"name": name},
            technical=f"image {name} not found",
        )
    )


def _image_already_exists(name: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="image.already_exists",
            params={"name": name},
            technical=f"image {name} already exists in the library",
        )
    )


__all__ = [
    "IMAGE_SCHEMA_VERSION",
    "PASSPORT_SCHEMA_VERSION",
    "ensure_image_from_passport",
    "image_document_from_passport",
    "manifest_json_for_passport",
    "network_allow_for_image",
    "release_passport_for_image",
    "release_passport_from_tar_passport",
    "save_image_from_passport",
]
