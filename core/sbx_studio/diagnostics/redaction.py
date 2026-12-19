"""Сокрытие секретов и личных данных в текстах диагностического архива (NFR-SEC, NFR-OBS-04).

Каждое текстовое содержимое, попадающее в архив, проходит три слоя:

1. сокрытие секретов — значения, зарегистрированные в ``SecretScrubber``
   (память операции), плюс паттерны ключей и токенов по виду, как у утилиты
   записи ``tools/record_sbx.py`` (``sk-…``, ``ghp_…``, ``github_pat_…``,
   ``dckr_pat_…``, JWT, длинные hex и base64);
2. маскирование личных данных — домашний каталог (все формы записи, как в
   ``platform/paths.py::mask_home`` и утилите записи), имя пользователя,
   имя машины, адреса почты, MAC и IP кроме петлевых;
3. по запросу — маска учётных данных в адресах (``scheme://user:password@host``)
   и в строковых значениях по ключам вида ``token``/``password``/``api_key``…

Функции без состояния; правило каждого вида возвращается со счётчиком замен —
шаг ``redact`` операции показывает в ``detail``, что и сколько раз скрыто.
Двоичные данные в архив не попадают: содержимое собирается текстом.
"""

from __future__ import annotations

import os
import re

from sbx_studio.diagnostics.sbx_settings import MASK
from sbx_studio.shared.scrubber import SecretScrubber

#: Замены по видам: ключи, пути, персона, адреса, учётные данные в значениях.
REDACTION_KINDS = ("key", "home", "user", "host", "email", "mac", "ip", "credentials")

#: Домашний каталог в текстах архива заменяется на ``%USERPROFILE%`` —
#: та же форма, что в остальных текстах приложения (``platform/paths.py``).
HOME_TOKEN = "%USERPROFILE%"

#: Паттерны ключей и токенов по виду (без учёта зарегистрированных значений).
#: Хеш-суммы образов (``sha256:…``) сохраняются — это идентификаторы, не секреты.
_SECRET_PATTERN = re.compile(
    "|".join(
        (
            r"(?P<digest>\bsha(?:256|384|512|1):[0-9a-fA-F]{16,})",
            r"(?P<key>\b(?:sk-(?:proj-|svcacct-|ant-)?[A-Za-z0-9_-]{8,}"
            r"|gh[pousr]_[A-Za-z0-9]{16,}"
            r"|github_pat_[A-Za-z0-9_]{16,}"
            r"|dckr_pat_[A-Za-z0-9_-]{8,}"
            r"|xox[bpars]-[A-Za-z0-9-]{10,}"
            r"|AKIA[0-9A-Z]{16}"
            r"|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}))",
            r"(?P<key_blob>\b[0-9a-fA-F]{20,}\b|\b[A-Za-z0-9+/]{40,}={0,3})",
        )
    )
)

_EMAIL_PATTERN = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
_MAC_PATTERN = re.compile(r"\b[0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5}\b")
_IP_PATTERN = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b")
#: Петлевые и служебные адреса не несут персональных данных и остаются.
_IP_KEEP = frozenset({"127.0.0.1", "0.0.0.0", "255.255.255.255"})

#: Пароль в адресе с учётными данными: ``scheme://user:password@host``.
_CREDENTIAL_URL_PATTERN = re.compile(r"(?i)\b([a-z][a-z0-9+.-]*://[^:/@\s]+:)([^@/\s]+)(@)")

#: Строковое значение по чувствительному ключу внутри JSON: ``"password": "…"``.
_CREDENTIAL_JSON_PATTERN = re.compile(
    r"(?i)(\"(?:token|secret|password|passwd|api_key|apikey|authorization|cookie)\"\s*:\s*\")"
    r"([^\"]*)"
    r"(\")"
)


def _personal_rules() -> list[tuple[re.Pattern[str], str, str]]:
    """Правила персональных данных из окружения: (шаблон, замена, вид).

    Домашний каталог — во всех формах записи: как есть, с прямыми и обратными
    слэшами, с удвоенными слэшами JSON-вывода и в формах Git Bash/WSL; после
    каталога требуется граница пути. Имя пользователя и имя машины — из
    окружения процесса, без хардкода.
    """
    rules: list[tuple[re.Pattern[str], str, str]] = []
    home = os.environ.get("USERPROFILE") or os.path.expanduser("~") or ""
    if home and len(home) > 3:
        home_norm = home.replace("\\", "/")
        home_back = home_norm.replace("/", "\\")
        variants = (
            (home, HOME_TOKEN),
            (home_norm, HOME_TOKEN.replace("\\", "/")),
            (home_back, HOME_TOKEN),
            (home.replace("\\", "\\\\"), HOME_TOKEN.replace("\\", "\\\\")),
        )
        seen: set[str] = set()
        for variant, replacement in variants:
            if variant in seen:
                continue
            seen.add(variant)
            rules.append(
                (
                    re.compile(re.escape(variant) + r"(?![A-Za-z0-9_.-])", re.IGNORECASE),
                    replacement,
                    "home",
                )
            )
        match = re.match(r"^([A-Za-z]):[/\\](?:Users|Documents and Settings)[/\\](.+)$", home)
        if match:
            drive = match.group(1).lower()
            tail = match.group(2).replace("\\", "/").rstrip("\\/")
            for prefix in (f"/{drive}/Users/{tail}", f"/mnt/{drive}/Users/{tail}"):
                rules.append(
                    (
                        re.compile(re.escape(prefix) + r"(?![A-Za-z0-9_.-])", re.IGNORECASE),
                        f"/{drive}/Users/User",
                        "home",
                    )
                )
    for source, kind in (
        ("USERNAME", "user"),
        ("USER", "user"),
        ("COMPUTERNAME", "host"),
        ("HOSTNAME", "host"),
        ("USERDOMAIN", "host"),
    ):
        value = os.environ.get(source) or ""
        # «user»/«host» слишком короткие и общие, чтобы заменять по виду.
        if len(value) >= 2:
            rules.append(
                (
                    re.compile(r"\b" + re.escape(value) + r"\b", re.IGNORECASE),
                    "User" if kind == "user" else "[REDACTED:host]",
                    kind,
                )
            )
    return rules


def redact_text(
    text: str,
    *,
    scrubber: SecretScrubber | None = None,
    credentials: bool = False,
) -> tuple[str, dict[str, int]]:
    """Скрывает секреты и личные данные; возвращает текст и счётчики замен по видам.

    ``credentials=True`` дополнительно маскирует пароли в адресах и строковые
    значения по чувствительным ключам (часть ``sbx_settings`` архива).
    """
    counts: dict[str, int] = {}

    def count(kind: str, number: int) -> None:
        if number:
            counts[kind] = counts.get(kind, 0) + number

    # 1. Зарегистрированные значения операции — scrubber сам знает свои виды.
    if scrubber is not None and scrubber.contains_registered(text):
        hidden = scrubber.hide(text)
        if hidden != text:
            count("key", 1)
        text = hidden

    # 1а. Ключи и токены по виду; хеш-суммы образов остаются.
    def _sub_secret(match: re.Match[str]) -> str:
        if match.group("digest") is not None:
            return match.group(0)
        return "[REDACTED:key]"

    text, number = _SECRET_PATTERN.subn(_sub_secret, text)
    count("key", number)

    # 2. Учётные данные в адресах и JSON-значениях — до персональных данных:
    # иначе адрес с паролем маскируется как адрес почты, а не как пароль.
    if credentials:
        text, number = _CREDENTIAL_URL_PATTERN.subn(r"\1" + MASK + r"\3", text)
        count("credentials", number)
        text, number = _CREDENTIAL_JSON_PATTERN.subn(r"\1" + MASK + r"\3", text)
        count("credentials", number)

    # 3. Персональные данные.
    for pattern, replacement, kind in _personal_rules():
        text, number = pattern.subn(replacement, text)
        count(kind, number)
    text, number = _EMAIL_PATTERN.subn("[REDACTED:email]", text)
    count("email", number)
    text, number = _MAC_PATTERN.subn("[REDACTED:mac]", text)
    count("mac", number)

    replaced_ip = 0

    def _sub_ip(match: re.Match[str]) -> str:
        nonlocal replaced_ip
        value = match.group(0)
        if value in _IP_KEEP:
            return value
        replaced_ip += 1
        return "[REDACTED:ip]"

    text = _IP_PATTERN.sub(_sub_ip, text)
    count("ip", replaced_ip)
    return text, counts


__all__ = ["HOME_TOKEN", "REDACTION_KINDS", "redact_text"]
