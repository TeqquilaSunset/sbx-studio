"""Служба постоянных томов: список, карточка и удаление (FR-VOL-01…03).

Том — «диск», подключённый к папке внутри песочницы; содержимое живёт на
хосте и переживает удаление песочницы. Том принадлежит имени песочницы, поэтому
``sbx`` удаляет его только после удаления песочницы (включая остановленную):
пока песочница есть в списке или том используется, удаление — ``volume.in_use``
с подсказкой ``volume.hint.remove_sandbox``. После команды удаления список
перечитывается: том остался — ``volume.remove_failed``.

Удаление как операция ``system.volume_remove`` подаётся методом
``submit_remove``; тип зарегистрирован в ``ops/types.py``, обработчик — в
``volumes/operations.py``, обработчику передаётся движок операций.

Поля ``VolumeView`` — модели API (camelCase): ``sandbox`` — имя песочницы тома,
``sandboxExists`` — песочница с этим именем есть в списке песочниц (включая
остановленную). Размер и права приходят из CLI числом или строкой и в ответе
приводятся к строке.
"""

from __future__ import annotations

from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.models import Operation
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import VolumeInfo
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized
from sbx_studio.volumes.operations import VOLUME_REMOVE_TYPE, run_remove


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

    def __init__(self, client: SbxApi | None, engine: OperationEngine | None = None) -> None:
        self._client = client
        self._engine = engine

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

    def check_removable(self, name: str) -> VolumeView:
        """Проверить, что том можно удалить; несвободный — ``volume.in_use``."""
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
        return view

    def delete_volume(self, name: str) -> None:
        """Команда удаления тома без проверок и сверки."""
        client = self.require_client()
        client.remove_volumes([name])

    def ensure_removed(self, name: str) -> None:
        """Сверка: тома нет в списке; остался — ``volume.remove_failed``."""
        client = self.require_client()
        remaining = client.list_volumes()
        if any(item.name == name for item in remaining):
            raise CodeError(
                ErrorBody(
                    code="volume.remove_failed",
                    params={"name": name},
                    technical=f"volume {name} is still present after volume rm",
                )
            )

    def remove(self, name: str) -> None:
        """Удалить том без песочницы; после команды список перечитывается."""
        self.check_removable(name)
        self.delete_volume(name)
        self.ensure_removed(name)

    def submit_remove(self, name: str) -> Operation:
        """Подать операцию ``system.volume_remove``; проверки — до подачи и в шаге ``check``."""
        self.require_client()
        engine = self._engine
        if engine is None:
            raise RuntimeError("volume operation engine is not configured")
        return engine.submit(
            lambda ctx: run_remove(ctx, self, name),
            type=VOLUME_REMOVE_TYPE,
            title=Localized(code="op.volume.remove", params={"name": name}),
            object=name,
            params={"name": name},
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
