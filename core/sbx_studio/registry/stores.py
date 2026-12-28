"""Хранилища образов библиотеки: список, чтение, запись, учётные данные и удаление.

Хранилище описано файлом ``stores/<id>.yaml`` (5.9): служба работает поверх
``Library``, поэтому запись идёт с проверкой документа, сохранением истории и
блокировкой библиотеки. Задача службы — связать подключение хранилища с
учётными данными реестра (T-3.1.2, FR-REG-02, FR-SEC-09): значение ключа
принимается только аргументом ``secret`` и никогда не попадает в документ,
файлы библиотеки, историю и текст ошибок. Для OCI-реестра значение пишется в
два места: в хранилище ключей ``sbx`` (``secret set --registry`` только для
хоста) и в хранилище учётных данных ОС; для файлового хранилища — только в
хранилище ОС. Анонимный вход и удаление подключения чистят оба места.

Порядок действий записи: проверки (имя, документ, ключ, основа) → учётные
данные (``sbx``, затем ОС) → документ библиотеки. Ошибка ``sbx`` или хранилища
ОС возвращается как ``store.credential_failed``; сделанные шаги откатываются.
Если клиента ``sbx`` или хранилища ОС нет (демо, работа без ``sbx``), запись
без нового ключа и удаление подключения продолжают работать; сохранение
нового ключа без нужного места даёт ``store.credential_failed``. Ошибка
удаления реестрового секрета ``sbx`` при удалении подключения останавливает
удаление (документ и ключ ОС остаются) — так состояние не расходится, а
повторное действие можно выполнить после устранения причины.

Признак наличия учётных данных для сводок: для анонимного входа ``False``;
для входа по учётным данным — наличие ключа ``registry:<id>`` в хранилище ОС
(``None``, если хранилище ОС недоступно или не задано). Порт
``credential_present`` по-прежнему подменяет эту проверку в тестах.
Число публикаций (`publicationCount`) берётся из ``PublicationStore`` текущей
библиотеки; при удалении подключения записи публикаций этого хранилища
удаляются (`remove_store(store_id, library_id)`).

Коды ошибок: ``store.not_found``, ``store.name_invalid`` (из библиотеки),
``store.secret_invalid``, ``store.credential_failed``, ``library.file_changed``,
``library.validation_failed``, ``yaml.unsupported``.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Callable
from typing import Any, Literal, cast

from sbx_studio.library.models import IMAGE_NAME_PATTERN, Store, StoreAuth, StoreFile
from sbx_studio.library.service import Library, LibraryDocument, LibraryService
from sbx_studio.library.validate import validate_document
from sbx_studio.library.yaml_io import new_map, to_plain
from sbx_studio.platform.credentials import (
    CredentialStore,
    credential_failure_reason,
    registry_password_key,
)
from sbx_studio.registry.launches import LaunchRecordStore
from sbx_studio.registry.publications import PublicationStore
from sbx_studio.sbx.commands.secrets import RegistrySecretSpec, SecretsApi
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber

_logger = logging.getLogger(__name__)


class StoreSummary(CamelModel):
    """Хранилище в списке: поля документа, хеш основы и состояние подключения."""

    id: str
    title: str
    kind: Literal["oci", "file"]
    endpoint: str
    namespace: str
    auth: StoreAuth
    base_hash: str
    path_prefix: str | None = None
    ca: str | None = None
    file: StoreFile | None = None
    publication_count: int = 0
    credential_present: bool | None = None


class StoreService:
    """Хранилища текущей библиотеки: сводки, документ, ключи и удаление подключения."""

    def __init__(
        self,
        library: LibraryService,
        *,
        credential_present: Callable[[Store], bool | None] | None = None,
        credentials: CredentialStore | None = None,
        secrets_provider: Callable[[], SecretsApi | None] | None = None,
        scrubber: SecretScrubber | None = None,
        publications: PublicationStore | None = None,
        launches: LaunchRecordStore | None = None,
    ) -> None:
        self._library = library
        self._credential_present = credential_present
        self._credentials = credentials
        self._secrets_provider = secrets_provider
        self._scrubber = scrubber
        self._publications = publications
        self._launches = launches

    @property
    def library(self) -> LibraryService:
        return self._library

    def current_library(self) -> Library:
        return self._library.current()

    def list_stores(self) -> list[StoreSummary]:
        """Сводки хранилищ текущей библиотеки в порядке имён файлов."""
        bound = self.current_library()
        publication_counts = (
            self._publications.count_by_store(library_id=bound.id)
            if self._publications is not None
            else {}
        )
        result: list[StoreSummary] = []
        for summary in bound.list_documents("store"):
            try:
                document = bound.read_document("store", summary.id, check_changes=False)
            except CodeError:
                continue  # битые файлы перечисляет проверка библиотеки, а не список
            model = cast(Store, document.model)
            result.append(
                StoreSummary(
                    id=summary.id,
                    title=model.title,
                    kind=model.kind,
                    endpoint=model.endpoint,
                    namespace=model.namespace,
                    path_prefix=model.path_prefix,
                    auth=model.auth,
                    ca=model.ca,
                    file=model.file,
                    base_hash=document.hash,
                    publication_count=publication_counts.get(summary.id, 0),
                    credential_present=self._credential_state(summary.id, model),
                )
            )
        return result

    def read_store(self, name: str) -> LibraryDocument:
        """Документ хранилища; отсутствующее — ``store.not_found``."""
        bound = self.current_library()
        try:
            return bound.read_document("store", name)
        except CodeError as error:
            if error.body.code == "file.not_found":
                raise _store_not_found(name) from error
            raise

    def write_store(
        self,
        name: str,
        document: dict[str, Any],
        base_hash: str | None,
        *,
        secret: str | None = None,
    ) -> LibraryDocument:
        """Создаёт или обновляет ``stores/<id>.yaml`` и связанные учётные данные.

        ``secret`` — значение ключа реестра (только аргументом, не в документе и
        не в файлах). Для OCI-реестра с входом по учётным данным оно пишется в
        ``sbx`` (только хост) и в хранилище ОС; для файлового — только в
        хранилище ОС. Анонимный вход удаляет ключ из обоих мест. Порядок
        побочных действий и откат — в описании модуля.
        """
        bound = self.current_library()
        scrubber = self._scrubber
        registered = bool(scrubber is not None and secret is not None and scrubber.register(secret))
        try:
            _require_store_name(name)
            node = new_map(document)
            file_rel = _store_file(name)
            issues = validate_document("store", name, node)
            if issues:
                raise CodeError(
                    ErrorBody(
                        code="library.validation_failed",
                        params={"file": file_rel},
                        details=list(issues),
                    )
                )
            model = Store.model_validate(to_plain(node))
            if secret is not None and (not secret.strip() or model.auth.method == "anonymous"):
                raise _secret_invalid()

            existing = self._existing_document(bound, name)
            old_model: Store | None = None
            if existing is not None:
                old_model = cast(Store, existing.model)
                if base_hash != existing.hash:
                    raise _file_changed(file_rel, base_hash, existing.hash)

            if secret is not None:
                return self._save_secret(bound, name, model, old_model, secret, document, base_hash)
            if model.auth.method == "anonymous":
                return self._clear_secret(bound, name, model, old_model, document, base_hash)
            # Вход по учётным данным без нового ключа: ключ мог быть задан
            # раньше и остаётся как есть — сохранение без ключа не требует sbx.
            return bound.write_document("store", name, document, base_hash)
        finally:
            if registered and scrubber is not None and secret is not None:
                scrubber.forget(secret)

    def delete_store(self, name: str) -> None:
        """Удаляет подключение, ключ из хранилища ОС и секрет реестра ``sbx``.

        Файлы в самом удалённом хранилище не трогаются. Ошибка ``sbx`` при
        удалении реестрового секрета останавливает действие до удаления
        документа и ключа ОС — подключение остаётся целым и его можно удалить
        повторно; без клиента ``sbx`` (демо) шаг пропускается.
        """
        bound = self.current_library()
        document = self.read_store(name)
        model = cast(Store, document.model)
        key = registry_password_key(name)
        cs = self._optional_credentials()
        previous_os: str | None = None
        if cs is not None:
            previous_os = self._os_get(cs, key)

        client: SecretsApi | None = None
        if model.kind == "oci" and model.auth.method == "credentials":
            client = self._secrets_client()
        sbx_removed = False
        other = self._same_host_store(bound, name, model)
        other_previous_os = (
            self._os_get_quietly(cs, registry_password_key(other[0]))
            if other is not None and cs is not None
            else None
        )
        if client is not None:
            try:
                client.remove_registry_secret(model.endpoint)
            except Exception as error:
                raise self._credential_failed("sbx", error) from error
            sbx_removed = True
            self._restore_other_sbx(client, other, other_previous_os)

        os_removed = False
        if cs is not None and previous_os is not None:
            try:
                cs.delete(key)
            except Exception as error:
                self._restore_os_value(cs, key, previous_os)
                if sbx_removed and client is not None:
                    self._restore_sbx_value(client, model, previous_os)
                raise self._credential_failed("os", error) from error
            os_removed = True

        try:
            bound.delete_document("store", name)
        except Exception as error:
            if os_removed and cs is not None and previous_os is not None:
                self._restore_os_value(cs, key, previous_os)
            if sbx_removed and client is not None and previous_os is not None:
                self._restore_sbx_value(client, model, previous_os)
            if isinstance(error, CodeError) and error.body.code == "file.not_found":
                raise _store_not_found(name) from error
            raise
        if self._publications is not None:
            self._publications.remove_store(name, library_id=bound.id)
        if self._launches is not None:
            self._launches.remove_store(name, library_id=bound.id)

    # --- учётные данные ------------------------------------------------------

    def _save_secret(
        self,
        bound: Library,
        name: str,
        model: Store,
        old_model: Store | None,
        secret: str,
        document: dict[str, Any],
        base_hash: str | None,
    ) -> LibraryDocument:
        """Пишет новый ключ: ``sbx`` (только oci), затем ОС, затем документ."""
        key = registry_password_key(name)
        cs = self._require_credentials()
        previous_os = self._os_get(cs, key)
        client: SecretsApi | None = None
        if model.kind == "oci":
            client = self._require_secrets_client()
        old_sbx = (
            old_model
            if old_model is not None
            and old_model.kind == "oci"
            and old_model.auth.method == "credentials"
            else None
        )
        other = self._same_host_store(bound, name, model)
        other_previous_os = (
            self._os_get_quietly(cs, registry_password_key(other[0])) if other is not None else None
        )
        force = old_sbx is not None or previous_os is not None or other is not None
        other_rollback = (other[1], other_previous_os) if other is not None else None

        sbx_set = False
        if client is not None:
            spec = RegistrySecretSpec(
                registry=model.endpoint,
                username=model.auth.username,
                force=force,
            )
            try:
                client.set_registry_secret(spec, secret)
            except Exception as error:
                raise self._credential_failed("sbx", error) from error
            sbx_set = True

        try:
            cs.set(key, secret)
        except Exception as error:
            self._rollback_os_set(cs, key, previous_os, secret)
            if sbx_set and client is not None:
                self._rollback_sbx_set(
                    client, model.endpoint, old_sbx, previous_os, other=other_rollback
                )
            raise self._credential_failed("os", error) from error

        try:
            return bound.write_document("store", name, document, base_hash)
        except Exception:
            self._rollback_os_set(cs, key, previous_os, secret)
            if sbx_set and client is not None:
                self._rollback_sbx_set(
                    client, model.endpoint, old_sbx, previous_os, other=other_rollback
                )
            raise

    def _clear_secret(
        self,
        bound: Library,
        name: str,
        model: Store,
        old_model: Store | None,
        document: dict[str, Any],
        base_hash: str | None,
    ) -> LibraryDocument:
        """Анонимный вход: удаляет ключ ОС и секрет ``sbx``, затем пишет документ."""
        key = registry_password_key(name)
        cs = self._optional_credentials()
        previous_os: str | None = None
        if cs is not None:
            previous_os = self._os_get(cs, key)

        old_sbx = (
            old_model
            if old_model is not None
            and old_model.kind == "oci"
            and old_model.auth.method == "credentials"
            else None
        )
        should_remove_sbx = model.kind == "oci" and (old_sbx is not None or previous_os is not None)
        client: SecretsApi | None = None
        if should_remove_sbx:
            client = self._secrets_client()

        os_removed = False
        if cs is not None and previous_os is not None:
            try:
                cs.delete(key)
            except Exception as error:
                self._restore_os_value(cs, key, previous_os)
                raise self._credential_failed("os", error) from error
            os_removed = True

        other = self._same_host_store(bound, name, model)
        other_previous_os = (
            self._os_get_quietly(cs, registry_password_key(other[0]))
            if other is not None and cs is not None
            else None
        )
        sbx_removed = False
        if client is not None:
            try:
                client.remove_registry_secret(model.endpoint)
            except Exception as error:
                if os_removed and cs is not None and previous_os is not None:
                    self._restore_os_value(cs, key, previous_os)
                raise self._credential_failed("sbx", error) from error
            sbx_removed = True
            self._restore_other_sbx(client, other, other_previous_os)

        try:
            return bound.write_document("store", name, document, base_hash)
        except Exception:
            if os_removed and cs is not None and previous_os is not None:
                self._restore_os_value(cs, key, previous_os)
            if sbx_removed and client is not None and previous_os is not None:
                restore_model = (
                    old_model if old_model is not None and old_model.kind == "oci" else model
                )
                self._restore_sbx_value(client, restore_model, previous_os)
            raise

    def _existing_document(self, bound: Library, name: str) -> LibraryDocument | None:
        try:
            return bound.read_document("store", name, check_changes=False)
        except CodeError as error:
            if error.body.code == "file.not_found":
                return None
            raise

    def _optional_credentials(self) -> CredentialStore | None:
        """Хранилище ОС, если оно задано и доступно; иначе None."""
        cs = self._credentials
        if cs is None:
            return None
        try:
            if not cs.available():
                return None
        except Exception as error:
            _logger.warning("credential store availability check failed: %s", type(error).__name__)
            return None
        return cs

    def _require_credentials(self) -> CredentialStore:
        cs = self._optional_credentials()
        if cs is None:
            raise self._credential_failed("os")
        return cs

    def _os_get(self, cs: CredentialStore, key: str) -> str | None:
        try:
            return cs.get(key)
        except Exception as error:
            raise self._credential_failed("os", error) from error

    def _secrets_client(self) -> SecretsApi | None:
        provider = self._secrets_provider
        if provider is None:
            return None
        try:
            return provider()
        except Exception as error:
            _logger.warning("secrets provider failed: %s", type(error).__name__)
            return None

    def _require_secrets_client(self) -> SecretsApi:
        client = self._secrets_client()
        if client is None:
            raise self._credential_failed("sbx")
        return client

    def _credential_failed(self, target: str, error: BaseException | None = None) -> CodeError:
        # Наружу — код, причина и безопасная деталь: ни вывода CLI, ни значения.
        reason = credential_failure_reason(target, error)
        if isinstance(error, CodeError):
            detail = error.body.code
        elif error is not None:
            detail = type(error).__name__
        else:
            detail = "unavailable"
        return CodeError(
            ErrorBody(
                code="store.credential_failed",
                params={"reason": reason},
                technical=f"store credential {target} failed: {reason} ({detail})",
                hints=["store.hint.credential_failed"],
            )
        )

    def _same_host_store(self, bound: Library, name: str, model: Store) -> tuple[str, Store] | None:
        """Другое OCI-хранилище с тем же хостом и входом по учётным данным.

        ``sbx secret set --registry`` хранит ключ по хосту, поэтому второе
        подключение к тому же хосту пишется с ``--force``, а при откате в
        ``sbx`` возвращается ключ соседнего хранилища.
        """
        if model.kind != "oci" or model.auth.method != "credentials":
            return None
        endpoint = model.endpoint.strip().lower()
        try:
            summaries = bound.list_documents("store")
        except (CodeError, OSError) as error:
            _logger.warning("store lookup failed: %s", type(error).__name__)
            return None
        for summary in summaries:
            if summary.id == name:
                continue
            try:
                document = bound.read_document("store", summary.id, check_changes=False)
            except (CodeError, OSError):
                continue
            other = cast(Store, document.model)
            if (
                other.kind == "oci"
                and other.auth.method == "credentials"
                and other.endpoint.strip().lower() == endpoint
            ):
                return summary.id, other
        return None

    def _os_get_quietly(self, cs: CredentialStore, key: str) -> str | None:
        try:
            return cs.get(key)
        except Exception as error:
            _logger.warning("credential store read failed: %s", type(error).__name__)
            return None

    def _restore_other_sbx(
        self,
        client: SecretsApi,
        other: tuple[str, Store] | None,
        other_value: str | None,
    ) -> None:
        if other is None or other_value is None:
            return
        other_model = other[1]
        try:
            client.set_registry_secret(
                RegistrySecretSpec(
                    registry=other_model.endpoint,
                    username=other_model.auth.username,
                    force=True,
                ),
                other_value,
            )
        except Exception as error:
            _logger.warning("sbx registry secret restore failed: %s", type(error).__name__)

    def _rollback_os_set(
        self,
        cs: CredentialStore,
        key: str,
        previous: str | None,
        new_value: str,
    ) -> None:
        try:
            if previous is None:
                if cs.get(key) == new_value:
                    cs.delete(key)
            else:
                cs.set(key, previous)
        except Exception as error:
            _logger.warning("credential store rollback failed: %s", type(error).__name__)

    def _restore_os_value(self, cs: CredentialStore, key: str, value: str) -> None:
        try:
            cs.set(key, value)
        except Exception as error:
            _logger.warning("credential store rollback failed: %s", type(error).__name__)

    def _rollback_sbx_set(
        self,
        client: SecretsApi,
        new_endpoint: str,
        old_model: Store | None,
        previous_value: str | None,
        *,
        other: tuple[Store, str | None] | None = None,
    ) -> None:
        # Прежнее значение восстанавливаем, если оно было в хранилище ОС; иначе
        # новый ключ снимаем, чтобы не оставить чужое значение в sbx. Если хост
        # делит другое подключение, возвращаем его ключ.
        if old_model is not None and previous_value is not None:
            self._restore_sbx_value(client, old_model, previous_value)
            return
        if other is not None and other[1] is not None:
            self._restore_sbx_value(client, other[0], other[1])
            return
        try:
            client.remove_registry_secret(new_endpoint)
        except Exception as error:
            _logger.warning("sbx registry secret rollback failed: %s", type(error).__name__)

    def _restore_sbx_value(self, client: SecretsApi, model: Store, value: str) -> None:
        try:
            client.set_registry_secret(
                RegistrySecretSpec(
                    registry=model.endpoint,
                    username=model.auth.username,
                    force=True,
                ),
                value,
            )
        except Exception as error:
            _logger.warning("sbx registry secret rollback failed: %s", type(error).__name__)

    def _credential_state(self, store_id: str, model: Store) -> bool | None:
        if model.auth.method == "anonymous":
            return False
        if self._credential_present is not None:
            return self._credential_present(model)
        cs = self._optional_credentials()
        if cs is None:
            return None
        try:
            value = cs.get(registry_password_key(store_id))
        except Exception as error:
            _logger.warning(
                "credential store read failed for store %s: %s",
                store_id,
                type(error).__name__,
            )
            return None
        return value is not None


def _require_store_name(name: str) -> None:
    if re.fullmatch(IMAGE_NAME_PATTERN, name) is not None:
        return
    raise CodeError(
        ErrorBody(
            code="store.name_invalid",
            params={"name": name},
            technical=f"invalid store name: {name!r}",
        )
    )


def _store_file(name: str) -> str:
    return f"stores/{name}.yaml"


def _file_changed(file_rel: str, base_hash: str | None, current_hash: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="library.file_changed",
            params={"file": file_rel},
            technical=(
                f"base hash mismatch for {file_rel}: client {base_hash!r}, file {current_hash!r}"
            ),
        )
    )


def _secret_invalid() -> CodeError:
    return CodeError(
        ErrorBody(
            code="store.secret_invalid",
            params={},
            technical="registry secret must be non-empty and is not used for anonymous sign-in",
        )
    )


def _store_not_found(name: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="store.not_found",
            params={"value": name},
            technical=f"store {name} not found in library",
        )
    )


__all__ = ["StoreService", "StoreSummary"]
