"""Команды ключей: список, пользовательский ключ, сервисный ключ и учётные данные реестра.

Примесь настоящего клиента (``SecretsCommands``) работает через ``_run`` и
``_run_and_parse_json`` хоста (``SbxClient``); примесь подделки (``SecretsFake``)
отвечает из записей ``secret ls`` и честно отказывает в меняющих командах
(``sbx.demo_no_record``). Значение ключа передаётся только стандартным вводом
(``--value-stdin``, ``--password-stdin``, у сервисного — ввод без флага) и
никогда не попадает в аргументы процесса (NFR-SEC-07). Команда (``--command``)
и ссылка на хранилище (``--ref``) — аргументы CLI, секретами не считаются
(FR-SEC-07); их разрешитель CLI проверяет сам (``--no-verify`` не используется).
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Protocol, cast

from pydantic import JsonValue

from sbx_studio.platform.processes import TIMEOUT_NORMAL_S, OutputCallback, ProcessResult
from sbx_studio.sbx.commands._results import ensure_ok
from sbx_studio.sbx.models import CustomSecretInfo, SecretsList
from sbx_studio.sbx.parsers import SbxError, parse_secrets

if TYPE_CHECKING:
    from collections.abc import Sequence

    from sbx_studio.sbx.fixtures import RecordStore


@dataclass(frozen=True)
class CustomSecretSpec:
    """Параметры пользовательского ключа без значения (значение — только stdin).

    ``command`` и ``ref`` — источники ключа из пакета 3.8 (FR-SEC-07): идут
    аргументами CLI, значения в приложении не имеют; ``refresh`` — политика
    обновления для ``--ref``.
    """

    hosts: tuple[str, ...]
    env: str
    headers: tuple[str, ...] = ()
    sandbox: str | None = None
    placeholder: str | None = None
    command: str | None = None
    ref: str | None = None
    refresh: str | None = None


@dataclass(frozen=True)
class ServiceSecretSpec:
    """Параметры сервисного ключа без значения (значение — только stdin без флага).

    ``sbx secret set <сервис> [--sandbox ИМЯ] [-f]``; источники ``--command`` и
    ``--ref`` (с ``--refresh``) — те же, что у пользовательского ключа.
    """

    service: str
    sandbox: str | None = None
    force: bool = False
    command: str | None = None
    ref: str | None = None
    refresh: str | None = None


@dataclass(frozen=True)
class RegistrySecretSpec:
    """Параметры учётных данных реестра без значения (значение — только stdin)."""

    registry: str
    username: str | None = None
    force: bool = False


_REGISTRY_HOST_RE = re.compile(r"([A-Za-z0-9_.-]+)(?::([0-9]{1,5}))?")


def validate_registry_host(registry: str) -> str:
    """Проверяет ``host[:port]`` до сборки аргументов команд реестра.

    Допустим непустой хост из латинских букв, цифр, точек, дефисов и
    подчёркиваний и порт 1..65535. Пробелы, управляющие символы и слэши
    запрещены. Возвращает значение без изменений; ошибка — ``store.endpoint_invalid``.
    """
    match = _REGISTRY_HOST_RE.fullmatch(registry)
    if match is not None:
        port = match.group(2)
        if port is None or 1 <= int(port) <= 65535:
            return registry
    raise SbxError(
        "store.endpoint_invalid",
        {"value": registry},
        f"invalid registry host: {registry!r}",
    )


def set_registry_secret_args(spec: RegistrySecretSpec) -> list[str]:
    """Аргументы ``secret set --registry``; ``--password-stdin`` всегда последним."""
    registry = validate_registry_host(spec.registry)
    args = ["secret", "set", "--registry", registry]
    if spec.username:
        args += ["--username", spec.username]
    if spec.force:
        args.append("--force")
    args.append("--password-stdin")
    return args


def remove_registry_secret_args(registry: str) -> list[str]:
    """Аргументы удаления учётных данных реестра без интерактива (``--force``)."""
    host = validate_registry_host(registry)
    return ["secret", "rm", "--registry", host, "--force"]


def list_secrets_args(sandbox: str | None) -> list[str]:
    args = ["secret", "ls"]
    if sandbox:
        args += ["--sandbox", sandbox]
    args.append("--json")
    return args


def _source_args(command: str | None, ref: str | None, refresh: str | None) -> list[str]:
    """Аргументы источника ключа: команда и ссылка — аргументы CLI, не секреты."""
    args: list[str] = []
    if command:
        args += ["--command", command]
    if ref:
        args += ["--ref", ref]
    if refresh:
        args += ["--refresh", refresh]
    return args


def set_custom_secret_args(spec: CustomSecretSpec) -> list[str]:
    """Аргументы ``secret set-custom``; ``--value-stdin`` всегда последним."""
    args = ["secret", "set-custom"]
    for host in spec.hosts:
        args += ["--host", host]
    args += ["--env", spec.env]
    for header in spec.headers:
        args += ["--header", header]
    if spec.sandbox:
        args += ["--sandbox", spec.sandbox]
    if spec.placeholder:
        args += ["--placeholder", spec.placeholder]
    args += _source_args(spec.command, spec.ref, spec.refresh)
    args.append("--value-stdin")
    return args


def set_service_secret_args(spec: ServiceSecretSpec) -> list[str]:
    """Аргументы ``secret set <сервис>``; значение идёт стандартным вводом без флага.

    ``--token`` не используется: значение команды видно в списке процессов
    (справка CLI; камень 07-<н>). Флага ввода у команды нет: CLI сам читает
    стандартный ввод, когда тот не терминал (10.5.2).
    """
    args = ["secret", "set", spec.service]
    if spec.sandbox:
        args += ["--sandbox", spec.sandbox]
    if spec.force:
        args.append("--force")
    args += _source_args(spec.command, spec.ref, spec.refresh)
    return args


def set_service_oauth_args(service: str) -> list[str]:
    """Аргументы запуска OAuth (справка: только ``openai``, глобальная область)."""
    return ["secret", "set", service, "--oauth"]


def service_is_stored(listing: SecretsList, service: str, sandbox: str | None = None) -> bool:
    """Записан ли ключ сервиса: ``secrets[]`` с ``type: service`` в нужной области."""
    return any(
        item.type == "service" and item.name == service and scope_matches(item.scope, sandbox)
        for item in listing.secrets
    )


def remove_secret_args(sandbox: str | None = None) -> list[str]:
    """Аргументы интерактивного удаления: без имени CLI показывает меню выбора."""
    args = ["secret", "rm"]
    if sandbox:
        args += ["--sandbox", sandbox]
    return args


def scope_matches(scope: str, sandbox: str | None) -> bool:
    """Область ключа: глобальная (``global``/пусто) или указанная песочница."""
    if sandbox:
        return scope == sandbox
    return scope in ("", "global")


def select_custom_secrets(
    items: Sequence[CustomSecretInfo], sandbox: str | None
) -> list[CustomSecretInfo]:
    """Пользовательские ключи нужной области из ответа списка."""
    return [item for item in items if scope_matches(item.scope, sandbox)]


def filter_secrets_for_sandbox(listing: SecretsList, sandbox: str) -> SecretsList:
    """Фильтр записанного списка по песочнице — как ``--sandbox`` у CLI."""
    return SecretsList(
        secrets=[item for item in listing.secrets if item.scope == sandbox],
        custom_secrets=[item for item in listing.custom_secrets if item.scope == sandbox],
        shadowed_services=list(listing.shadowed_services),
        env_only_count=listing.env_only_count,
    )


class SecretsApi(Protocol):
    """Команды ключей: их реализуют ``SbxClient`` и ``FakeSbx``."""

    def list_secrets(
        self, sandbox: str | None = None, *, on_output: OutputCallback | None = None
    ) -> SecretsList: ...

    def set_custom_secret(
        self,
        spec: CustomSecretSpec,
        value: str | None,
        *,
        on_output: OutputCallback | None = None,
    ) -> list[CustomSecretInfo]: ...

    def set_service_secret(
        self,
        spec: ServiceSecretSpec,
        value: str | None,
        *,
        on_output: OutputCallback | None = None,
    ) -> None: ...

    def set_registry_secret(
        self,
        spec: RegistrySecretSpec,
        value: str,
        *,
        on_output: OutputCallback | None = None,
    ) -> None: ...

    def remove_registry_secret(
        self,
        registry: str,
        *,
        on_output: OutputCallback | None = None,
    ) -> None: ...


class SecretsCommands:
    """Примесь настоящего клиента: команды ключей на ``_run`` хоста."""

    if TYPE_CHECKING:

        def _run(
            self,
            args: Sequence[str],
            *,
            stdin: bytes | None = None,
            timeout: float | None = TIMEOUT_NORMAL_S,
            on_output: OutputCallback | None = None,
        ) -> ProcessResult: ...

        def _run_and_parse_json(
            self,
            args: Sequence[str],
            *,
            what: str,
            stdin: bytes | None = None,
            timeout: float | None = TIMEOUT_NORMAL_S,
            on_output: OutputCallback | None = None,
        ) -> Any: ...

    def list_secrets(
        self, sandbox: str | None = None, *, on_output: OutputCallback | None = None
    ) -> SecretsList:
        payload = self._run_and_parse_json(
            list_secrets_args(sandbox), what="secret ls", on_output=on_output
        )
        return parse_secrets(payload, raw="")

    def set_custom_secret(
        self,
        spec: CustomSecretSpec,
        value: str | None,
        *,
        on_output: OutputCallback | None = None,
    ) -> list[CustomSecretInfo]:
        """Создаёт или обновляет ключ; значение — только через stdin.

        Источники ``--command``/``--ref`` значения не имеют: ``value is None``,
        стандартный ввод пуст.
        """
        args = set_custom_secret_args(spec)
        result = self._run(
            args,
            stdin=value.encode("utf-8") if value is not None else None,
            timeout=TIMEOUT_NORMAL_S,
            on_output=on_output,
        )
        ensure_ok(result, args, "secret set-custom")
        listing = self.list_secrets(spec.sandbox, on_output=on_output)
        return select_custom_secrets(listing.custom_secrets, spec.sandbox)

    def set_service_secret(
        self,
        spec: ServiceSecretSpec,
        value: str | None,
        *,
        on_output: OutputCallback | None = None,
    ) -> None:
        """Записывает сервисный ключ; значение — стандартный ввод без флага.

        Успех определяется кодом выхода; сверку списка ведёт операция (шаг
        ``verify``), поэтому здесь список не перечитывается.
        """
        args = set_service_secret_args(spec)
        result = self._run(
            args,
            stdin=value.encode("utf-8") if value is not None else None,
            timeout=TIMEOUT_NORMAL_S,
            on_output=on_output,
        )
        ensure_ok(result, args, "secret set")

    def set_registry_secret(
        self,
        spec: RegistrySecretSpec,
        value: str,
        *,
        on_output: OutputCallback | None = None,
    ) -> None:
        """Записывает учётные данные реестра; значение — только через stdin.

        Успех определяется кодом выхода: формат записи реестра в ``secret ls --json``
        не подтверждён, поэтому список не сверяется.
        """
        args = set_registry_secret_args(spec)
        result = self._run(
            args,
            stdin=value.encode("utf-8"),
            timeout=TIMEOUT_NORMAL_S,
            on_output=on_output,
        )
        ensure_ok(result, args, "secret set --registry")

    def remove_registry_secret(
        self,
        registry: str,
        *,
        on_output: OutputCallback | None = None,
    ) -> None:
        """Удаляет учётные данные реестра без интерактива (``--force``)."""
        args = remove_registry_secret_args(registry)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "secret rm --registry")


class SecretsFake:
    """Примесь подделки: список из записей, меняющие команды недоступны."""

    if TYPE_CHECKING:
        # Атрибуты хоста (FakeSbx): объявлены только для проверки типов.
        _records: RecordStore

        def _emulate_call(self, args: Sequence[str]) -> Any: ...

        def _stream(self, record: Any, on_output: OutputCallback | None) -> None: ...

        def _from_record(self, record: Any, *, what: str) -> Any: ...

    def list_secrets(
        self, sandbox: str | None = None, *, on_output: OutputCallback | None = None
    ) -> SecretsList:
        args = list_secrets_args(sandbox)
        use_filter = False
        if sandbox is not None and self._records.find(args) is None:
            # Запись снята без --sandbox: команда вернула бы отфильтрованный список.
            args = list_secrets_args(None)
            use_filter = True
        record = self._emulate_call(args)
        self._stream(record, on_output)
        listing = parse_secrets(self._from_record(record, what="secret ls"))
        if use_filter and sandbox is not None:
            return filter_secrets_for_sandbox(listing, sandbox)
        return listing

    def set_custom_secret(
        self,
        spec: CustomSecretSpec,
        value: str | None,
        *,
        on_output: OutputCallback | None = None,
    ) -> list[CustomSecretInfo]:
        del value, on_output
        raise self._secrets_no_record(set_custom_secret_args(spec), "setting custom secret")

    def set_service_secret(
        self,
        spec: ServiceSecretSpec,
        value: str | None,
        *,
        on_output: OutputCallback | None = None,
    ) -> None:
        del value, on_output
        raise self._secrets_no_record(set_service_secret_args(spec), "setting service secret")

    def set_registry_secret(
        self,
        spec: RegistrySecretSpec,
        value: str,
        *,
        on_output: OutputCallback | None = None,
    ) -> None:
        del value, on_output
        raise self._secrets_no_record(set_registry_secret_args(spec), "setting registry secret")

    def remove_registry_secret(
        self,
        registry: str,
        *,
        on_output: OutputCallback | None = None,
    ) -> None:
        del on_output
        raise self._secrets_no_record(
            remove_registry_secret_args(registry), "removing registry secret"
        )

    def _secrets_no_record(self, args: list[str], what: str) -> SbxError:
        return SbxError(
            "sbx.demo_no_record",
            {"args": cast(JsonValue, list(args))},
            f"fake sbx: {what} is unavailable in demo: {list(args)}",
        )


__all__ = [
    "CustomSecretSpec",
    "RegistrySecretSpec",
    "SecretsApi",
    "SecretsCommands",
    "SecretsFake",
    "ServiceSecretSpec",
    "filter_secrets_for_sandbox",
    "list_secrets_args",
    "remove_registry_secret_args",
    "remove_secret_args",
    "scope_matches",
    "select_custom_secrets",
    "service_is_stored",
    "set_custom_secret_args",
    "set_registry_secret_args",
    "set_service_oauth_args",
    "set_service_secret_args",
    "validate_registry_host",
]
