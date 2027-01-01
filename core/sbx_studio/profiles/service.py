"""Служба профилей запуска: список с живыми фактами, создание и пароль сервера.

Живые факты читаются из общего клиента `sbx`: состояние песочницы из
`list_sandboxes()` (список читается один раз на запрос) и адрес сервера из
`list_ports()` при работающей песочнице и опубликованном порте `server.port`.
Ошибки CLI не роняют список профилей: живые факты остаются пустыми (FR-PRF-01).

Пароль сервера (FR-PRF-06) хранится по ключу `server_password_key(<sandbox.name>)`
в месте, выбранном настройкой приложения `serverPasswordStore`: хранилище ОС
(`keyring`), память службы (`memory`) или файл профиля (`file`). При недоступном
хранилище ОС режим `keyring` держит пароль в памяти службы и возвращает
предупреждение `profile.keyring_unavailable`. Профили прежних версий несут
устаревшее `server.credentialRef`, а смена настройки меняет место у всех
профилей: при обращении к паролю значение переносится туда, где оно ещё есть
(`_reconcile_store`). Значение пароля не пишется в журналы, ошибки и историю
операций.
"""

from __future__ import annotations

import logging
import re
import secrets
import string
import threading
from dataclasses import dataclass
from functools import lru_cache
from time import monotonic
from typing import cast

from sbx_studio import __version__
from sbx_studio.catalogs import Catalog, load_catalogs
from sbx_studio.launch.plan import publish_specs, server_sandbox_port
from sbx_studio.library.models import IMAGE_NAME_PATTERN, Image
from sbx_studio.library.service import Library, LibraryService
from sbx_studio.platform.credentials import CredentialStore, server_password_key
from sbx_studio.profiles.models import (
    PasswordInfo,
    PasswordSource,
    PasswordValue,
    Profile,
    ProfileExport,
    ProfileImportResult,
    ProfileLibraryRef,
    ProfileList,
    ProfileRequest,
    ProfileView,
    SandboxState,
    SbxenvExport,
    require_profile_id,
)
from sbx_studio.profiles.sbxenv import build_sbxenv, sbxenv_limitations, sbxenv_yaml
from sbx_studio.profiles.store import ProfileStore
from sbx_studio.sandboxes.ports import host_port_of
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import PortMapping, SandboxSummary
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue
from sbx_studio.shared.text import Localized, Params
from sbx_studio.store.settings import SettingsStore

_logger = logging.getLogger(__name__)

PASSWORD_LENGTH = 32
_PASSWORD_ALPHABET = string.ascii_letters + string.digits
#: Срок кэша портов песочницы для живых фактов профилей (секунды).
PORTS_CACHE_TTL_S = 2.0


@dataclass(frozen=True, slots=True)
class ProfilePortPlan:
    """Профиль и порты хоста, которые его запуск займёт публикациями (T-3.14.19)."""

    profile: str
    sandbox: str
    ports: tuple[int, ...]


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
        library: LibraryService | None = None,
    ) -> None:
        self._store = store
        self._settings = settings
        self._client = client
        self._credentials = credentials
        self._library = library
        self._memory_passwords: dict[str, str] = {}
        # Ключи, чьё старое значение осталось в хранилище ОС: его не удалось стереть,
        # пока хранилище было недоступно
        self._stale_keyring: set[str] = set()
        self._lock = threading.RLock()
        self._ports_cache: dict[str, tuple[float, list[PortMapping]]] = {}
        self._ports_lock = threading.Lock()

    # --- чтение и запись профилей --------------------------------------------

    def count(self) -> int:
        """Число профилей в хранилище (живой факт шага мастера)."""
        return len(self._store.list())

    def views(self) -> ProfileList:
        """Все профили с живыми фактами и перечень нечитаемых файлов.

        Ошибка CLI оставляет живые факты пустыми; ошибка фактов одного профиля
        не роняет карточки остальных — он показывается без фактов.
        """
        scanned = self._store.scan()
        if not scanned.profiles:
            return ProfileList(profiles=[], unreadable_files=scanned.unreadable)
        sandboxes = self._live_sandboxes()
        views = [self._safe_view_of(profile, sandboxes) for profile in scanned.profiles]
        return ProfileList(profiles=views, unreadable_files=scanned.unreadable)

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
            if saved.server.password is not None:
                # Пароль задан телом запроса, файл — место хранения: как замена,
                # он стирает копии из остальных мест
                saved = self._erase_other_places(saved, "file")
        return self._view_of(saved, self._live_sandboxes())

    def update(self, profile: ProfileRequest) -> ProfileView:
        """Обновляет профиль; `createdAt` берётся из прежнего файла."""
        with self._lock:
            require_profile_id(profile.id)
            existing = self._store.get(profile.id)
            if existing is None:
                raise _error("profile.not_found", {"id": profile.id})
            prepared = self._prepare_profile(profile, existing=existing)
            saved = self._store.update(prepared)
            if (
                prepared.server.password is not None
                and prepared.server.password != existing.server.password
            ):
                # Новый пароль из тела запроса записан в файл: копии в остальных
                # местах стираются, как при замене
                saved = self._erase_other_places(saved, "file")
        return self._view_of(saved, self._live_sandboxes())

    def set_image_version(self, profile_id: str, version: str) -> ProfileView:
        """Закрепляет за профилем версию образа существующим путём обновления (FR-REG-17)."""
        with self._lock:
            profile = self._require_profile(profile_id)
            request = _request_of(profile).model_copy(update={"image_version": version})
            return self.update(request)

    def delete(self, profile_id: str) -> bool:
        """Удаляет профиль и его сохранённый пароль сервера.

        Пароль в памяти службы и хранилище ОС общий у профилей с одним именем
        песочницы: пока такой профиль пользуется им, запись не трогается. Файл
        профиля удаляется первым — при его ошибке пароль остаётся на месте.
        Значение, которое хранилище не дало стереть, помечается устаревшим: его
        сотрёт следующее обращение к паролю с тем же ключом.
        """
        with self._lock:
            profile = self._require_profile(profile_id)
            deleted = self._store.delete(profile_id)
            key = self._password_key(profile)
            if not self._shared_value_in_use(profile_id, key):
                self._forget_password(key, profile_id)
            return deleted

    # --- дублирование, экспорт и импорт ---------------------------------------

    def duplicate(self, profile_id: str, new_id: str, title: str | None = None) -> ProfileView:
        """Копия профиля с новым идентификатором (FR-PRF-12).

        Имя песочницы не копируется — остаётся значением по умолчанию (имя
        образа). Пароль сервера не копируется: генерируется при первом запуске.
        """
        with self._lock:
            source = self._require_profile(profile_id)
            require_profile_id(new_id)
            data = source.model_dump(
                mode="json", by_alias=True, exclude={"created_at", "updated_at"}
            )
            data["id"] = new_id
            data["title"] = title if title else source.title
            sandbox_data = dict(data.get("sandbox") or {})
            sandbox_data["name"] = None
            data["sandbox"] = sandbox_data
            server_data = dict(data.get("server") or {})
            server_data.pop("password", None)
            data["server"] = server_data
            prepared = self._prepare_profile(ProfileRequest.model_validate(data))
            saved = self._store.create(prepared)
        return self._view_of(saved, self._live_sandboxes())

    def export(self, profile_id: str) -> ProfileExport:
        """Файл экспорта профиля без пароля сервера (FR-PRF-12)."""
        with self._lock:
            profile = self._require_profile(profile_id)
        return ProfileExport(
            exported_at=utcnow(),
            app_version=__version__,
            library=self._library_ref(profile),
            profile=_request_of(profile),
        )

    def import_document(
        self, document: ProfileExport, *, new_id: str | None = None
    ) -> ProfileImportResult:
        """Импорт профиля из файла экспорта; пароль из файла не принимается."""
        issues: list[Issue] = []
        if document.schema != 1:
            issues.append(
                Issue(
                    key="schema",
                    code="profile.export.schema",
                    params={"schema": document.schema},
                )
            )
        if document.profile.schema != 1:
            issues.append(
                Issue(
                    key="profile.schema",
                    code="profile.export.schema",
                    params={"schema": document.profile.schema},
                )
            )
        if issues:
            raise _export_invalid(issues)
        warnings: list[Localized] = []
        data = document.profile.model_dump(mode="json", by_alias=True)
        server_data = dict(data.get("server") or {})
        server_data.pop("password", None)
        data["server"] = server_data
        data["id"] = new_id if new_id is not None else document.profile.id
        installed = {item.id for item in self._settings.data.libraries}
        data["library"] = None
        library_missing = False
        if document.library is not None:
            if document.library.id in installed:
                data["library"] = document.library.id
            else:
                library_missing = True
                warnings.append(_library_missing(document.library.name))
        elif document.profile.library:
            if document.profile.library in installed:
                data["library"] = document.profile.library
            else:
                library_missing = True
                warnings.append(_library_missing(document.profile.library))
        image_name = data.get("image") or ""
        raw_library = data.get("library")
        library_id = raw_library if isinstance(raw_library, str) else None
        check_library = None if library_missing else library_id
        if image_name and _image_present(self._library, check_library, image_name) is False:
            warnings.append(
                Localized(code="profile.import.image_missing", params={"name": image_name})
            )
        request = ProfileRequest.model_validate(data)
        with self._lock:
            prepared = self._prepare_profile(request)
            # Неизвестная библиотека из файла не сохраняется: поле остаётся
            # пустым (при запуске действует текущая библиотека).
            if library_missing:
                prepared = prepared.model_copy(update={"library": None})
            saved = self._store.create(prepared)
        return ProfileImportResult(
            view=self._view_of(saved, self._live_sandboxes()),
            warnings=warnings,
        )

    def sbxenv(self, profile_id: str) -> SbxenvExport:
        """Экспорт профиля в `sbxenv.yaml` и перечень ограничений (FR-PRF-11)."""
        profile = self._require_profile(profile_id)
        image = self._resolve_image(profile)
        document = build_sbxenv(profile, image)
        return SbxenvExport(
            yaml=sbxenv_yaml(document),
            limitations=sbxenv_limitations(profile, image),
        )

    # --- пароль сервера -------------------------------------------------------

    def ensure_password(self, profile_id: str) -> PasswordInfo:
        """Возвращает существующий пароль или генерирует новый в выбранном месте."""
        with self._lock:
            profile, source, warning, existing = self._reconcile_store(
                self._require_profile(profile_id)
            )
            if existing is not None:
                return PasswordInfo(source=source, generated=False, warning=warning)
            value = generate_password()
            self._store_password(profile, source, value)
            return PasswordInfo(source=source, generated=True, warning=warning)

    def show_password(self, profile_id: str) -> PasswordValue:
        """Значение пароля для показа и копирования; пароля нет - `profile.password_missing`."""
        with self._lock:
            _profile, source, _warning, value = self._reconcile_store(
                self._require_profile(profile_id)
            )
            if value is None:
                raise _error("profile.password_missing", {"id": profile_id})
            return PasswordValue(value=value, source=source)

    def replace_password(self, profile_id: str, value: str | None) -> PasswordInfo:
        """Ставит новое значение (или генерирует его); старое стирается из других мест."""
        with self._lock:
            profile, source, warning, _existing = self._reconcile_store(
                self._require_profile(profile_id)
            )
            new_value = generate_password() if value is None else value
            self._store_password(profile, source, new_value)
            return PasswordInfo(source=source, generated=value is None, warning=warning)

    # --- данные «Доктора»: порты профилей и пароль сервера (T-3.14.19) -------

    def port_plans(self) -> list[ProfilePortPlan]:
        """Порты хоста, которые профили собираются занять при запуске.

        Для каждого профиля — публикации ``sandbox.ports`` и порт сервера
        агента по правилам запуска (``launch.plan.publish_specs``: явный порт
        профиля или порт образа, с учётом публикации сервера). Профиль без
        портов не попадает в перечень; образ не разбирается — остаются явные
        порты профиля.
        """
        plans: list[ProfilePortPlan] = []
        for profile in self._store.list():
            try:
                image: Image | None = self._resolve_image(profile)
            except CodeError:
                image = None
            ports = _profile_host_ports(profile, image)
            if not ports:
                continue
            plans.append(
                ProfilePortPlan(
                    profile=profile.title or profile.id,
                    sandbox=profile.sandbox.name or profile.image or profile.id,
                    ports=ports,
                )
            )
        return plans

    def password_stored_for(self, sandbox: str) -> bool | None:
        """Есть ли сохранённый приложением пароль сервера для песочницы.

        Ищет значение по ключу песочницы в месте из настройки
        ``serverPasswordStore`` и в прежних местах (файл профиля с тем же
        именем песочницы, память службы, хранилище ОС) — без генерации и
        переноса. Внешний пароль, не сохранённый приложением, заданным не
        считается. ``None`` — хранилище ОС не ответило.
        """
        with self._lock:
            key = server_password_key(sandbox)
            profiles = [
                profile for profile in self._store.list() if self._password_key(profile) == key
            ]
            if profiles:
                unknown = False
                for profile in profiles:
                    state = self._password_present(profile)
                    if state is True:
                        return True
                    if state is None:
                        unknown = True
                return None if unknown else False
            return self._stored_without_profile(key)

    def profile_id_for_sandbox(self, sandbox: str) -> str | None:
        """Идентификатор первого профиля с этой песочницей (для перехода из «Доктора»)."""
        key = server_password_key(sandbox)
        for profile in self._store.list():
            if self._password_key(profile) == key:
                return profile.id
        return None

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
        file_store = self._password_store() == "file"
        if existing is None:
            # Новый профиль: устаревшее поле запроса не принимается, пароль
            # кладётся в файл, только когда файл — место хранения
            server = server.model_copy(
                update={
                    "credential_ref": None,
                    "password": server.password if file_store else None,
                }
            )
        else:
            # Пароль файла в ответах не показывается: правка без нового пароля
            # сохраняет прежние значение и устаревшее поле файла прежней версии —
            # их перенесёт первое обращение к паролю.
            # Новое значение из запроса принимается, только когда файл — место
            # хранения: иначе пароль не должен попадать в файл профиля
            password = existing.server.password
            if file_store and server.password is not None:
                password = server.password
            server = server.model_copy(
                update={
                    "password": password,
                    "credential_ref": existing.server.credential_ref,
                }
            )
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

    def _safe_view_of(self, profile: Profile, sandboxes: dict[str, SandboxSummary]) -> ProfileView:
        """Карточка профиля; сбой живых фактов оставляет её без фактов, не роняя список."""
        try:
            return self._view_of(profile, sandboxes)
        except Exception as error:
            _logger.warning(
                "profile %s live facts unavailable: %s: %s",
                profile.id,
                type(error).__name__,
                error,
            )
            return ProfileView(profile=profile, sandbox=None, address=None)

    def _view_of(self, profile: Profile, sandboxes: dict[str, SandboxSummary]) -> ProfileView:
        sandbox_name = profile.sandbox.name or ""
        summary = sandboxes.get(sandbox_name)
        if summary is None:
            return ProfileView(profile=profile, sandbox=None, address=None)
        state = SandboxState(name=summary.name, state=summary.status, agent=summary.agent)
        address: str | None = None
        client = self._client
        if client is not None and summary.status == "running":
            server_port = self._effective_server_port(profile)
            if server_port is not None:
                try:
                    ports = self._ports_for(summary.name)
                except Exception as error:
                    _logger.warning(
                        "profile port lookup failed for %s: %s: %s",
                        summary.name,
                        type(error).__name__,
                        error,
                    )
                    ports = []
                address = _server_address(ports, server_port)
        return ProfileView(profile=profile, sandbox=state, address=address)

    def _ports_for(self, sandbox: str) -> list[PortMapping]:
        """Порты песочницы: один вызов ``port ls`` на обновление и срок кэша.

        Кэш с малым сроком и общей блокировкой не даёт параллельным читателям
        и повторным обновлениям дублировать вызов CLI; ответ при тех же портах
        тот же.
        """
        client = self._client
        if client is None:
            return []
        with self._ports_lock:
            now = monotonic()
            cached = self._ports_cache.get(sandbox)
            if cached is not None and now - cached[0] < PORTS_CACHE_TTL_S:
                return list(cached[1])
            ports = list(client.list_ports(sandbox))
            self._ports_cache[sandbox] = (now, ports)
            return list(ports)

    def _effective_server_port(self, profile: Profile) -> int | None:
        """Порт сервера агента для живых фактов: профиль, иначе порт образа.

        Для агента без сервера (`shell`) порт по умолчанию не подставляется:
        поведение таких профилей прежнее — адрес только при явном порте.
        """
        if profile.server.port is not None:
            return profile.server.port
        if self._library is None:
            # Библиотеки нет (упрощённые среды и тесты): имя образа как имя
            # агента каталога — порт по умолчанию, если у агента есть сервер.
            agent = _agents_catalog().agents.get(profile.image)
            if agent is None or agent.server_port is None:
                return None
            return agent.server_port
        image = self._image_for_facts(profile)
        if image is None:
            return None
        agent = _agents_catalog().agents.get(image.agent.kind)
        if agent is None or agent.server_port is None:
            return None
        return server_sandbox_port(profile, image)

    def _image_for_facts(self, profile: Profile) -> Image | None:
        """Образ профиля для вычисления порта; недоступный образ — без порта."""
        if self._library is None:
            return None
        try:
            return self._resolve_image(profile)
        except CodeError as error:
            _logger.warning(
                "profile %s image unavailable for server address: %s",
                profile.id,
                error.body.code,
            )
            return None

    def _library_ref(self, profile: Profile) -> ProfileLibraryRef | None:
        if not profile.library:
            return None
        for item in self._settings.data.libraries:
            if item.id == profile.library:
                return ProfileLibraryRef(id=item.id, name=item.name)
        return None

    def _resolve_image(self, profile: Profile) -> Image:
        """Образ профиля из его библиотеки или текущей — как при запуске."""
        library = self._library
        if library is None:
            raise _error("library.no_current", {})
        if not profile.library:
            bound = library.current()
        else:
            try:
                bound = library.get(profile.library)
            except CodeError as error:
                if error.body.code != "library.not_found":
                    raise
                bound = library.current()
        return _image_in_library(bound, profile.image)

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

    def _password_store(self) -> PasswordSource:
        """Место хранения пароля из настроек приложения — общее для всех профилей."""
        return self._settings.data.server_password_store

    def _source_by(self, ref: PasswordSource) -> tuple[PasswordSource, Localized | None]:
        if ref == "keyring":
            if self._keyring_available():
                return "keyring", None
            return "memory", Localized(code="profile.keyring_unavailable")
        return ref, None

    def _reconcile_store(
        self, profile: Profile
    ) -> tuple[Profile, PasswordSource, Localized | None, str | None]:
        """Приводит место пароля профиля к настройке приложения (T-3.11.14).

        Возвращает профиль, место пароля для этого обращения, предупреждение и
        само значение (`None` — пароля нет). Место берётся один раз: настройка,
        сменившаяся посреди обращения, не разводит перенос и чтение по разным
        местам.

        Место хранения — одна настройка на все профили; прежние версии писали
        его в сам профиль (`credentialRef`). Значение остаётся в месте из
        настройки, если оно там уже есть, иначе переносится из прежнего места —
        файла профиля, памяти службы или хранилища ОС; устаревшее поле и лишний
        пароль в файле убираются. Постоянный пароль файла не переезжает в память
        службы, пока хранилище ОС недоступно: память живёт до перезапуска, и
        пароль работающей песочницы был бы потерян — обращение читает его из
        файла, перенос ждёт доступного хранилища. Вызывается под `lock`; ошибка
        переноса оставляет прежние места нетронутыми — перенос повторится при
        следующем обращении.
        """
        configured = self._password_store()
        target, warning = self._source_by(configured)
        self._erase_stale_keyring(profile)
        # Значение хранилища, заменённое, но не стёртое, не читается
        keyring_suspect = self._password_key(profile) in self._stale_keyring
        legacy = profile.server.credential_ref
        in_file = profile.server.password
        value: str | None = None
        if target == "file":
            value = in_file
        elif target == "keyring":
            if not keyring_suspect:
                try:
                    value = self._read_password(profile, "keyring")
                except CodeError as error:
                    if in_file is None:
                        raise  # читать неоткуда: ошибка хранилища видна вызывающему
                    _logger.warning(
                        "credential store read failed for profile %s: %s",
                        profile.id,
                        error.body.code,
                    )
                    return profile, "file", None, in_file
        elif configured == "keyring" and in_file is not None:
            # Настройка — хранилище ОС, а оно недоступно: запасная память службы
            # не место для постоянного пароля
            return profile, "file", None, in_file
        else:
            value = self._read_password(profile, target)
        moved = False
        if value is None:
            for place in self._previous_places(profile, target):
                try:
                    value = self._read_password(profile, place)
                except CodeError as error:
                    # Прежнее место не читается (запертое хранилище ОС): значение
                    # там остаётся, ищем в следующем месте
                    _logger.warning(
                        "password store %s unreadable for profile %s: %s",
                        place,
                        profile.id,
                        error.body.code,
                    )
                    value = None
                if value is not None:
                    moved = True
                    break
        file_stale = legacy is not None or (in_file is not None and target != "file")
        if not moved and not file_stale:
            return profile, target, warning, value
        server = profile.server.model_copy(update={"credential_ref": None, "password": None})
        profile = profile.model_copy(update={"server": server})
        if value is not None:
            profile = self._store_password(profile, target, value)
        # Файл переписывается, только когда его содержание должно измениться; при
        # хранении в файле это уже сделал `_store_password`
        if file_stale and not (target == "file" and value is not None):
            profile = self._store.update(profile)
        return profile, target, warning, value

    def _password_present(self, profile: Profile) -> bool | None:
        """Есть ли сохранённое значение пароля — без генерации, переноса и записи.

        Повторяет порядок чтения ``_reconcile_store``: место из настройки и
        прежние места (файл, память, хранилище ОС). ``None`` — значение не
        удалось прочитать из хранилища ОС и в файле его тоже нет.
        Вызывается под ``lock``.
        """
        configured = self._password_store()
        target, _warning = self._source_by(configured)
        key = self._password_key(profile)
        keyring_suspect = key in self._stale_keyring
        in_file = profile.server.password is not None
        if target == "file":
            if in_file:
                return True
        elif target == "keyring":
            if not keyring_suspect:
                try:
                    if self._read_password(profile, "keyring") is not None:
                        return True
                except CodeError:
                    if in_file:
                        return True
                    return None
        elif configured == "keyring" and in_file:
            # Хранилище ОС недоступно, а постоянный пароль лежит в файле
            return True
        elif self._read_password(profile, "memory") is not None:
            return True
        for place in self._previous_places(profile, target):
            try:
                if self._read_password(profile, place) is not None:
                    return True
            except CodeError:
                # Прежнее место не читается — остальные всё ещё проверяемы
                continue
        return False

    def _stored_without_profile(self, key: str) -> bool | None:
        """Пароль по ключу песочницы, когда профиля с ней нет: память и хранилище ОС."""
        configured = self._password_store()
        target, _warning = self._source_by(configured)
        suspect = key in self._stale_keyring
        if target == "keyring" and not suspect:
            try:
                if self._read_credential(key) is not None:
                    return True
            except CodeError:
                return None
        if self._memory_passwords.get(key) is not None:
            return True
        if not suspect and self._keyring_available():
            try:
                if self._read_credential(key) is not None:
                    return True
            except CodeError:
                return None
        return False

    def _read_credential(self, key: str) -> str | None:
        credentials = self._credentials
        if credentials is None:
            return None
        return credentials.get(key)

    def _erase_stale_keyring(self, profile: Profile) -> None:
        """Стирает из хранилища ОС значение, заменённое, пока оно было недоступно.

        Без этого с возвращением хранилища первым читалось бы устаревшее значение.
        Стереть не вышло — значение остаётся в очереди и не читается.
        """
        key = self._password_key(profile)
        if key not in self._stale_keyring or not self._keyring_available():
            return
        if self._delete_keyring(key, profile.id):
            self._stale_keyring.discard(key)

    def _previous_places(self, profile: Profile, target: PasswordSource) -> list[PasswordSource]:
        """Где пароль мог остаться: место устаревшего поля, файл, память, хранилище ОС.

        Недоступное хранилище ОС и не стёртое устаревшее значение в нём не
        читаются — их пропуск не мешает переносу из остальных мест и не роняет
        обращение к паролю.
        """
        legacy = profile.server.credential_ref
        order: tuple[PasswordSource, ...] = (
            *((legacy,) if legacy is not None else ()),
            "file",
            "memory",
            "keyring",
        )
        places: list[PasswordSource] = []
        for place in order:
            if place == target or place in places:
                continue
            if place == "keyring" and (
                not self._keyring_available() or self._password_key(profile) in self._stale_keyring
            ):
                continue
            places.append(place)
        return places

    def _read_password(self, profile: Profile, source: PasswordSource) -> str | None:
        if source == "keyring":
            return self._read_credential(self._password_key(profile))
        if source == "memory":
            return self._memory_passwords.get(self._password_key(profile))
        return profile.server.password

    def _store_password(self, profile: Profile, source: PasswordSource, value: str) -> Profile:
        """Укладывает значение в `source`, затем стирает прежние копии из остальных мест.

        Запись идёт первой: сбой хранилища не оставляет профиль без пароля —
        прежние места остаются нетронутыми до успешной записи.
        """
        key = self._password_key(profile)
        if source == "keyring":
            credentials = self._credentials
            if credentials is None:
                raise _error(
                    "credentials.store_failed",
                    {"op": "set", "reason": "Unavailable"},
                    technical="credential store is unavailable",
                )
            credentials.set(key, value)
            # Запись перекрыла и устаревшее значение, если оно оставалось
            self._stale_keyring.discard(key)
        elif source == "memory":
            self._memory_passwords[key] = value
        else:
            profile = self._update_file_password(profile, value)
        return self._erase_other_places(profile, source)

    def _erase_other_places(self, profile: Profile, keep: PasswordSource) -> Profile:
        """Стирает копии пароля из мест, кроме `keep` — после записи значения в него.

        Значения в памяти службы и хранилище ОС общие у профилей с одним именем
        песочницы. При хранении в файле каждый профиль несёт свою копию, поэтому
        общее значение не стирается, пока другой профиль с тем же ключом не
        забрал его в свой файл. Значение, которое хранилище не дало стереть,
        помечается устаревшим: оно не читается и стирается при следующем обращении.
        """
        key = self._password_key(profile)
        if keep != "file" and profile.server.password is not None:
            profile = self._update_file_password(profile, None)
        if keep == "keyring":
            self._memory_passwords.pop(key, None)
            return profile
        if keep == "memory":
            if not self._delete_keyring(key, profile.id):
                self._stale_keyring.add(key)
            return profile
        if self._shared_value_in_use(profile.id, key):
            return profile
        self._forget_password(key, profile.id)
        return profile

    def _shared_value_in_use(self, profile_id: str, key: str) -> bool:
        """Другой профиль с тем же ключом ещё пользуется общим значением: своей
        копии в файле у него нет. Нечитаемый профиль может пользоваться ключом —
        считаем, что пользуется: общее значение не трогаем."""
        try:
            scanned = self._store.scan()
        except CodeError as error:
            _logger.warning("profiles unreadable, shared password kept: %s", error.body.code)
            return True
        if scanned.unreadable:
            return True
        return any(
            item.id != profile_id
            and self._password_key(item) == key
            and item.server.password is None
            for item in scanned.profiles
        )

    def _forget_password(self, key: str, profile_id: str) -> None:
        """Стирает пароль из памяти службы и хранилища ОС."""
        self._memory_passwords.pop(key, None)
        if self._delete_keyring(key, profile_id):
            self._stale_keyring.discard(key)
        else:
            self._stale_keyring.add(key)

    def _update_file_password(self, profile: Profile, value: str | None) -> Profile:
        server = profile.server.model_copy(update={"password": value})
        updated = profile.model_copy(update={"server": server})
        return self._store.update(updated)

    def _delete_keyring(self, key: str, profile_id: str) -> bool:
        """Стирает значение из хранилища ОС; истина — значения там нет (стёрто или не было)."""
        credentials = self._credentials
        if credentials is None:
            return True
        if not self._keyring_available():
            return False
        try:
            existing = credentials.get(key)
        except Exception as error:
            _logger.warning(
                "credential store read failed for profile %s: %s",
                profile_id,
                type(error).__name__,
            )
            return False
        if existing is None:
            return True
        try:
            credentials.delete(key)
        except Exception as error:
            _logger.warning(
                "credential store delete failed for profile %s: %s",
                profile_id,
                type(error).__name__,
            )
            return False
        return True


def _profile_host_ports(profile: Profile, image: Image | None) -> tuple[int, ...]:
    """Порты хоста по правилам запуска; без образа — только явные порты профиля."""
    if image is not None:
        ports: list[int] = []
        for spec in publish_specs(profile, image):
            port = host_port_of(spec)
            if port is not None and port not in ports:
                ports.append(port)
        return tuple(ports)
    hosts: list[int] = [item.host for item in profile.sandbox.ports]
    if profile.server.port is not None:
        mapped = next(
            (item.host for item in profile.sandbox.ports if item.sandbox == profile.server.port),
            profile.server.port,
        )
        if mapped not in hosts:
            hosts.append(mapped)
    return tuple(dict.fromkeys(hosts))


def _request_of(profile: Profile) -> ProfileRequest:
    """Поля профиля без служебных отметок времени и без пароля сервера."""
    request = ProfileRequest.model_validate(
        profile.model_dump(mode="json", by_alias=True, exclude={"created_at", "updated_at"})
    )
    server = request.server.model_copy(update={"password": None})
    return request.model_copy(update={"server": server})


def _image_in_library(bound: Library, name: str) -> Image:
    """Описание образа библиотеки; неизвестный — `render.image_not_found`."""
    if re.fullmatch(IMAGE_NAME_PATTERN, name) is None:
        raise _image_not_found(name)
    try:
        document = bound.read_document("image", name)
    except (CodeError, FileNotFoundError, OSError) as error:
        raise _image_not_found(name) from error
    return cast(Image, document.model)


def _image_present(
    library: LibraryService | None, library_id: str | None, name: str
) -> bool | None:
    """Есть ли образ в библиотеке; `None` — проверить нельзя (библиотеки нет)."""
    if library is None:
        return None
    try:
        bound = library.get(library_id) if library_id else library.current()
    except CodeError as error:
        if error.body.code in ("library.not_found", "library.no_current"):
            return None
        raise
    try:
        _image_in_library(bound, name)
    except CodeError:
        return False
    return True


def _library_missing(name: str) -> Localized:
    return Localized(code="profile.import.library_missing", params={"name": name})


def _export_invalid(details: list[Issue]) -> CodeError:
    return CodeError(
        ErrorBody(
            code="profile.export_invalid",
            details=details,
            technical="profile export document is invalid",
        )
    )


def _image_not_found(name: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="render.image_not_found",
            params={"name": name},
            technical=f"image {name} not found",
        )
    )


@lru_cache(maxsize=1)
def _agents_catalog() -> Catalog:
    """Встроенный каталог агентов: порт сервера агента по умолчанию."""
    return load_catalogs()


def _server_address(ports: list[PortMapping], port: int) -> str | None:
    for mapping in ports:
        if mapping.sandbox_port == port and not mapping.inactive:
            return f"http://127.0.0.1:{mapping.host_port}"
    return None


def _error(code: str, params: Params, *, technical: str = "") -> CodeError:
    return CodeError(ErrorBody(code=code, params=params, technical=technical))


__all__ = [
    "PASSWORD_LENGTH",
    "ProfilePortPlan",
    "ProfileService",
    "generate_password",
]
