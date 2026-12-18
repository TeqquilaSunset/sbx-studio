"""Служба постоянных томов: список, карточка и удаление (FR-VOL-01…03).

Том — «диск», подключённый к папке внутри песочницы; содержимое живёт на
хосте и переживает удаление песочницы. Том принадлежит имени песочницы, поэтому
``sbx`` удаляет его только после удаления песочницы (включая остановленную):
пока песочница есть в списке или том используется, удаление — ``volume.in_use``
с подсказкой ``volume.hint.remove_sandbox``. После команды удаления список
перечитывается: том остался — ``volume.remove_failed``.

Поля ``VolumeView`` — модели API (camelCase): ``sandbox`` — имя песочницы тома,
``sandboxExists`` — песочница с этим именем есть в списке песочниц (включая
остановленную). Размер и права приходят из CLI числом или строкой и в ответе
приводятся к строке.
"""

from __future__ import annotations

from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import VolumeInfo
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody


class VolumeView(CamelModel):
    """Постоянный том в форме API (FR-VOL-01/02)."""

    name: str
    sandbox: str
    path: str
    size: str | None = None
    mode: str | None = None
    mounted: bool = False
    in_use: bool = False
    sandbox_exists: bool = False


class VolumeService:
    """Служба томов поверх адаптера ``sbx``; без клиента — ``system.no_sbx``."""

    def __init__(self, client: SbxApi | None) -> None:
        self._client = client

    def require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client

    def list(self, sandbox: str | None = None) -> list[VolumeView]:
        """Тома, при желании одной песочницы; признак существования песочницы — по списку."""
        client = self.require_client()
        items = client.list_volumes(sandbox or None)
        if not items:
            return []
        known = _sandbox_names(client)
        return [_view(item, known) for item in items]

    def read(self, name: str) -> VolumeView:
        """Карточка тома; неизвестное имя — ``volume.not_found``."""
        client = self.require_client()
        items = client.list_volumes()
        found = next((item for item in items if item.name == name), None)
        if found is None:
            raise _not_found(name)
        return _view(found, _sandbox_names(client))

    def remove(self, name: str) -> None:
        """Удалить том без песочницы; после команды список перечитывается."""
        client = self.require_client()
        view = self.read(name)
        # Без имени владельца не считаем, что песочницы нет: отказ открытый (10.45).
        if view.sandbox_exists or view.in_use or not view.sandbox:
            raise CodeError(
                ErrorBody(
                    code="volume.in_use",
                    params={"name": name, "sandbox": view.sandbox},
                    hints=["volume.hint.remove_sandbox"],
                    technical=(
                        f"volume {name} is retained by sandbox {view.sandbox!r}: "
                        f"sandbox_exists={view.sandbox_exists}, in_use={view.in_use}"
                    ),
                )
            )
        client.remove_volumes([name])
        remaining = client.list_volumes()
        if any(item.name == name for item in remaining):
            raise CodeError(
                ErrorBody(
                    code="volume.remove_failed",
                    params={"name": name},
                    technical=f"volume {name} is still present after volume rm",
                )
            )


def _sandbox_names(client: SbxApi) -> set[str]:
    """Имена песочниц из списка ``sbx ls`` — остановленные тоже считаются."""
    return {summary.name for summary in client.list_sandboxes() if summary.name}


def _text(value: int | float | str | None) -> str | None:
    """Размер и права — строкой; пустое значение — ``None``."""
    if value is None:
        return None
    text = str(value)
    return text or None


def _view(item: VolumeInfo, sandbox_names: set[str]) -> VolumeView:
    return VolumeView(
        name=item.name,
        sandbox=item.sandbox_name,
        path=item.path,
        size=_text(item.size),
        mode=_text(item.mode),
        mounted=item.mounted,
        in_use=item.in_use,
        sandbox_exists=bool(item.sandbox_name) and item.sandbox_name in sandbox_names,
    )


def _not_found(name: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="volume.not_found",
            params={"name": name},
            technical=f"volume {name} is not listed by sbx",
        )
    )


__all__ = ["VolumeService", "VolumeView"]
