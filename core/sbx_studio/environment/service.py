"""Служба фактических переменных песочницы (FR-ENV-05).

Перед чтением ``printenv`` проверяется состояние песочницы: остановленная
песочница не будится (``sbx exec`` над остановленной запускает её, M-3) —
вместо этого ответ ``env.sandbox_stopped``. Значения переменных никуда не
логируются и в параметры ошибок CLI не попадают. Список отдаёт секретоподобные
значения под маской; настоящее значение одной переменной читает только явный
показ (``reveal_env``).
"""

from __future__ import annotations

from sbx_studio.environment.env import SandboxEnv, SandboxEnvValue, sandbox_env_entry
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody

#: Код ответа: переменной нет среди фактических переменных песочницы.
VAR_NOT_FOUND_CODE = "env.var_not_found"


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

    def reveal_env(self, name: str, variable: str) -> SandboxEnvValue:
        """Настоящее значение одной переменной работающей песочницы (FR-ENV-05).

        Состояние проверяется ``sbx inspect``: остановленную песочницу чтение не
        будит. Значение читается ``printenv ИМЯ`` в песочнице; переменной нет —
        ``env.var_not_found``.
        """
        client = self.require_client()
        self._require_running(client, name)
        value = client.sandbox_env_value(name, variable)
        if value is None:
            raise CodeError(
                ErrorBody(
                    code=VAR_NOT_FOUND_CODE,
                    params={"name": variable},
                    technical=f"variable {variable} is not set in sandbox {name}",
                )
            )
        return SandboxEnvValue(name=variable, value=value)

    def _require_running(self, client: SbxApi, name: str) -> None:
        """Работающая песочница; отсутствующая — ``sandbox.not_found``, остановленная — 409."""
        try:
            info = client.inspect(name)
        except SbxError as error:
            if _is_sandbox_not_found(error):
                raise CodeError(
                    ErrorBody(
                        code="sandbox.not_found",
                        params={"name": name},
                        technical=error.body.technical or f"sandbox {name} not found",
                        details=list(error.body.details),
                        hints=list(error.body.hints),
                        output=error.body.output,
                    )
                ) from error
            raise
        if info.state != "running":
            raise CodeError(
                ErrorBody(
                    code="env.sandbox_stopped",
                    params={"name": name},
                    technical=f"sandbox {name} is {info.state or 'not running'}",
                )
            )


def _is_sandbox_not_found(error: SbxError) -> bool:
    if error.body.code in ("sandbox.not_found", "sbx.demo_no_record"):
        return True
    if any(detail.code == "cli.sandbox_not_found.cause" for detail in error.body.details):
        return True
    lowered = error.raw.lower()
    return "sandbox" in lowered and "not found" in lowered


__all__ = ["VAR_NOT_FOUND_CODE", "EnvironmentService"]
