"""Служба песочниц: подача операций и синхронные действия с портами (пакет 2.5).

Операции ``sandbox.create``, ``sandbox.start``, ``sandbox.stop`` и
``sandbox.remove`` подаются в двигатель; обработчики — в ``operations.py``.
Публикация и отмена портов — короткие синхронные вызовы адаптера (вызываются
из маршрутов в потоке), проверка доступности — запрос ядра к своей машине.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from typing import Literal

from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.models import Operation
from sbx_studio.sandboxes.files import (
    AGENT_LOG_PATH,
    DEFAULT_LOG_LINES,
    MAX_LOG_LINES,
    AgentLog,
    SandboxDirListing,
    listing_error,
    normalize_sandbox_path,
    parent_path,
    parse_dir_listing,
)
from sbx_studio.sandboxes.operations import (
    SYSTEM_SANDBOX_AGENT,
    SYSTEM_SANDBOX_NAME,
    run_cleanup,
    run_create,
    run_remove,
    run_start,
    run_stop,
)
from sbx_studio.sandboxes.ports import (
    is_port_busy_error,
    port_busy_error,
    port_publish_spec,
    port_unpublish_spec,
    published_port_owner_sync,
)
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import PortMapping
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized
from sbx_studio.store.settings import SettingsStore

_logger = logging.getLogger(__name__)


class CleanupItem(CamelModel):
    """Остановленная песочница в предпросмотре очистки (T-3.9.10, FR-SBX-12)."""

    name: str
    agent: str
    status: str
    image: str
    system: bool
    removable: bool
    reason: Localized | None = None


class CleanupPreview(CamelModel):
    """Предпросмотр очистки: остановленные песочницы и признак защиты."""

    items: list[CleanupItem]


class SandboxService:
    """Служба песочниц: операции действий и порты поверх адаптера ``sbx``."""

    def __init__(
        self,
        client: SbxApi | None,
        engine: OperationEngine,
        settings: SettingsStore,
    ) -> None:
        self._client = client
        self._engine = engine
        self._settings = settings

    @property
    def client(self) -> SbxApi | None:
        return self._client

    @property
    def engine(self) -> OperationEngine:
        return self._engine

    @property
    def settings(self) -> SettingsStore:
        return self._settings

    def require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client

    # --- операции -------------------------------------------------------------

    def submit_create(
        self,
        name: str,
        *,
        template: str | None = None,
        agent: str = "shell",
        workspaces: Sequence[str] = (),
        env: Mapping[str, str] | None = None,
        cpus: int | None = None,
        memory: str | None = None,
        publish: Sequence[str] = (),
        skills: Literal["off", "readonly", "readwrite"] | None = None,
    ) -> Operation:
        """Подать операцию ``sandbox.create`` (без класса очереди: разные имена)."""
        self.require_client()
        items = list(workspaces)
        variables = dict(env or {})
        specs = list(publish)
        return self._engine.submit(
            lambda ctx: run_create(
                ctx,
                self,
                name,
                template=template,
                agent=agent,
                workspaces=items,
                env=variables,
                cpus=cpus,
                memory=memory,
                publish=specs,
                skills=skills,
            ),
            type="sandbox.create",
            title=Localized(code="op.sandbox.create", params={"name": name}),
            object=name,
        )

    def submit_start(self, name: str) -> Operation:
        """Подать операцию ``sandbox.start`` (класс очереди ``sandbox:<имя>``)."""
        self.require_client()
        return self._engine.submit(
            lambda ctx: run_start(ctx, self, name),
            type="sandbox.start",
            title=Localized(code="op.sandbox.start", params={"name": name}),
            object=name,
            params={"name": name},
        )

    def submit_stop(self, name: str, *, restart: bool = False) -> Operation:
        """Подать операцию ``sandbox.stop``; при ``restart`` — ещё и запуск."""
        self.require_client()
        if restart:
            title = Localized(code="op.sandbox.restart", params={"name": name})
        else:
            title = Localized(code="op.sandbox.stop", params={"name": name})
        return self._engine.submit(
            lambda ctx: run_stop(ctx, self, name, restart=restart),
            type="sandbox.stop",
            title=title,
            object=name,
            params={"name": name, "restart": restart},
        )

    def submit_restart(self, name: str) -> Operation:
        """Подать перезапуск: остановка и запуск одной операцией ``sandbox.stop``."""
        return self.submit_stop(name, restart=True)

    def submit_remove(
        self,
        name: str,
        *,
        confirm_name: str | None = None,
        force: bool = False,
    ) -> Operation:
        """Подать операцию ``sandbox.remove`` (удаление через ``sbx rm --force``)."""
        self.require_client()
        return self._engine.submit(
            lambda ctx: run_remove(ctx, self, name, confirm_name=confirm_name, force=force),
            type="sandbox.remove",
            title=Localized(code="op.sandbox.remove", params={"name": name}),
            object=name,
            params={"name": name, "force": force},
        )

    def cleanup_preview(self) -> CleanupPreview:
        """Остановленные песочницы с признаком «можно удалить» (системная защищена)."""
        client = self.require_client()
        items: list[CleanupItem] = []
        for summary in client.list_sandboxes():
            if summary.status != "stopped":
                continue
            image = ""
            agent = summary.agent
            try:
                info = client.inspect(summary.name)
            except SbxError:
                info = None
            if info is not None:
                image = info.image
                agent = info.agent or agent
            system = summary.name == SYSTEM_SANDBOX_NAME or agent == SYSTEM_SANDBOX_AGENT
            items.append(
                CleanupItem(
                    name=summary.name,
                    agent=agent,
                    status=summary.status,
                    image=image,
                    system=system,
                    removable=not system,
                    reason=(
                        Localized(
                            code="sandbox.system_protected",
                            params={"name": summary.name},
                        )
                        if system
                        else None
                    ),
                )
            )
        return CleanupPreview(items=items)

    def submit_cleanup(self, names: Sequence[str]) -> Operation:
        """Подать операцию ``sandbox.cleanup``: удаление выбранных остановленных песочниц."""
        self.require_client()
        batch = list(names)
        return self._engine.submit(
            lambda ctx: run_cleanup(ctx, self, batch),
            type="sandbox.cleanup",
            title=Localized(code="op.sandbox.cleanup", params={"count": len(batch)}),
            object=None,
        )

    # --- порты (синхронные вызовы CLI, маршрут уводит их в поток) -------------

    def publish_port(
        self,
        name: str,
        *,
        sandbox_port: int,
        host_port: int | None = None,
        protocol: str | None = None,
    ) -> list[PortMapping]:
        """Опубликовать порт с привязкой только к ``127.0.0.1``.

        Занятый порт хоста распознаётся по тексту CLI и становится кодированной
        ошибкой ``sandbox.port_busy`` (или ``sandbox.port_busy_unknown``): в
        параметрах порт и имя держащей его работающей песочницы, если найдено.
        """
        client = self.require_client()
        spec = port_publish_spec(sandbox_port, host_port, protocol)
        try:
            return client.publish_port(name, spec)
        except CodeError as error:
            if not is_port_busy_error(error):
                raise
            port = sandbox_port if host_port is None else host_port
            owner = self._published_port_owner(port, exclude=name)
            _logger.warning(
                "host port %s is busy while publishing sandbox %s (owner=%s)",
                port,
                name,
                owner or "unknown",
            )
            raise port_busy_error(
                "sandbox.port_busy", "sandbox.hint.port_busy", port, owner
            ) from error

    def _published_port_owner(self, host_port: int, *, exclude: str) -> str | None:
        """Песочница, публикующая порт хоста; сбой поиска не мешает ошибке."""
        client = self._client
        if client is None:
            return None
        try:
            return published_port_owner_sync(client, host_port, exclude=exclude)
        except Exception as error:
            _logger.warning(
                "port owner lookup failed for host port %s: %s: %s",
                host_port,
                type(error).__name__,
                error,
            )
            return None

    def unpublish_port(self, name: str, host_port: int) -> list[PortMapping]:
        """Отменить публикацию порта хоста по текущему списку ``port ls``."""
        client = self.require_client()
        ports = client.list_ports(name)
        mapping = next((item for item in ports if item.host_port == host_port), None)
        if mapping is None:
            # Публикации с таким портом хоста нет — список остаётся прежним.
            return ports
        return client.unpublish_port(name, port_unpublish_spec(mapping))

    # --- файлы и журнал агента (просмотр, синхронные вызовы CLI) --------------

    def _require_running(self, name: str) -> None:
        """Работающая песочница; иначе — ``sandbox.not_running`` с подсказкой запустить.

        ``sbx exec`` над остановленной песочницей запускает её (справка 7.4), поэтому
        остановленную службу не будит. Ошибки ``inspect`` идут выше как есть.
        """
        client = self.require_client()
        info = client.inspect(name)
        if info.state != "running":
            raise CodeError(
                ErrorBody(
                    code="sandbox.not_running",
                    params={"name": name, "state": info.state},
                    hints=["sandbox.hint.start_first"],
                )
            )

    def list_dir(self, name: str, path: str) -> SandboxDirListing:
        """Содержимое папки песочницы; путь проверяется до вызова CLI."""
        client = self.require_client()
        self._require_running(name)
        target = normalize_sandbox_path(path)
        result = client.list_dir(name, target)
        if result.exit_code == 0:
            return SandboxDirListing(
                sandbox=name,
                path=target,
                parent=parent_path(target),
                entries=parse_dir_listing(target, result.stdout),
            )
        raise listing_error(target, result.stderr)

    def agent_log(self, name: str, limit: int = DEFAULT_LOG_LINES) -> AgentLog:
        """Хвост журнала сервера агента; пока файла нет — ``exists=False``."""
        client = self.require_client()
        limit = max(1, min(limit, MAX_LOG_LINES))
        self._require_running(name)
        result = client.read_file_tail(name, AGENT_LOG_PATH, limit)
        if result.exit_code == 0:
            return AgentLog(
                sandbox=name,
                path=AGENT_LOG_PATH,
                exists=True,
                lines=result.stdout.splitlines(),
            )
        if "No such file or directory" in result.stderr:
            return AgentLog(sandbox=name, path=AGENT_LOG_PATH, exists=False, lines=[])
        raise CodeError(
            ErrorBody(
                code="sandbox.agent_log.failed",
                technical=result.stderr.strip(),
            )
        )


__all__ = ["CleanupItem", "CleanupPreview", "SandboxService"]
