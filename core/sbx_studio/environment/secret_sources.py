"""Источники ключа и импорт: коды, разрешение источника, разбор файла (FR-SEC-06…08).

Источник ключа — одно из четырёх (форма SC-16): ``value`` — значение из поля,
``env`` — переменная окружения хоста (значение читается процессом ядра и в
ответах, журнале и аргументах процессов не появляется), ``command`` — команда,
``ref`` — ссылка на хранилище (1Password ``op://`` или AWS Secrets Manager).

Операции: ``secret.set`` (пользовательский и сервисный ключ, любой источник),
``secret.oauth`` (OAuth в псевдотерминале, только ``openai`` и глобальная
область), ``secret.import`` (импорт выбранных переменных окружения и пакетная
настройка из файла). Шаги импорта — те же, что у ``secret.set``: ``check`` →
``set`` → ``verify``.

Здесь же чистые функции: разрешение источника (какой аргумент CLI и что идёт
стандартным вводом), обнаружение переменных-ключей в окружении процесса ядра
и разбор файла пакетной настройки со статусами записей.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal

from sbx_studio.library.validate import ENV_NAME_PATTERN, check_host_entry
from sbx_studio.sbx.commands.secrets import scope_matches
from sbx_studio.sbx.service_catalog import ENV_NAMES
from sbx_studio.shared.problems import CodeError, ErrorBody

if TYPE_CHECKING:
    from sbx_studio.sbx.models import CustomSecretInfo, SecretsList

SecretSourceKind = Literal["value", "env", "command", "ref"]
SOURCE_KINDS: tuple[str, ...] = ("value", "env", "command", "ref")

SERVICE_UNKNOWN_CODE = "secret.service_unknown"
SERVICE_EXISTS_CODE = "secret.service_exists"
SERVICE_SET_FAILED_CODE = "secret.service_set_failed"
OAUTH_UNSUPPORTED_CODE = "secret.oauth_unsupported"
SOURCE_INVALID_CODE = "secret.source_invalid"
SOURCE_UNAVAILABLE_CODE = "secret.source_unavailable"
OAUTH_FAILED_CODE = "secret.oauth_failed"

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


# --- разрешение источника ключа (FR-SEC-07) ---------------------------------


@dataclass(frozen=True, slots=True)
class ResolvedSecretSource:
    """Разрешённый источник: что уходит аргументами CLI, что — стандартным вводом.

    ``value`` заполнен для ``value`` и ``env`` (значение в памяти, только stdin);
    ``command`` и ``ref`` — аргументы CLI (секретами не считаются), ``refresh``
    сопровождает ``--ref``.
    """

    kind: SecretSourceKind
    value: str | None = None
    command: str | None = None
    ref: str | None = None
    refresh: str | None = None


def _invalid(source: str, field: str, technical: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code=SOURCE_INVALID_CODE,
            params={"source": source, "field": field},
            technical=technical,
        )
    )


def resolve_source(
    *,
    source: str,
    value: str | None = None,
    source_name: str | None = None,
    source_command: str | None = None,
    source_ref: str | None = None,
    source_refresh: str | None = None,
    environ: Mapping[str, str],
) -> ResolvedSecretSource:
    """Чистая функция разрешения источника: тело запроса валидно или ошибка 400.

    ``env`` читает значение из окружения **процесса ядра** (``environ``);
    переменной нет — ``secret.source_unavailable``. Значение нигде не
    сохраняется: его дальше регистрирует операция через ``ctx.secret``.
    """
    if source == "value":
        if not value:
            raise _invalid(source, "value", "value is required for the value source")
        return ResolvedSecretSource(kind="value", value=value)
    if source == "env":
        if not source_name:
            raise _invalid(source, "sourceName", "env source needs a variable name")
        if source_name not in environ:
            raise CodeError(
                ErrorBody(
                    code=SOURCE_UNAVAILABLE_CODE,
                    params={"name": source_name},
                    technical=f"environment variable {source_name!r} is not set",
                )
            )
        return ResolvedSecretSource(kind="env", value=environ[source_name])
    if source == "command":
        if not source_command or not source_command.strip():
            raise _invalid(source, "sourceCommand", "command source needs a command")
        return ResolvedSecretSource(kind="command", command=source_command)
    if source == "ref":
        if not source_ref or not source_ref.strip():
            raise _invalid(source, "sourceRef", "ref source needs a reference")
        if source_refresh is not None and not source_refresh:
            raise _invalid(source, "sourceRefresh", "refresh policy must not be empty")
        return ResolvedSecretSource(kind="ref", ref=source_ref, refresh=source_refresh or None)
    raise _invalid(source, "source", f"unknown secret source: {source!r}")


# --- обнаружение переменных-ключей (FR-SEC-08) ------------------------------


@dataclass(frozen=True, slots=True)
class EnvCandidate:
    """Переменная окружения процесса ядра, похожая на ключ: без значения."""

    env: str
    service: str
    providers: tuple[str, ...]
    stored: bool | None


def env_candidates(
    *,
    environ: Mapping[str, str],
    provider_envs: Mapping[str, Sequence[str]] | None = None,
    stored_services: frozenset[str] | set[str] | None = None,
) -> list[EnvCandidate]:
    """Переменные окружения процесса ядра с именами из каталога (``ENV_NAMES``).

    ``provider_envs`` — имя переменной → имена провайдеров библиотеки, у
    которых ``auth.secret.env`` равен имени; ``stored_services`` — сервисы с
    записанным ключом (``None`` — клиенту ``sbx`` недоступен, ``stored`` неизвестен).
    Порядок — по каталогу сервисов, детерминированный.
    """
    found: list[EnvCandidate] = []
    for env_name, service in ENV_NAMES.items():
        if env_name not in environ:
            continue
        providers = tuple(provider_envs.get(env_name, ())) if provider_envs else ()
        stored = None if stored_services is None else service in stored_services
        found.append(
            EnvCandidate(env=env_name, service=service, providers=providers, stored=stored)
        )
    return found


# --- разбор файла пакетной настройки (FR-SEC-06) ----------------------------


@dataclass(frozen=True, slots=True)
class ImportEntry:
    """Запись файла пакетной настройки: хосты, переменная и значение в памяти.

    ``index`` — номер записи среди записей файла (с нуля), ``line`` — номер
    строки файла (с единицы); ``value`` в предпросмотр и ответы не попадает.
    """

    index: int
    line: int
    hosts: tuple[str, ...]
    env: str
    value: str
    status: ImportStatus = "new"
    problem: str | None = None


@dataclass(frozen=True, slots=True)
class ImportPreview:
    """Итог предпросмотра: записи, всего и сколько готово к импорту."""

    entries: tuple[ImportEntry, ...]
    total: int
    accepted: int


_SPLIT_RE = re.compile(r"\s")


def _parse_entry(line_number: int, raw: str, index: int) -> ImportEntry:
    """Разбор одной строки: ``ХОСТЫ ИМЯ=ЗНАЧЕНИЕ`` или запись со статусом ``invalid``."""
    parts = _SPLIT_RE.split(raw.strip(), maxsplit=1)
    hosts_text = parts[0]
    pair = parts[1] if len(parts) > 1 else ""
    env, separator, value = pair.partition("=")
    if not hosts_text or not separator:
        return ImportEntry(
            index=index,
            line=line_number,
            hosts=(),
            env=env or "",
            value="",
            status="invalid",
            problem=IMPORT_INVALID_CODE,
        )
    hosts = tuple(host for host in hosts_text.split(",") if host)
    if env == "" or value == "" or re.fullmatch(ENV_NAME_PATTERN, env) is None:
        return ImportEntry(
            index=index,
            line=line_number,
            hosts=hosts,
            env=env,
            value=value,
            status="invalid",
            problem="secret.invalid_spec",
        )
    for host in hosts:
        if check_host_entry(host) is not None:
            return ImportEntry(
                index=index,
                line=line_number,
                hosts=hosts,
                env=env,
                value=value,
                status="invalid",
                problem="secret.invalid_spec",
            )
    return ImportEntry(index=index, line=line_number, hosts=hosts, env=env, value=value)


def parse_import_file(content: str) -> list[ImportEntry]:
    """Разбор файла: пустые строки и ``#``-комментарии пропускаются.

    Значение может содержать ``=`` и пробелы (остаток строки); неполные строки
    дают запись со статусом ``invalid`` и кодом проблемы.
    """
    entries: list[ImportEntry] = []
    for line_number, raw in enumerate(content.splitlines(), start=1):
        text = raw.strip()
        if not text or text.startswith("#"):
            continue
        entries.append(_parse_entry(line_number, text, len(entries)))
    return entries


def _hosts_key(hosts: Sequence[str]) -> frozenset[str]:
    return frozenset(hosts)


def apply_import_statuses(
    entries: Sequence[ImportEntry], custom_secrets: Sequence[CustomSecretInfo]
) -> tuple[ImportEntry, ...]:
    """Статусы записей по списку пользовательских ключей (глобальная область).

    ``new`` — записи с такими хостами и переменной нет; ``update`` — есть
    запись с теми же хостами (порядок не важен) и переменной; ``conflict`` —
    переменная в области уже занята другими хостами; ``invalid`` остаётся как
    был (ошибка разбора или проверки).
    """
    global_secrets = [item for item in custom_secrets if scope_matches(item.scope, None)]
    result: list[ImportEntry] = []
    for entry in entries:
        if entry.status == "invalid":
            result.append(entry)
            continue
        same_env = [item for item in global_secrets if item.env == entry.env]
        targets = _hosts_key(entry.hosts)
        if any(_hosts_key(item.targets) == targets for item in same_env):
            status: ImportStatus = "update"
        elif same_env:
            status = "conflict"
        else:
            status = "new"
        result.append(
            ImportEntry(
                index=entry.index,
                line=entry.line,
                hosts=entry.hosts,
                env=entry.env,
                value=entry.value,
                status=status,
                problem=entry.problem,
            )
        )
    return tuple(result)


def preview_import_file(content: str, listing: SecretsList) -> ImportPreview:
    """Предпросмотр без значений: разбор файла и статусы по текущему списку ключей."""
    entries = apply_import_statuses(parse_import_file(content), listing.custom_secrets)
    accepted = sum(1 for entry in entries if entry.status in ("new", "update"))
    return ImportPreview(entries=entries, total=len(entries), accepted=accepted)


def check_import_size(content: str) -> None:
    """Предел файла пакетной настройки; превышен — ``secret.import_too_large``."""
    if len(content.encode("utf-8")) > IMPORT_MAX_BYTES:
        raise CodeError(
            ErrorBody(
                code=IMPORT_TOO_LARGE_CODE,
                technical=f"import file exceeds {IMPORT_MAX_BYTES} bytes",
            )
        )


def require_import_entries(content: str) -> list[ImportEntry]:
    """Разбор с проверкой «в файле есть хоть одна запись» — иначе ``import_invalid``."""
    entries = parse_import_file(content)
    if not entries:
        raise CodeError(
            ErrorBody(
                code=IMPORT_INVALID_CODE,
                technical="import file has no records",
            )
        )
    return entries


__all__ = [
    "IMPORT_ENV_TITLE_CODE",
    "IMPORT_FAILED_CODE",
    "IMPORT_INVALID_CODE",
    "IMPORT_MAX_BYTES",
    "IMPORT_NOTHING_CODE",
    "IMPORT_STATUSES",
    "IMPORT_TITLE_CODE",
    "IMPORT_TOO_LARGE_CODE",
    "OAUTH_FAILED_CODE",
    "OAUTH_STEPS",
    "OAUTH_STEP_TITLES",
    "OAUTH_TITLE_CODE",
    "OAUTH_UNSUPPORTED_CODE",
    "SERVICE_EXISTS_CODE",
    "SERVICE_SET_FAILED_CODE",
    "SERVICE_UNKNOWN_CODE",
    "SET_SERVICE_TITLE_CODE",
    "SOURCE_CONFLICT_CODES",
    "SOURCE_INVALID_CODE",
    "SOURCE_KINDS",
    "SOURCE_UNAVAILABLE_CODE",
    "SOURCE_VALIDATION_CODES",
    "EnvCandidate",
    "ImportEntry",
    "ImportPreview",
    "ImportStatus",
    "ResolvedSecretSource",
    "SecretSourceKind",
    "apply_import_statuses",
    "check_import_size",
    "env_candidates",
    "parse_import_file",
    "preview_import_file",
    "require_import_entries",
    "resolve_source",
]
