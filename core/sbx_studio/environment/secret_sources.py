"""Источники ключа и импорт: коды и границы (FR-SEC-06, FR-SEC-07, FR-SEC-08).

Источник ключа — одно из четырёх (форма SC-16): ``value`` — значение из поля,
``env`` — переменная окружения хоста (значение читается процессом ядра и в
ответах, журнале и аргументах процессов не появляется), ``command`` — команда,
``ref`` — ссылка на хранилище (1Password ``op://`` или AWS Secrets Manager).

Операции: ``secret.set`` (пользовательский и сервисный ключ, любой источник),
``secret.oauth`` (OAuth в псевдотерминале, только ``openai`` и глобальная
область), ``secret.import`` (импорт выбранных переменных окружения и пакетная
настройка из файла). Шаги импорта — те же, что у ``secret.set``: ``check`` →
``set`` → ``verify``.
"""

from __future__ import annotations

from typing import Literal

SecretSourceKind = Literal["value", "env", "command", "ref"]
SOURCE_KINDS: tuple[str, ...] = ("value", "env", "command", "ref")

SERVICE_UNKNOWN_CODE = "secret.service_unknown"
SERVICE_EXISTS_CODE = "secret.service_exists"
OAUTH_UNSUPPORTED_CODE = "secret.oauth_unsupported"
SOURCE_INVALID_CODE = "secret.source_invalid"
SOURCE_UNAVAILABLE_CODE = "secret.source_unavailable"

IMPORT_TOO_LARGE_CODE = "secret.import_too_large"
IMPORT_INVALID_CODE = "secret.import_invalid"
IMPORT_NOTHING_CODE = "secret.import_nothing"
IMPORT_FAILED_CODE = "secret.import_failed"

#: Статус записи в предпросмотре импорта: новая, обновление существующей
#: (те же хосты и переменная), конфликт (переменная занята другими хостами),
#: ошибка разбора или проверки.
ImportStatus = Literal["new", "update", "conflict", "invalid"]
IMPORT_STATUSES: frozenset[str] = frozenset({"new", "update", "conflict", "invalid"})

#: Шаги операции ``secret.oauth`` и коды заголовков шагов.
OAUTH_STEPS: tuple[str, ...] = ("start", "wait", "verify")
OAUTH_STEP_TITLES: dict[str, str] = {
    "start": "step.secret_oauth.start",
    "wait": "step.secret_oauth.wait",
    "verify": "step.secret_oauth.verify",
}

#: Предел файла пакетной настройки, байт.
IMPORT_MAX_BYTES = 64 * 1024

#: Коды службы, означающие неверный запрос (400).
SOURCE_VALIDATION_CODES = frozenset(
    {
        SERVICE_UNKNOWN_CODE,
        OAUTH_UNSUPPORTED_CODE,
        SOURCE_INVALID_CODE,
        SOURCE_UNAVAILABLE_CODE,
        "secret.invalid_spec",
        IMPORT_TOO_LARGE_CODE,
        IMPORT_INVALID_CODE,
        IMPORT_NOTHING_CODE,
    }
)
SOURCE_CONFLICT_CODES = frozenset({SERVICE_EXISTS_CODE})

#: Заголовки операций-вариантов: тип один (``secret.set``, ``secret.import``),
#: а заголовок зависит от того, что записывается.
SET_SERVICE_TITLE_CODE = "op.secret.set_service"
IMPORT_TITLE_CODE = "op.secret.import"
IMPORT_ENV_TITLE_CODE = "op.secret.import_env"
OAUTH_TITLE_CODE = "op.secret.oauth"


__all__ = [
    "IMPORT_ENV_TITLE_CODE",
    "IMPORT_FAILED_CODE",
    "IMPORT_INVALID_CODE",
    "IMPORT_MAX_BYTES",
    "IMPORT_NOTHING_CODE",
    "IMPORT_STATUSES",
    "IMPORT_TITLE_CODE",
    "IMPORT_TOO_LARGE_CODE",
    "OAUTH_STEPS",
    "OAUTH_STEP_TITLES",
    "OAUTH_TITLE_CODE",
    "OAUTH_UNSUPPORTED_CODE",
    "SERVICE_EXISTS_CODE",
    "SERVICE_UNKNOWN_CODE",
    "SET_SERVICE_TITLE_CODE",
    "SOURCE_CONFLICT_CODES",
    "SOURCE_INVALID_CODE",
    "SOURCE_KINDS",
    "SOURCE_UNAVAILABLE_CODE",
    "SOURCE_VALIDATION_CODES",
    "ImportStatus",
    "SecretSourceKind",
]
