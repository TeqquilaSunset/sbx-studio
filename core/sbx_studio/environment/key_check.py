"""Проверка ключа запросом из песочницы: коды и разбор статуса (FR-SEC-05).

Операцию ``secret.check`` подаёт ``environment.operations.SecretService``:
шаги ``check`` → ``request`` → ``verdict``. Запрос идёт из работающей
песочницы (``sbx exec``): настоящий ключ не покидает хранилище ``sbx`` — прокси
подставляет его сам. Вердикт — данные шага ``verdict``, а не ошибка операции.

Разбор статусов — сценарий F-04: 200 — ключ работает, 401 — ключ неверен,
403 — сеть закрыта для домена, 000 — имя не разрешается на хосте; прочие
ответы — «неопределённо».
"""

from __future__ import annotations

from typing import Literal

Verdict = Literal["ok", "invalid", "network", "unresolved", "unknown"]
VERDICTS: frozenset[str] = frozenset({"ok", "invalid", "network", "unresolved", "unknown"})

#: Шаги операции ``secret.check`` и коды заголовков шагов.
CHECK_STEPS: tuple[str, ...] = ("check", "request", "verdict")
CHECK_STEP_TITLES: dict[str, str] = {
    "check": "step.secret_check.check",
    "request": "step.secret_check.request",
    "verdict": "step.secret_check.verdict",
}

#: Результат запроса, когда curl недоступен или переменная ключа не попала в песочницу.
REQUEST_SKIP_REASONS: frozenset[str] = frozenset({"no_curl", "no_env"})

TARGET_REQUIRED_CODE = "secret.target_required"
TARGET_AMBIGUOUS_CODE = "secret.target_ambiguous"
SERVICE_UNCHECKABLE_CODE = "secret.service_uncheckable"
SANDBOX_NOT_RUNNING_CODE = "secret.sandbox_not_running"
CHECK_FAILED_CODE = "secret.check_failed"

#: Коды службы, означающие неверный запрос (400); отсутствует — 404,
#: песочница не работает — 409, остальные — 503.
CHECK_VALIDATION_CODES = frozenset(
    {
        TARGET_REQUIRED_CODE,
        TARGET_AMBIGUOUS_CODE,
        "secret.service_unknown",
    }
)
CHECK_NOT_FOUND_CODES = frozenset({"sandbox.not_found", "provider.not_found", "secret.not_found"})
CHECK_CONFLICT_CODES = frozenset({SANDBOX_NOT_RUNNING_CODE, SERVICE_UNCHECKABLE_CODE})

#: Коды чтения списка моделей с сервера провайдера (FR-PRV-03, T-3.8.6).
MODELS_SANDBOX_NOT_RUNNING_CODE = "models.sandbox_not_running"
MODELS_NO_CURL_CODE = "models.no_curl"
MODELS_REQUEST_FAILED_CODE = "models.request_failed"
MODELS_UNPARSABLE_CODE = "models.unparsable"
MODELS_CONFLICT_CODES = frozenset(
    {
        MODELS_SANDBOX_NOT_RUNNING_CODE,
        MODELS_NO_CURL_CODE,
        MODELS_REQUEST_FAILED_CODE,
        MODELS_UNPARSABLE_CODE,
        "library.no_current",
    }
)


def decode_key_status(http_code: int | None) -> Verdict:
    """Статус ответа на запрос с ключом — вердикт (F-04)."""
    if http_code is None or http_code == 0:
        return "unresolved"
    if 200 <= http_code < 300:
        return "ok"
    if http_code == 401:
        return "invalid"
    if http_code == 403:
        return "network"
    return "unknown"


__all__ = [
    "CHECK_CONFLICT_CODES",
    "CHECK_FAILED_CODE",
    "CHECK_NOT_FOUND_CODES",
    "CHECK_STEPS",
    "CHECK_STEP_TITLES",
    "CHECK_VALIDATION_CODES",
    "MODELS_CONFLICT_CODES",
    "MODELS_NO_CURL_CODE",
    "MODELS_REQUEST_FAILED_CODE",
    "MODELS_SANDBOX_NOT_RUNNING_CODE",
    "MODELS_UNPARSABLE_CODE",
    "REQUEST_SKIP_REASONS",
    "SANDBOX_NOT_RUNNING_CODE",
    "SERVICE_UNCHECKABLE_CODE",
    "TARGET_AMBIGUOUS_CODE",
    "TARGET_REQUIRED_CODE",
    "VERDICTS",
    "Verdict",
    "decode_key_status",
]
