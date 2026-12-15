"""Хранилище учётных данных ОС для паролей сервера агента (FR-PRF-06, NFR-SEC).

Значения живут только в памяти и в хранилище ОС: в файлы приложения, журналы
и аргументы процессов они не попадают. Бэкенд передаётся в конструктор, чтобы
тесты подставляли подделку и не трогали настоящее хранилище машины.
"""

from __future__ import annotations

import logging
from typing import Protocol, runtime_checkable

import keyring
from keyring.backends.fail import Keyring as FailKeyring
from keyring.errors import KeyringError

from sbx_studio.shared.problems import CodeError, ErrorBody

logger = logging.getLogger("sbx_studio.credentials")

#: Служба, под которой приложение хранит значения в хранилище ОС.
SERVICE_NAME = "sbx-studio"


def server_password_key(sandbox: str) -> str:
    """Ключ пароля сервера агента для песочницы."""
    return f"agent-server:{sandbox}"


@runtime_checkable
class CredentialStore(Protocol):
    """Хранилище значений по ключу; наружу отдаются только значения и коды ошибок."""

    def available(self) -> bool: ...

    def get(self, key: str) -> str | None: ...

    def set(self, key: str, value: str) -> None: ...

    def delete(self, key: str) -> None: ...


def _is_missing_backend(backend: object) -> bool:
    """Бэкенд-пустышка keyring означает, что хранилища ОС нет."""
    if isinstance(backend, FailKeyring):
        return True
    module = type(backend).__module__
    return module == "keyring.backends.fail" or module.startswith("keyring.backends.fail.")


def _as_value(raw: object) -> str | None:
    if raw is None or isinstance(raw, str):
        return raw
    raise TypeError(f"credential value has unexpected type: {type(raw).__name__}")


def _call_get(backend: object, key: str) -> str | None:
    get_password = getattr(backend, "get_password", None)
    if callable(get_password):
        raw: object = get_password(SERVICE_NAME, key)
        return _as_value(raw)
    get = getattr(backend, "get", None)
    if callable(get):
        raw = get(SERVICE_NAME, key)
        return _as_value(raw)
    get_credential = getattr(backend, "get_credential", None)
    if callable(get_credential):
        credential = get_credential(SERVICE_NAME, key)
        if credential is None:
            return None
        return _as_value(getattr(credential, "password", None))
    raise AttributeError("keyring backend has no get method")


def _call_set(backend: object, key: str, value: str) -> None:
    set_password = getattr(backend, "set_password", None)
    if callable(set_password):
        set_password(SERVICE_NAME, key, value)
        return
    set_value = getattr(backend, "set", None)
    if callable(set_value):
        set_value(SERVICE_NAME, key, value)
        return
    raise AttributeError("keyring backend has no set method")


def _call_delete(backend: object, key: str) -> None:
    delete_password = getattr(backend, "delete_password", None)
    if callable(delete_password):
        delete_password(SERVICE_NAME, key)
        return
    delete = getattr(backend, "delete", None)
    if callable(delete):
        delete(SERVICE_NAME, key)
        return
    raise AttributeError("keyring backend has no delete method")


class KeyringCredentialStore(CredentialStore):
    """Хранилище поверх keyring; по умолчанию — системный бэкенд."""

    def __init__(self, backend: object | None = None) -> None:
        self._backend = backend

    def _active_backend(self) -> object:
        if self._backend is None:
            self._backend = keyring.get_keyring()
        return self._backend

    def available(self) -> bool:
        try:
            backend = self._active_backend()
        except KeyringError:
            return False
        return not _is_missing_backend(backend)

    def get(self, key: str) -> str | None:
        try:
            return _call_get(self._active_backend(), key)
        except KeyringError as error:
            raise self._failure("get", error) from None

    def set(self, key: str, value: str) -> None:
        try:
            _call_set(self._active_backend(), key, value)
        except KeyringError as error:
            raise self._failure("set", error) from None

    def delete(self, key: str) -> None:
        try:
            _call_delete(self._active_backend(), key)
        except KeyringError as error:
            raise self._failure("delete", error) from None

    def _failure(self, op: str, error: KeyringError) -> CodeError:
        # Значение и сырой текст исключения в ошибку и журнал не попадают.
        reason = type(error).__name__
        logger.warning("credential store %s failed: %s", op, reason)
        return CodeError(
            ErrorBody(
                code="credentials.store_failed",
                params={"op": op, "reason": reason},
                technical=f"credential store {op} failed: {reason}",
            )
        )


__all__ = [
    "SERVICE_NAME",
    "CredentialStore",
    "KeyringCredentialStore",
    "server_password_key",
]
