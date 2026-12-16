"""Служба фактических переменных песочницы (FR-ENV-05).

Перед чтением ``printenv`` проверяется состояние песочницы по списку ``sbx ls``:
остановленная песочница не будится (``sbx exec`` над остановленной запускает её,
M-3) — вместо этого ответ ``env.sandbox_stopped``. Значения переменных никуда
не логируются и в параметры ошибок CLI не попадают.
"""

from __future__ import annotations

from sbx_studio.environment.env import SandboxEnv, sandbox_env_entry
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.problems import CodeError, ErrorBody


class EnvironmentService:
    """Фактические переменные песочницы поверх адаптера ``sbx``."""

    def __init__(self, client: SbxApi | None) -> None:
        self._client = client

    def require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client

    def sandbox_env(self, name: str) -> SandboxEnv:
        """Переменные работающей песочницы; остановленная не запускается (409)."""
        client = self.require_client()
        summaries = client.list_sandboxes()
        summary = next((item for item in summaries if item.name == name), None)
        if summary is None:
            raise CodeError(
                ErrorBody(
                    code="sandbox.not_found",
                    params={"name": name},
                    technical=f"sandbox {name} not found",
                )
            )
        if summary.status != "running":
            raise CodeError(
                ErrorBody(
                    code="env.sandbox_stopped",
                    params={"name": name},
                    technical=f"sandbox {name} is {summary.status or 'not running'}",
                )
            )
        pairs = client.sandbox_env(name)
        return SandboxEnv(
            name=name,
            entries=[sandbox_env_entry(key, value) for key, value in pairs],
        )


__all__ = ["EnvironmentService"]
