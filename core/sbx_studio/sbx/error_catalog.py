"""Справочник известных ошибок CLI (FR-GEN-03, FR-DIA-06, T-2.1.13).

Запись узнаёт ошибку по коду выхода (если он важен) и регулярному выражению в
выводе CLI либо по коду ошибки без вывода (`sbx.timeout`, `sbx.start_failed`,
`sbx.parse_failed`). Причина и действие отдаются кодами `cli.<id>.cause` и
`cli.<id>.action`: тексты для пользователя лежат в словарях интерфейса.
Именованные группы регулярного выражения попадают в параметры причины.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from sbx_studio.shared.problems import ErrorBody, Issue
from sbx_studio.shared.text import Params

# Вывод `sbx` в порядке проверки: первая подходящая запись выигрывает.
# Тексты сняты настоящими пробами и проверками (07, разделы 7.4-7.5) либо взяты
# из сообщений Docker/Go, которые CLI передаёт как есть.


@dataclass(frozen=True)
class KnownError:
    """Известная причина сбоя CLI: как узнать и какие коды причины и действия отдать."""

    id: str
    patterns: tuple[re.Pattern[str], ...] = ()
    exit_codes: tuple[int, ...] | None = None
    error_codes: tuple[str, ...] = ()

    @property
    def cause_code(self) -> str:
        return f"cli.{self.id}.cause"

    @property
    def action_code(self) -> str:
        return f"cli.{self.id}.action"

    def match(self, exit_code: int | None, output: str) -> re.Match[str] | None:
        """Проверяет условие записи; для кодовых записей текстовое условие не ищется."""
        if self.error_codes:
            return None
        if self.exit_codes is not None and exit_code not in self.exit_codes:
            return None
        for pattern in self.patterns:
            match = pattern.search(output)
            if match is not None:
                return match
        return None


ERROR_CATALOG: tuple[KnownError, ...] = (
    KnownError(
        id="sandbox_not_found",
        patterns=(
            re.compile(r"error: sandbox '(?P<name>[^']+)' not found"),
            re.compile(r'error: sandbox "(?P<name>[^"]+)" not found'),
        ),
    ),
    KnownError(
        id="invalid_sandbox_name",
        patterns=(
            re.compile(
                r'error: invalid sandbox name: name "(?P<name>[^"]+)" is reserved on Windows'
            ),
            re.compile(r"error: sandbox name cannot contain underscores: (?P<name>\S+)"),
            re.compile(r"error: sandbox name cannot be '(?P<name>[^']+)'"),
            re.compile(r"error: name must match regexp [^:]+: (?P<name>\S+)"),
            re.compile(
                r"error: sandbox name parts separated by dots must start and end "
                r"with an alphanumeric character: (?P<name>\S+)"
            ),
        ),
    ),
    KnownError(
        id="oci_exporter_docker_driver",
        patterns=(re.compile(r"OCI exporter is not supported for the docker driver"),),
    ),
    KnownError(
        id="daemon_version_mismatch",
        patterns=(
            re.compile(r"error: ensure daemon: cannot prompt for restart"),
            re.compile(r"warning: Docker Sandboxes has been updated and needs to restart"),
        ),
    ),
    KnownError(
        id="tls_certificate_untrusted",
        patterns=(
            re.compile(r"x509: certificate signed by unknown authority"),
            re.compile(r"x509: certificate has expired or is not yet valid"),
            re.compile(r"x509: certificate is valid for .+, not "),
            re.compile(
                r"x509: cannot validate certificate for .+ "
                r"because it doesn't contain any IP SANs"
            ),
            re.compile(r"tls: failed to verify certificate"),
            re.compile(r"tls: bad certificate"),
            re.compile(r"remote error: tls:"),
            re.compile(r"tls: handshake failure"),
        ),
    ),
    KnownError(
        id="tls_http_response_to_https",
        patterns=(re.compile(r"http: server gave HTTP response to HTTPS client"),),
    ),
    KnownError(
        id="registry_unauthorized_401",
        patterns=(
            re.compile(r"(?i)(?:request failed|status(?: code)?|http)\s*:?\s*401\b"),
            re.compile(r"(?i)\b401\s+unauthorized\b"),
            re.compile(r"(?i)pull failed[^\n]*\b401\b"),
            re.compile(r"(?i)\b401\b[^\n]*(?:unauthorized|pull failed)"),
        ),
    ),
    KnownError(
        id="registry_forbidden_403",
        patterns=(
            re.compile(
                r"error: request failed:\s*403 Forbidden"
                r'(?:: pull failed for image "(?P<image>[^"]+)")?'
            ),
            re.compile(r"\b403 Forbidden\b"),
        ),
    ),
    KnownError(
        id="registry_pull_failed",
        patterns=(re.compile(r'error: pull failed(?: for image "(?P<image>[^"]+)")?'),),
    ),
    KnownError(
        id="proxy_auth_required_407",
        patterns=(
            re.compile(r"Proxy Authentication Required", re.IGNORECASE),
            re.compile(r"(?i)(?:request failed|status(?: code)?|http)\s*:?\s*407\b"),
            re.compile(r"(?:407[^\n]*proxy|proxy[^\n]*407)", re.IGNORECASE),
        ),
    ),
    KnownError(
        id="builder_bad_gateway_502",
        patterns=(
            re.compile(
                r"(?:builder|sbx-kit-builder|resolve kits|build kit|kit builder)"
                r".{0,200}(?:502|Bad Gateway)"
                r"|\b502\b.{0,200}(?:builder|sbx-kit-builder|resolve kits|build kit|kit builder)",
                re.IGNORECASE | re.DOTALL,
            ),
        ),
    ),
    KnownError(
        id="proxy_bad_gateway_502",
        patterns=(
            re.compile(r"Bad Gateway", re.IGNORECASE),
            re.compile(r"(?i)(?:request failed|status(?: code)?|http)\s*:?\s*502\b"),
            re.compile(r"(?:502[^\n]*proxy|proxy[^\n]*502)", re.IGNORECASE),
        ),
    ),
    KnownError(
        id="network_timeout",
        patterns=(
            re.compile(r"i/o timeout", re.IGNORECASE),
            re.compile(r"context deadline exceeded", re.IGNORECASE),
            re.compile(r"TLS handshake timeout", re.IGNORECASE),
            re.compile(r"Client\.Timeout exceeded", re.IGNORECASE),
            re.compile(r"timeout awaiting response headers", re.IGNORECASE),
            re.compile(r"connection timed out", re.IGNORECASE),
        ),
    ),
    KnownError(
        id="network_already_exists",
        patterns=(re.compile(r"failed to create network: already exists", re.IGNORECASE),),
    ),
    KnownError(
        id="docker_daemon_error",
        patterns=(
            re.compile(r"docker:\s*Error response from daemon"),
            re.compile(r"Error response from daemon:"),
        ),
    ),
    KnownError(
        id="disk_no_space",
        patterns=(re.compile(r"no space left on device", re.IGNORECASE),),
    ),
    KnownError(
        id="builder_docker_desktop_pipe",
        patterns=(
            re.compile(
                r"open //\./pipe/dockerDesktop(?:Linux|Windows)Engine: "
                r"The system cannot find the file specified"
            ),
            re.compile(
                r"failed to connect to the docker API at "
                r"npipe:////\./pipe/dockerDesktop(?:Linux|Windows)Engine"
            ),
            re.compile(r"Cannot connect to the Docker daemon", re.IGNORECASE),
        ),
    ),
    KnownError(
        id="builder_exit_125",
        exit_codes=(125,),
        patterns=(
            re.compile(
                r"\b(?:hypervisor|virtualization|virtual machine|hcs|hyperv)\b|"
                r"HCS_E_[A-Z_]+|0x80370102|required feature is not installed",
                re.IGNORECASE,
            ),
            re.compile(
                r"\b(?:builder|sbx-kit-builder|registry|kit)\b|build kit|resolve kits|"
                r'kit builder|kit "[^"]+"',
                re.IGNORECASE,
            ),
        ),
    ),
    KnownError(
        id="daemon_unavailable",
        exit_codes=(125,),
        patterns=(re.compile(r"daemon unavailable", re.IGNORECASE),),
    ),
    KnownError(
        id="kit_format_unsupported",
        patterns=(re.compile(r"error: invalid artifact: spec\.yaml \(or spec\.yml\) is required"),),
    ),
    KnownError(
        id="kit_builtin_agent_removed",
        patterns=(re.compile(r'"shell" is no longer a built-in agent'),),
    ),
    KnownError(
        # Вход в Docker истекает примерно через двое суток (07, камень 56).
        id="docker_login_expired",
        patterns=(re.compile(r"not signed in to Docker"),),
    ),
    KnownError(
        # Снимок шаблона берётся только с остановленной песочницы (07, камень 58).
        id="template_save_running",
        patterns=(re.compile(r"cannot save a running sandbox"),),
    ),
    KnownError(
        # Повторная инициализация политики: нужен сброс (07, камень 61).
        id="policy_already_initialized",
        patterns=(re.compile(r"global network policy is already initialized"),),
    ),
    KnownError(
        id="sbx_timeout",
        error_codes=("sbx.timeout",),
    ),
    KnownError(
        id="sbx_start_failed",
        error_codes=("sbx.start_failed",),
    ),
    KnownError(
        id="sbx_parse_failed",
        error_codes=("sbx.parse_failed",),
    ),
)


def classify_error(exit_code: int | None, output: str) -> KnownError | None:
    """Первая подходящая запись справочника по коду выхода и тексту вывода."""
    for entry in ERROR_CATALOG:
        if entry.match(exit_code, output) is not None:
            return entry
    return None


def explain(body: ErrorBody, *, exit_code: int | None = None, raw: str = "") -> ErrorBody:
    """Дополняет тело ошибки причиной и действием из справочника.

    Без совпадения возвращает то же тело без изменений. Параметры причины —
    именованные группы сработавшего выражения.
    """
    for entry in ERROR_CATALOG:
        if body.code in entry.error_codes:
            return _with_entry(body, entry, {})
    for entry in ERROR_CATALOG:
        match = entry.match(exit_code, raw)
        if match is None:
            continue
        params: Params = {}
        for key, value in match.groupdict().items():
            if value is not None:
                params[key] = value
        return _with_entry(body, entry, params)
    return body


def _with_entry(body: ErrorBody, entry: KnownError, params: Params) -> ErrorBody:
    issue = Issue(code=entry.cause_code, params=params)
    return body.model_copy(
        update={
            "details": [*body.details, issue],
            "hints": [*body.hints, entry.action_code],
        }
    )


__all__ = [
    "ERROR_CATALOG",
    "KnownError",
    "classify_error",
    "explain",
]
