"""Команды ключей: список, создание и обновление пользовательского ключа (FR-SEC-01/02).

Примесь настоящего клиента (``SecretsCommands``) работает через ``_run`` и
``_run_and_parse_json`` хоста (``SbxClient``); примесь подделки (``SecretsFake``)
отвечает из записей ``secret ls`` и честно отказывает в меняющих командах
(``sbx.demo_no_record``). Значение ключа передаётся только стандартным вводом
(``--value-stdin``) и никогда не попадает в аргументы процесса (NFR-SEC-07).
"""

from __future__ import annotations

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
    """Параметры пользовательского ключа без значения (значение — только stdin)."""

    hosts: tuple[str, ...]
    env: str
    headers: tuple[str, ...] = ()
    sandbox: str | None = None
    placeholder: str | None = None


def list_secrets_args(sandbox: str | None) -> list[str]:
    args = ["secret", "ls"]
    if sandbox:
        args += ["--sandbox", sandbox]
    args.append("--json")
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
    args.append("--value-stdin")
    return args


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
        value: str,
        *,
        on_output: OutputCallback | None = None,
    ) -> list[CustomSecretInfo]: ...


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
        value: str,
        *,
        on_output: OutputCallback | None = None,
    ) -> list[CustomSecretInfo]:
        """Создаёт или обновляет ключ; значение — только через stdin."""
        args = set_custom_secret_args(spec)
        result = self._run(
            args,
            stdin=value.encode("utf-8"),
            timeout=TIMEOUT_NORMAL_S,
            on_output=on_output,
        )
        ensure_ok(result, args, "secret set-custom")
        listing = self.list_secrets(spec.sandbox, on_output=on_output)
        return select_custom_secrets(listing.custom_secrets, spec.sandbox)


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
        value: str,
        *,
        on_output: OutputCallback | None = None,
    ) -> list[CustomSecretInfo]:
        del value, on_output
        raise self._secrets_no_record(set_custom_secret_args(spec), "setting custom secret")

    def _secrets_no_record(self, args: list[str], what: str) -> SbxError:
        return SbxError(
            "sbx.demo_no_record",
            {"args": cast(JsonValue, list(args))},
            f"fake sbx: {what} is unavailable in demo: {list(args)}",
        )


__all__ = [
    "CustomSecretSpec",
    "SecretsApi",
    "SecretsCommands",
    "SecretsFake",
    "filter_secrets_for_sandbox",
    "list_secrets_args",
    "remove_secret_args",
    "scope_matches",
    "select_custom_secrets",
    "set_custom_secret_args",
]
