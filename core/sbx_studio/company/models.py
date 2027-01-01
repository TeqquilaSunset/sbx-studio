"""Модели профиля компании (5.12, FR-REG-14, T-3.14.15).

Профиль — YAML в том же docker-репозитории, что и выпуски; поля плоские
camelCase, как в остальных файлах. Паролей и значений ключей в профиле нет:
`auth` хранилища — только способ входа и имя пользователя, `auth.secret`
провайдера — только ссылка `host`/`env`. Неизвестные поля запрещены
(`CamelModel`, `extra="forbid"`), поэтому лишние `password`, `value`, `token`
в любом блоке дают ошибку проверки, а не пропадают молча.

Проверка записей обхода прокси (`sbx.noProxy`, `app.proxyBypass`) следует
правилам списков хостов библиотеки (`library.validate.check_host_entry`) и
дополнительно допускает суффикс с ведущей точкой (`.domain` — то же, что
`*.domain`). Значение `sbx.telemetry`: `true` — телеметрия включена
(`telemetry.disabled=false` в настройках `sbx`), `false` — выключена;
`null` или отсутствие — не менять.
"""

from __future__ import annotations

import warnings
from datetime import date, datetime
from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import AfterValidator, Field, field_validator, model_validator

from sbx_studio.certificates.parse import detect_secret_material
from sbx_studio.diagnostics.policy_mode import POLICY_MODES
from sbx_studio.library.models import (
    IMAGE_NAME_PATTERN,
    ImageResources,
    StoreAuth,
    StoreFile,
)
from sbx_studio.library.validate import check_host_entry
from sbx_studio.registry.oci_passport import PassportProvider
from sbx_studio.shared.models import CamelModel

#: Допустимые значения режима глобальной политики — те же, что у `sbx policy init`
#: (`diagnostics/policy_mode.py::POLICY_MODES`, `network/policy_mode.py::POLICY_MODES`).
PolicyMode = Literal["deny-all", "allow-all", "balanced"]

#: Имя сертификата удостоверяющего центра — как имя документа библиотеки.
CERTIFICATE_NAME_PATTERN = IMAGE_NAME_PATTERN


def proxy_bypass_entry_problem(entry: str) -> str | None:
    """Правило записи обхода прокси: код проблемы или `None`.

    Допустимы: точный хост, `*.domain`, `**.domain`, суффикс `.domain`, IP и
    CIDR, `хост:порт` — правила `check_host_entry`; ведущая точка проверяется
    как `*.` (для `bypass_from_list` обе формы равнозначны).
    """
    if entry.startswith(".") and len(entry) > 1:
        rule = check_host_entry("*" + entry)
    else:
        rule = check_host_entry(entry)
    return rule[0] if rule is not None else None


def _check_bypass_entry(value: str) -> str:
    problem = proxy_bypass_entry_problem(value)
    if problem is not None:
        raise ValueError(f"invalid proxy bypass entry {value!r}: {problem}")
    return value


BypassEntry = Annotated[str, AfterValidator(_check_bypass_entry)]


def _proxy_url_problem(value: str | None) -> str | None:
    """Проверка адреса прокси: абсолютный http/https URL без учётных данных."""
    if value is None:
        return None
    if not value or value != value.strip() or any(char.isspace() for char in value):
        return "proxy must be a single URL without spaces"
    try:
        parts = urlsplit(value)
        port = parts.port
    except ValueError:
        return "proxy is not a valid URL"
    if parts.scheme.lower() not in ("http", "https"):
        return "proxy URL must use http or https"
    if not parts.hostname:
        return "proxy URL has no host"
    if parts.username is not None or parts.password is not None:
        return "proxy URL must not contain credentials"
    if port is not None and not 1 <= port <= 65535:
        return "proxy URL port is out of range"
    if parts.path not in ("", "/") or parts.query or parts.fragment:
        return "proxy URL must not contain a path, query or fragment"
    return None


class CompanyCertificate(CamelModel):
    """Открытый сертификат удостоверяющего центра: имя и PEM (5.12)."""

    name: str = Field(pattern=CERTIFICATE_NAME_PATTERN)
    pem: str = Field(min_length=1)

    @field_validator("pem")
    @classmethod
    def _public_only(cls, value: str) -> str:
        # Закрытый ключ или PKCS#12 в профиле — запрещены (FR-GEN-05, 5.12).
        if detect_secret_material(value.encode("utf-8", errors="replace")) is not None:
            raise ValueError("certificate must not contain a private key")
        return value


class CompanyStore(CamelModel):
    """Описание хранилища в профиле компании (5.12); пароля в нём нет.

    Поля те же, что у документа `stores/<id>.yaml` (5.9), кроме `schema`:
    `auth` — способ входа и имя пользователя, `file` — для `kind=file`.
    В этой задаче блок информативный: автоматическое подключение хранилищ из
    профиля не делается (T-3.14.16).
    """

    title: str = Field(min_length=1, max_length=120)
    kind: Literal["oci", "file"]
    endpoint: str = Field(min_length=1)
    namespace: str = Field(min_length=1)
    path_prefix: str | None = None
    ca: Annotated[str, Field(pattern=CERTIFICATE_NAME_PATTERN)] | None = None
    file: StoreFile | None = None
    auth: StoreAuth

    @model_validator(mode="after")
    def _file_fields_match_kind(self) -> CompanyStore:
        if self.kind == "file" and self.file is None:
            raise ValueError("file block is required for kind=file")
        if self.kind == "oci" and self.file is not None:
            raise ValueError("file block is only valid for kind=file")
        return self


class CompanySbx(CamelModel):
    """Настройки `sbx` из профиля: прокси, исключения, телеметрия, политика."""

    proxy: str | None = None
    no_proxy: list[BypassEntry] = Field(default_factory=list)
    telemetry: bool | None = None
    policy_mode: PolicyMode | None = None

    @field_validator("proxy")
    @classmethod
    def _valid_proxy(cls, value: str | None) -> str | None:
        problem = _proxy_url_problem(value)
        if problem is not None:
            raise ValueError(problem)
        return value


class CompanyApp(CamelModel):
    """Настройки самого приложения из профиля: обход прокси и ресурсы по умолчанию."""

    proxy_bypass: list[BypassEntry] = Field(default_factory=list)
    # Ресурсы песочниц по умолчанию — ограничения и проверка те же, что у
    # ImageResources (5.2.5): пустой блок `{}` — ошибка проверки.
    default_resources: ImageResources | None = None


# Поле schema перекрывает устаревший метод BaseModel.schema — предупреждение подавляем.
with warnings.catch_warnings():
    warnings.filterwarnings("ignore", message='Field name "schema"')

    class CompanyProfile(CamelModel):
        """Профиль компании (5.12): YAML в хранилище, без паролей и значений ключей."""

        schema: int = 1  # type: ignore[assignment]
        title: str = Field(min_length=1)
        version: str = Field(min_length=1)
        updated_at: str | None = None
        sbx: CompanySbx = Field(default_factory=CompanySbx)
        app: CompanyApp = Field(default_factory=CompanyApp)
        stores: list[CompanyStore] = Field(default_factory=list)
        certificates: list[CompanyCertificate] = Field(default_factory=list)
        providers: list[PassportProvider] = Field(default_factory=list)

        @field_validator("schema")
        @classmethod
        def _supported_schema(cls, value: int) -> int:
            if value != 1:
                raise ValueError(f"unsupported company profile schema: {value}")
            return value

        @field_validator("version", mode="before")
        @classmethod
        def _version_text(cls, value: object) -> object:
            # YAML читает 1.0 числом: версия — свободная строка, не теряем её.
            if isinstance(value, bool):
                return value
            if isinstance(value, int | float):
                return str(value)
            if isinstance(value, datetime | date):
                return value.isoformat()
            return value

        @field_validator("updated_at", mode="before")
        @classmethod
        def _updated_at_text(cls, value: object) -> object:
            # YAML-метка времени без кавычек приходит датой — приводим к строке.
            if isinstance(value, datetime | date):
                return value.isoformat()
            return value

        @field_validator("updated_at")
        @classmethod
        def _updated_at_iso(cls, value: str | None) -> str | None:
            if value is None:
                return None
            try:
                datetime.fromisoformat(value)
            except ValueError as error:
                raise ValueError("updatedAt must be an ISO 8601 date or datetime") from error
            return value


# Значения PolicyMode обязаны совпадать с POLICY_MODES: иначе ошибся бы либо
# словарь режимов, либо схема профиля. Проверка выполняется при импорте модуля.
def _check_policy_modes() -> None:
    from typing import get_args

    if set(get_args(PolicyMode)) != set(POLICY_MODES):
        raise RuntimeError(
            "company.PolicyMode is out of sync with diagnostics.policy_mode.POLICY_MODES"
        )


_check_policy_modes()


__all__ = [
    "CERTIFICATE_NAME_PATTERN",
    "BypassEntry",
    "CompanyApp",
    "CompanyCertificate",
    "CompanyProfile",
    "CompanySbx",
    "CompanyStore",
    "PolicyMode",
    "proxy_bypass_entry_problem",
]
