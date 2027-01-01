"""Хранилище профилей запуска: файлы `<data_dir>/profiles/<id>.yaml` (5.3).

Запись атомарная, с шапкой-комментарием и полями в порядке таблицы 5.3.
Служебные `createdAt` и `updatedAt` живут в файле: первое ставится при создании,
второе обновляется при каждой записи. Ошибки - `CodeError` с кодами
`profile.id_invalid`, `profile.not_found`, `profile.already_exists`,
`profile.file_invalid`; значения пароля в параметры ошибок не попадают.
"""

from __future__ import annotations

import logging
import threading
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

from pydantic import ValidationError
from ruamel.yaml.comments import CommentedMap

from sbx_studio.library.yaml_io import (
    NEW_FORMATTING,
    YamlDecodeError,
    YamlReadError,
    dump_bytes,
    load_bytes,
    new_map,
    to_plain,
)
from sbx_studio.profiles.models import (
    Profile,
    UnreadableProfileFile,
    validate_profile_id,
)
from sbx_studio.shared.models import format_utc, utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Params
from sbx_studio.store.atomic import atomic_write_bytes

_logger = logging.getLogger(__name__)

PROFILES_DIRNAME = "profiles"

HEADER_COMMENT = (
    "Профиль запуска — файл этой машины: пути в нём машинные, а не общие.\n"
    "Пароль сервера попадает в файл, только если он выбран местом хранения "
    "в настройках приложения."
)


@dataclass(frozen=True, slots=True)
class ProfileScan:
    """Итог чтения каталога профилей: прочитанные профили и нечитаемые файлы."""

    profiles: list[Profile]
    unreadable: list[UnreadableProfileFile]


class ProfileStore:
    """Читает и пишет профили в `<data_dir>/profiles/`; запись атомарная.

    Пароль сервера и устаревшее `credentialRef` попадают в файл ровно в том
    виде, в каком они были в модели: когда файл — место хранения пароля,
    решает служба профилей по настройке приложения.
    """

    def __init__(self, data_dir: Path) -> None:
        self._dir = data_dir / PROFILES_DIRNAME
        self._lock = threading.RLock()

    @property
    def directory(self) -> Path:
        return self._dir

    def path_for(self, profile_id: str) -> Path:
        """Путь файла профиля; неверный идентификатор - `profile.id_invalid`."""
        validate_profile_id(profile_id)
        return self._dir / f"{profile_id}.yaml"

    def list(self) -> list[Profile]:
        """Прочитанные профили по имени файла; битый файл пропускается."""
        return self.scan().profiles

    def scan(self) -> ProfileScan:
        """Все профили и перечень нечитаемых файлов; битый файл не роняет список."""
        with self._lock:
            if not self._dir.is_dir():
                return ProfileScan(profiles=[], unreadable=[])
            paths = sorted(
                (path for path in self._dir.glob("*.yaml") if not path.name.startswith(".")),
                key=lambda path: path.name,
            )
            profiles: list[Profile] = []
            unreadable: list[UnreadableProfileFile] = []
            for path in paths:
                try:
                    profiles.append(self._load_path(path))
                except CodeError as error:
                    _logger.warning("profile file %s is unreadable: %s", path.name, error.body.code)
                    unreadable.append(UnreadableProfileFile(file=path.name, code=error.body.code))
            return ProfileScan(profiles=profiles, unreadable=unreadable)

    def get(self, profile_id: str) -> Profile | None:
        """Профиль по идентификатору; файла нет - `None`."""
        with self._lock:
            path = self.path_for(profile_id)
            if not path.is_file():
                return None
            return self._load_path(path)

    def create(self, profile: Profile) -> Profile:
        """Создаёт файл профиля; `createdAt` и `updatedAt` ставятся сейчас."""
        with self._lock:
            validate_profile_id(profile.id)
            path = self.path_for(profile.id)
            if path.exists():
                raise _error("profile.already_exists", {"id": profile.id})
            now = _now()
            stored = profile.model_copy(update={"created_at": now, "updated_at": now})
            self._write(stored, path)
            return stored

    def update(self, profile: Profile) -> Profile:
        """Заменяет файл профиля; `createdAt` прежнего файла сохраняется."""
        with self._lock:
            validate_profile_id(profile.id)
            existing = self.get(profile.id)
            if existing is None:
                raise _error("profile.not_found", {"id": profile.id})
            stored = profile.model_copy(
                update={
                    "created_at": existing.created_at,
                    "updated_at": _now(),
                }
            )
            self._write(stored, self.path_for(profile.id))
            return stored

    def delete(self, profile_id: str) -> bool:
        """Удаляет файл профиля; истина - файл был и удалён."""
        with self._lock:
            path = self.path_for(profile_id)
            if not path.is_file():
                return False
            path.unlink()
            return True

    # --- чтение и запись одного файла ----------------------------------------

    def _load_path(self, path: Path) -> Profile:
        profile_id = path.stem
        try:
            validate_profile_id(profile_id)
        except CodeError as error:
            raise _file_invalid(profile_id, "invalid file name") from error
        try:
            raw = path.read_bytes()
        except OSError as error:
            raise _file_invalid(
                profile_id, f"unreadable: {type(error).__name__}", technical=str(error)
            ) from None
        try:
            node, _formatting = load_bytes(raw)
        except YamlDecodeError as error:
            raise _file_invalid(profile_id, "invalid utf-8", technical=error.message) from None
        except YamlReadError as error:
            reason = (
                f"syntax error at line {error.line}, column {error.column}"
                if error.line is not None
                else "syntax error"
            )
            raise _file_invalid(profile_id, reason, technical=error.message) from None
        data = to_plain(node)
        if not isinstance(data, dict):
            raise _file_invalid(profile_id, "document is not a mapping")
        file_id = data.get("id")
        if file_id is None or file_id == "":
            data["id"] = profile_id
        elif file_id != profile_id:
            raise _file_invalid(profile_id, "id does not match file name")
        try:
            profile = Profile.model_validate(data)
        except ValidationError as error:
            raise _file_invalid(
                profile_id, _validation_reason(error), technical="profile schema validation failed"
            ) from None
        return profile

    def _write(self, profile: Profile, path: Path) -> None:
        node = _profile_document(profile)
        node.yaml_set_start_comment(HEADER_COMMENT)
        atomic_write_bytes(path, dump_bytes(node, NEW_FORMATTING))


def _now() -> datetime:
    """Текущее время UTC с точностью до миллисекунд, как в файле и ответах API."""
    current = utcnow()
    return current.replace(microsecond=(current.microsecond // 1000) * 1000)


def _profile_document(profile: Profile) -> CommentedMap:
    """Дерево YAML в порядке полей таблицы 5.3; `None`-поля не пишутся."""
    created_at = profile.created_at
    updated_at = profile.updated_at
    if created_at is None or updated_at is None:
        raise ValueError("profile timestamps are not set")
    server: dict[str, Any] = {"port": profile.server.port}
    # Устаревшее `credentialRef` остаётся в файле прежней версии, пока служба не
    # перенесла пароль в место из настроек приложения (T-3.11.14)
    if profile.server.credential_ref is not None:
        server["credentialRef"] = profile.server.credential_ref
    if profile.server.password is not None:
        server["password"] = profile.server.password
    desktop_app = profile.launch.desktop_app
    data: dict[str, Any] = {
        "schema": profile.schema,
        "id": profile.id,
        "title": profile.title,
        "library": profile.library,
        "image": profile.image,
        "imageVersion": profile.image_version,
        "sandbox": {
            "name": profile.sandbox.name,
            "mode": profile.sandbox.mode,
            "workspaces": {
                "primary": profile.sandbox.workspaces.primary,
                "additional": [
                    {
                        "path": item.path,
                        "target": item.target,
                        "readOnly": item.read_only,
                    }
                    for item in profile.sandbox.workspaces.additional
                ],
            },
            "resources": {
                "cpus": profile.sandbox.resources.cpus,
                "memory": profile.sandbox.resources.memory,
            },
            "env": dict(profile.sandbox.env),
            "ports": [
                {"sandbox": item.sandbox, "host": item.host} for item in profile.sandbox.ports
            ],
            "skills": profile.sandbox.skills,
            "clone": profile.sandbox.clone,
            "ephemeral": profile.sandbox.ephemeral,
        },
        "network": {"extraAllow": list(profile.network.extra_allow)},
        "provider": profile.provider,
        "launch": {
            "buildIfMissing": profile.launch.build_if_missing,
            "openClient": profile.launch.open_client,
            "desktopApp": (
                {
                    "exe": desktop_app.exe,
                    "args": list(desktop_app.args),
                    "env": dict(desktop_app.env),
                }
                if desktop_app is not None
                else None
            ),
            "workspaceLink": profile.launch.workspace_link,
        },
        "server": server,
        "autostart": profile.autostart,
        "createdAt": format_utc(created_at),
        "updatedAt": format_utc(updated_at),
    }
    return new_map(data)


def _validation_reason(error: ValidationError) -> str:
    """Краткая причина ошибки схемы без входных значений (там может быть пароль)."""
    parts: list[str] = []
    for item in error.errors(include_url=False, include_input=False):
        location = ".".join(str(part) for part in item.get("loc", ()))
        kind = str(item.get("type", "invalid"))
        parts.append(f"{location}: {kind}" if location else kind)
    return "; ".join(parts) or "validation failed"


def _error(code: str, params: Params, *, technical: str = "") -> CodeError:
    return CodeError(ErrorBody(code=code, params=params, technical=technical))


def _file_invalid(profile_id: str, reason: str, *, technical: str = "") -> CodeError:
    return _error(
        "profile.file_invalid",
        {"id": profile_id, "reason": reason},
        technical=technical or reason,
    )


__all__ = ["HEADER_COMMENT", "PROFILES_DIRNAME", "ProfileScan", "ProfileStore"]
