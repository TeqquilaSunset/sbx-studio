"""Служба профилей запуска: список с живыми фактами, создание и пароль сервера.

Живые факты читаются из общего клиента `sbx`: состояние песочницы из
`list_sandboxes()` (список читается один раз на запрос) и адрес сервера из
`list_ports()` при работающей песочнице и опубликованном порте `server.port`.
Ошибки CLI не роняют список профилей: живые факты остаются пустыми (FR-PRF-01).

Пароль сервера (FR-PRF-06) хранится по ключу `server_password_key(<sandbox.name>)`
в месте, указанном `server.credentialRef`: хранилище ОС (`keyring`), память
службы (`memory`) или файл профиля (`file`). При недоступном хранилище ОС
режим `keyring` держит пароль в памяти службы и возвращает предупреждение
`profile.keyring_unavailable`. Значение пароля не пишется в журналы, ошибки и
историю операций.
"""

from __future__ import annotations

import logging
import secrets
import string
import threading

from sbx_studio.platform.credentials import CredentialStore, server_password_key
from sbx_studio.profiles.models import (
    PasswordInfo,
    PasswordSource,
    PasswordValue,
    Profile,
    ProfileRequest,
    ProfileView,
    SandboxState,
    require_profile_id,
)
from sbx_studio.profiles.store import ProfileStore
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import PortMapping, SandboxSummary
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized, Params
from sbx_studio.store.settings import SettingsStore

_logger = logging.getLogger(__name__)

PASSWORD_LENGTH = 32
_PASSWORD_ALPHABET = string.ascii_letters + string.digits


def generate_password() -> str:
    """Случайный пароль сервера: 32 символа из латинских букв и цифр."""
    return "".join(secrets.choice(_PASSWORD_ALPHABET) for _ in range(PASSWORD_LENGTH))


class ProfileService:
    """Профили запуска: хранилище, живые факты песочниц и пароль сервера."""

    def __init__(
        self,
        store: ProfileStore,
        settings: SettingsStore,
        client: SbxApi | None = None,
        credentials: CredentialStore | None = None,
    ) -> None:
        self._store = store
        self._settings = settings
        self._client = client
        self._credentials = credentials
        self._memory_passwords: dict[str, str] = {}
        self._lock = threading.RLock()

    # --- чтение и запись профилей --------------------------------------------

    def views(self) -> list[ProfileView]:
        """Все профили с живыми фактами; ошибка CLI оставляет факты пустыми."""
        profiles = self._store.list()
        if not profiles:
            return []
        sandboxes = self._live_sandboxes()
        return [self._view_of(profile, sandboxes) for profile in profiles]

    def view(self, profile_id: str) -> ProfileView:
        """Профиль с живыми фактами; нет - `profile.not_found`."""
        profile = self._require_profile(profile_id)
        return self._view_of(profile, self._live_sandboxes())

    def require_profile(self, profile_id: str) -> Profile:
        """Профиль по идентификатору; нет - `profile.not_found` (для других служб)."""
        return self._require_profile(profile_id)

    def create(self, profile: ProfileRequest) -> ProfileView:
        """Создаёт профиль; пустой или неверный id - `profile.id_invalid`."""
        with self._lock:
            prepared = self._prepare_profile(profile)
            saved = self._store.create(prepared)
        return self._view_of(saved, self._live_sandboxes())

    def update(self, profile: ProfileRequest) -> ProfileView:
        """Обновляет профиль; `createdAt` берётся из прежнего файла."""
        with self._lock:
            require_profile_id(profile.id)
            existing = self._store.get(profile.id)
            if existing is None:
                raise _error("profile.not_found", {"id": profile.id})
            prepared = self._prepare_profile(profile, existing=existing)
            # Пароль файла в ответах не показывается: правка без нового пароля
            # сохраняет прежнее значение, пока режим хранения остаётся `file`.
            if (
                prepared.server.credential_ref == "file"
                and prepared.server.password is None
                and existing.server.credential_ref == "file"
                and existing.server.password is not None
            ):
                server = prepared.server.model_copy(update={"password": existing.server.password})
                prepared = prepared.model_copy(update={"server": server})
            saved = self._store.update(prepared)
        return self._view_of(saved, self._live_sandboxes())

    def delete(self, profile_id: str) -> bool:
        """Удаляет профиль и сохранённый пароль сервера из хранилища учётных данных."""
        with self._lock:
            profile = self._require_profile(profile_id)
            key = self._password_key(profile)
            self._delete_keyring(key, profile_id)
            self._memory_passwords.pop(key, None)
            return self._store.delete(profile_id)

    # --- пароль сервера -------------------------------------------------------

    def ensure_password(self, profile_id: str) -> PasswordInfo:
        """Возвращает существующий пароль или генерирует новый в выбранном месте."""
        with self._lock:
            profile = self._require_profile(profile_id)
            source, warning = self._effective_source(profile)
            existing = self._read_password(profile, source)
            if existing is not None:
                if source == "keyring" and profile.server.password is not None:
                    self._update_file_password(profile, None)
                return PasswordInfo(source=source, generated=False, warning=warning)
            value = generate_password()
            self._store_password(profile, source, value)
            return PasswordInfo(source=source, generated=True, warning=warning)

    def show_password(self, profile_id: str) -> PasswordValue:
        """Значение пароля для показа и копирования; пароля нет - `profile.password_missing`."""
        with self._lock:
            profile = self._require_profile(profile_id)
            source, _warning = self._effective_source(profile)
            value = self._read_password(profile, source)
            if value is None:
                raise _error("profile.password_missing", {"id": profile_id})
            return PasswordValue(value=value, source=source)

    def replace_password(self, profile_id: str, value: str | None) -> PasswordInfo:
        """Ставит новое значение (или генерирует его); старое стирается из других мест."""
        with self._lock:
            profile = self._require_profile(profile_id)
            source, warning = self._effective_source(profile)
            new_value = generate_password() if value is None else value
            self._store_password(profile, source, new_value)
            return PasswordInfo(source=source, generated=value is None, warning=warning)

    # --- внутреннее -----------------------------------------------------------

    def _prepare_profile(
        self, source: ProfileRequest, *, existing: Profile | None = None
    ) -> Profile:
        require_profile_id(source.id)
        if isinstance(source, Profile):
            profile = source.model_copy()
        else:
            data = source.model_dump(mode="json", by_alias=True)
            if source.server.password is not None:
                server_data = dict(data.get("server", {}))
                server_data["password"] = source.server.password
                data["server"] = server_data
            profile = Profile.model_validate(data)
        title = profile.title or profile.id
        library = profile.library
        if not library:
            if existing is not None and existing.library:
                library = existing.library
            else:
                library = self._settings.data.current_library
        sandbox_name = profile.sandbox.name or profile.image or profile.id
        sandbox = profile.sandbox.model_copy(update={"name": sandbox_name})
        server = profile.server
        if server.credential_ref != "file":
            server = server.model_copy(update={"password": None})
        return profile.model_copy(
            update={
                "title": title,
                "library": library,
                "sandbox": sandbox,
                "server": server,
                "created_at": existing.created_at if existing is not None else None,
                "updated_at": existing.updated_at if existing is not None else None,
            }
        )

    def _require_profile(self, profile_id: str) -> Profile:
        profile = self._store.get(profile_id)
        if profile is None:
            raise _error("profile.not_found", {"id": profile_id})
        return profile

    def _live_sandboxes(self) -> dict[str, SandboxSummary]:
        client = self._client
        if client is None:
            return {}
        try:
            summaries = client.list_sandboxes()
        except Exception as error:
            # CLI недоступен или ответил ошибкой: профили локальные, список живёт.
            _logger.warning(
                "profile live sandbox state unavailable: %s: %s",
                type(error).__name__,
                error,
            )
            return {}
        return {item.name: item for item in summaries}

    def _view_of(self, profile: Profile, sandboxes: dict[str, SandboxSummary]) -> ProfileView:
        sandbox_name = profile.sandbox.name or ""
        summary = sandboxes.get(sandbox_name)
        if summary is None:
            return ProfileView(profile=profile, sandbox=None, address=None)
        state = SandboxState(name=summary.name, state=summary.status, agent=summary.agent)
        address: str | None = None
        client = self._client
        if client is not None and summary.status == "running" and profile.server.port is not None:
            try:
                ports = client.list_ports(summary.name)
            except Exception as error:
                _logger.warning(
                    "profile port lookup failed for %s: %s: %s",
                    summary.name,
                    type(error).__name__,
                    error,
                )
                ports = []
            address = _server_address(ports, profile.server.port)
        return ProfileView(profile=profile, sandbox=state, address=address)

    def _password_key(self, profile: Profile) -> str:
        sandbox_name = profile.sandbox.name or profile.image or profile.id
        return server_password_key(sandbox_name)

    def _keyring_available(self) -> bool:
        credentials = self._credentials
        if credentials is None:
            return False
        try:
            return bool(credentials.available())
        except Exception as error:
            _logger.warning("credential store availability check failed: %s", type(error).__name__)
            return False

    def _effective_source(self, profile: Profile) -> tuple[PasswordSource, Localized | None]:
        ref = profile.server.credential_ref
        if ref == "keyring":
            if self._keyring_available():
                return "keyring", None
            return "memory", Localized(code="profile.keyring_unavailable")
        if ref == "memory":
            return "memory", None
        return "file", None

    def _read_password(self, profile: Profile, source: PasswordSource) -> str | None:
        if source == "keyring":
            credentials = self._credentials
            if credentials is None:
                return None
            return credentials.get(self._password_key(profile))
        if source == "memory":
            return self._memory_passwords.get(self._password_key(profile))
        return profile.server.password

    def _store_password(self, profile: Profile, source: PasswordSource, value: str) -> Profile:
        key = self._password_key(profile)
        if source != "file" and profile.server.password is not None:
            profile = self._update_file_password(profile, None)
        if source != "memory":
            self._memory_passwords.pop(key, None)
        if source != "keyring":
            self._delete_keyring(key, profile.id)
        if source == "keyring":
            credentials = self._credentials
            if credentials is None:
                raise _error(
                    "credentials.store_failed",
                    {"op": "set", "reason": "Unavailable"},
                    technical="credential store is unavailable",
                )
            credentials.set(key, value)
            return profile
        if source == "memory":
            self._memory_passwords[key] = value
            return profile
        return self._update_file_password(profile, value)

    def _update_file_password(self, profile: Profile, value: str | None) -> Profile:
        server = profile.server.model_copy(update={"password": value})
        updated = profile.model_copy(update={"server": server})
        return self._store.update(updated)

    def _delete_keyring(self, key: str, profile_id: str) -> None:
        credentials = self._credentials
        if credentials is None or not self._keyring_available():
            return
        try:
            existing = credentials.get(key)
        except Exception as error:
            _logger.warning(
                "credential store read failed for profile %s: %s",
                profile_id,
                type(error).__name__,
            )
            return
        if existing is None:
            return
        try:
            credentials.delete(key)
        except Exception as error:
            _logger.warning(
                "credential store delete failed for profile %s: %s",
                profile_id,
                type(error).__name__,
            )


def _server_address(ports: list[PortMapping], port: int) -> str | None:
    for mapping in ports:
        if mapping.sandbox_port == port and not mapping.inactive:
            return f"http://127.0.0.1:{mapping.host_port}"
    return None


def _error(code: str, params: Params, *, technical: str = "") -> CodeError:
    return CodeError(ErrorBody(code=code, params=params, technical=technical))


__all__ = ["PASSWORD_LENGTH", "ProfileService", "generate_password"]
