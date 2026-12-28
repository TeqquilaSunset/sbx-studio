"""Тесты хранилища учётных данных: поддельный бэкенд, ошибки, отсутствие значения (NFR-CMP-03)."""

from __future__ import annotations

import logging

import pytest
from keyring.backends.fail import Keyring as FailKeyring
from keyring.credentials import SimpleCredential
from keyring.errors import NoKeyringError, PasswordDeleteError, PasswordSetError

from sbx_studio.platform.credentials import (
    SERVICE_NAME,
    CredentialStore,
    KeyringCredentialStore,
    registry_password_key,
    server_password_key,
)
from sbx_studio.shared.problems import CodeError

SECRET = "agent-password-MARKER-0123456789"


class FakeBackend:
    """Простой бэкенд с интерфейсом keyring: set/get/delete и get_credential."""

    def __init__(self) -> None:
        self.data: dict[tuple[str, str], str] = {}
        self.calls: list[tuple[str, str, str | None]] = []

    def set_password(self, service: str, username: str, password: str) -> None:
        self.calls.append(("set", service, username))
        self.data[(service, username)] = password

    def get_password(self, service: str, username: str) -> str | None:
        self.calls.append(("get", service, username))
        return self.data.get((service, username))

    def delete_password(self, service: str, username: str) -> None:
        self.calls.append(("delete", service, username))
        if (service, username) not in self.data:
            raise PasswordDeleteError("missing")
        del self.data[(service, username)]

    def get_credential(self, service: str, username: str) -> SimpleCredential | None:
        value = self.get_password(service, username)
        if value is None:
            return None
        return SimpleCredential(username, value)


class FailingBackend:
    """Бэкенд, у которого каждое обращение падает с ошибкой keyring."""

    def get_password(self, service: str, username: str) -> str | None:
        raise NoKeyringError(f"cannot read {SECRET}")

    def set_password(self, service: str, username: str, password: str) -> None:
        raise PasswordSetError(f"cannot store {password}")

    def delete_password(self, service: str, username: str) -> None:
        raise PasswordDeleteError(f"cannot delete {SECRET}")

    def get_credential(self, service: str, username: str) -> SimpleCredential | None:
        return None


def test_service_name_and_key() -> None:
    assert SERVICE_NAME == "sbx-studio"
    assert server_password_key("dotnet10") == "agent-server:dotnet10"
    assert registry_password_key("corp-nexus") == "registry:corp-nexus"
    assert registry_password_key("corp-nexus") != server_password_key("corp-nexus")


def test_roundtrip_with_fake_backend() -> None:
    backend = FakeBackend()
    store = KeyringCredentialStore(backend)

    typed: CredentialStore = store  # структура соответствует протоколу
    assert typed.available() is True

    key = server_password_key("dotnet10")
    assert store.get(key) is None
    store.set(key, SECRET)
    assert store.get(key) == SECRET
    assert backend.data[(SERVICE_NAME, key)] == SECRET
    store.delete(key)
    assert store.get(key) is None
    assert backend.calls == [
        ("get", SERVICE_NAME, key),
        ("set", SERVICE_NAME, key),
        ("get", SERVICE_NAME, key),
        ("delete", SERVICE_NAME, key),
        ("get", SERVICE_NAME, key),
    ]


def test_fail_backend_is_unavailable() -> None:
    store = KeyringCredentialStore(FailKeyring())  # type: ignore[no-untyped-call]

    assert store.available() is False


def test_fail_backend_error_becomes_code_error() -> None:
    store = KeyringCredentialStore(FailKeyring())  # type: ignore[no-untyped-call]

    with pytest.raises(CodeError) as caught:
        store.get(server_password_key("dotnet10"))

    assert caught.value.body.code == "credentials.store_failed"
    assert caught.value.body.params == {"op": "get", "reason": "NoKeyringError"}


@pytest.mark.parametrize(
    ("operation", "op", "reason"),
    [
        ("get", "get", "NoKeyringError"),
        ("set", "set", "PasswordSetError"),
        ("delete", "delete", "PasswordDeleteError"),
    ],
)
def test_backend_errors_map_to_code_error_without_value(
    operation: str,
    op: str,
    reason: str,
    caplog: pytest.LogCaptureFixture,
) -> None:
    store = KeyringCredentialStore(FailingBackend())
    key = server_password_key("dotnet10")

    with (
        caplog.at_level(logging.WARNING, logger="sbx_studio.credentials"),
        pytest.raises(CodeError) as caught,
    ):
        if operation == "get":
            store.get(key)
        elif operation == "set":
            store.set(key, SECRET)
        else:
            store.delete(key)

    body = caught.value.body
    assert body.code == "credentials.store_failed"
    assert body.params == {"op": op, "reason": reason}
    assert SECRET not in str(caught.value)
    assert SECRET not in body.technical
    assert SECRET not in str(body.params)
    assert all(SECRET not in record.getMessage() for record in caplog.records)
