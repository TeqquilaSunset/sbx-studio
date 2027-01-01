"""Разбор профиля компании из YAML (5.12, FR-REG-14, T-3.14.15).

Комментарии и оформление YAML разбору не мешают. Ошибка формата — одна
кодированная `company.profile_invalid`: в `details` — подробности по полям
(`schema.field_required`, `schema.unknown_field`, `schema.field_invalid`,
`schema.invalid`) или синтаксическая ошибка YAML (`yaml.syntax`), в
`technical` — исходная причина для журнала.
"""

from __future__ import annotations

from typing import Any

from pydantic import ValidationError

from sbx_studio.company.models import CompanyProfile
from sbx_studio.library.yaml_io import (
    YamlDecodeError,
    YamlMultipleDocumentsError,
    YamlReadError,
    load_bytes,
    to_plain,
)
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue
from sbx_studio.shared.text import Params

PROFILE_INVALID_CODE = "company.profile_invalid"


def parse_company_profile(text: str) -> CompanyProfile:
    """Читает и проверяет профиль компании (YAML) — `CompanyProfile`.

    Ошибка разбора, синтаксиса или схемы — `CodeError` с кодом
    `company.profile_invalid`, подробностями в `details` и техническим
    объяснением. Паролей и значений ключей в профиле нет: лишние поля
    отклоняются (`extra="forbid"`).
    """
    try:
        raw = text.encode("utf-8")
    except UnicodeEncodeError as error:
        raise _invalid(
            f"company profile text is not encodable as UTF-8: {error}",
            [Issue(code="schema.invalid", params={"message": "profile text is not UTF-8"})],
        ) from error
    try:
        node, _ = load_bytes(raw)
    except YamlMultipleDocumentsError as error:
        raise _invalid(
            "company profile must contain a single YAML document",
            [
                Issue(
                    code="schema.invalid",
                    params={"message": "profile must contain a single YAML document"},
                )
            ],
        ) from error
    except YamlDecodeError as error:
        raise _invalid(
            f"company profile is not valid UTF-8: {error.message}",
            [Issue(code="schema.invalid", params={"message": error.message})],
        ) from error
    except YamlReadError as error:
        if error.message in ("document is not a mapping", "document is empty"):
            # Не отображение (список, скаляр) или пустой документ.
            raise _invalid(
                f"company profile is not a YAML mapping: {error.message}",
                [Issue(code="schema.invalid", params={"message": error.message})],
            ) from error
        detail = Issue(
            code="yaml.syntax",
            line=error.line,
            column=error.column,
            params={"message": error.message},
        )
        raise _invalid(
            f"company profile YAML syntax error at {error.line}:{error.column}: {error.message}",
            [detail],
        ) from error
    try:
        return CompanyProfile.model_validate(to_plain(node))
    except ValidationError as error:
        details = [_validation_issue(item) for item in error.errors(include_url=False)]
        raise _invalid(
            f"company profile failed validation: {error}",
            details,
        ) from error


def _invalid(technical: str, details: list[Issue]) -> CodeError:
    return CodeError(
        ErrorBody(
            code=PROFILE_INVALID_CODE,
            technical=technical,
            details=details,
        )
    )


def _validation_issue(item: Any) -> Issue:
    """Ошибка Pydantic — подробность с кодом, путём поля и сообщением."""
    loc = item.get("loc", ())
    key = _key_path(loc)
    error_type = str(item.get("type", ""))
    if error_type == "missing":
        code = "schema.field_required"
        params: Params = {}
    elif error_type == "extra_forbidden":
        code = "schema.unknown_field"
        params = {}
    else:
        code = "schema.field_invalid"
        params = {"reason": error_type, "message": str(item.get("msg", ""))}
    return Issue(key=key, code=code, params=params)


def _key_path(loc: Any) -> str | None:
    """Путь поля из `loc` Pydantic: `stores[0].auth.password`."""
    parts: list[str] = []
    for step in loc:
        if isinstance(step, int):
            if parts:
                parts[-1] += f"[{step}]"
            else:
                parts.append(f"[{step}]")
        else:
            parts.append(str(step))
    return ".".join(parts) if parts else None


__all__ = ["PROFILE_INVALID_CODE", "parse_company_profile"]
