"""Хранилище учётных данных ОС для паролей сервера агента и ключей реестров
(FR-PRF-06, FR-REG-02, FR-SEC-09, NFR-SEC).

Значения живут только в памяти и в хранилище ОС: в файлы приложения, журналы
и аргументы процессов они не попадают. Бэкенд передаётся в конструктор, чтобы
тесты подставляли подделку и не трогали настоящее хранилище машины.
"""

from __future__ import annotations

import errno
import logging
from typing import Protocol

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


def registry_password_key(store_id: str) -> str:
    """Ключ пароля реестра для подключённого хранилища (FR-REG-02, FR-SEC-09)."""
    return f"registry:{store_id}"


_ACCESS_DENIED_MARKERS = (
    "access is denied",
    "access denied",
    "permission denied",
    "permissionerror",
    "accessdenied",
    "access_denied",
    "eacces",
    "eperm",
)


def credential_failure_reason(target: str, error: BaseException | None = None) -> str:
    """Код причины сбоя учётных данных для ``store.credential_failed``.

    ``target`` — ``os`` (хранилище ОС) или ``sbx`` (хранилище ключей ``sbx``).
    Возвращает ``os_store_unavailable`` / ``sbx_unavailable``, ``access_denied``
    или ``unknown``; сырой текст исключения наружу не выходит.
    """
    if error is None:
        return "os_store_unavailable" if target == "os" else "sbx_unavailable"
    if _is_access_denied(error):
        return "access_denied"
    return "unknown"


def _is_access_denied(error: BaseException) -> bool:
    current: BaseException | None = error
    seen: set[int] = set()
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, PermissionError):
            return True
        if isinstance(current, OSError) and current.errno in (errno.EACCES, errno.EPERM):
            return True
        parts = [type(current).__name__, str(current)]
        if isinstance(current, CodeError):
            parts.extend(str(value) for value in current.body.params.values())
            parts.append(current.body.technical)
        text = " ".join(parts).lower()
        if any(marker in text for marker in _ACCESS_DENIED_MARKERS):
            return True
        current = current.__cause__ or current.__context__
    return False


class CredentialStore(Protocol):
    """Хранилище значений по ключу; наружу отдаются только значения и коды ошибок."""

    def available(self) -> bool: ...

    def get(self, key: str) -> str | None: ...

    def set(self, key: str, value: str) -> None: ...

    def delete(self, key: str) -> None: ...


class _PasswordBackend(Protocol):
    """Часть интерфейса бэкенда keyring, которая нужна хранилищу."""

    def get_password(self, service: str, username: str) -> str | None: ...

    def set_password(self, service: str, username: str, password: str) -> None: ...

    def delete_password(self, service: str, username: str) -> None: ...


class KeyringCredentialStore:
    """Хранилище поверх keyring; по умолчанию — системный бэкенд."""

    def __init__(self, backend: _PasswordBackend | None = None) -> None:
        self._backend = backend

    def _active_backend(self) -> _PasswordBackend:
        if self._backend is None:
            self._backend = keyring.get_keyring()
        return self._backend

    def available(self) -> bool:
        """Ложь, когда хранилища ОС нет: keyring подставляет бэкенд-пустышку."""
        try:
            backend = self._active_backend()
        except KeyringError:
            return False
        return not isinstance(backend, FailKeyring)

    def get(self, key: str) -> str | None:
        try:
            return self._active_backend().get_password(SERVICE_NAME, key)
        except KeyringError as error:
            raise self._failure("get", error) from None

    def set(self, key: str, value: str) -> None:
        try:
            self._active_backend().set_password(SERVICE_NAME, key, value)
        except KeyringError as error:
            raise self._failure("set", error) from None

    def delete(self, key: str) -> None:
        try:
            self._active_backend().delete_password(SERVICE_NAME, key)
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
    "credential_failure_reason",
    "registry_password_key",
    "server_password_key",
]
