"""Проверка ключа запросом из песочницы: коды, разбор статуса и служба (FR-SEC-05).

Операцию ``secret.check`` подаёт ``KeyCheckService`` (этот модуль): шаги
``check`` → ``request`` → ``verdict``. Запрос идёт из работающей песочницы
(``sbx exec``): настоящий ключ не покидает хранилище ``sbx`` — прокси
подставляет его сам. Вердикт — данные шага ``verdict``, а не ошибка операции.

Разбор статусов — сценарий F-04: 200 — ключ работает, 401 — ключ неверен,
403 — сеть закрыта для домена, 000 — имя не разрешается на хосте; прочие
ответы — «неопределённо».
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, cast

from pydantic import JsonValue

from sbx_studio.library.models import Provider
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.models import LogLevel, Operation, StepStatus
from sbx_studio.pipeline.runtime import call_cli, checkpoint
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.sandboxes import (
    PROBE_EXIT_NO_CURL,
    PROBE_EXIT_NO_ENV,
)
from sbx_studio.sbx.commands.secrets import scope_matches
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.sbx.service_catalog import find_service
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized, Params

Verdict = Literal["ok", "invalid", "network", "unresolved", "unknown"]
VERDICTS: frozenset[str] = frozenset({"ok", "invalid", "network", "unresolved", "unknown"})

#: Шаги операции ``secret.check`` и коды заголовков шагов.
CHECK_STEPS: tuple[str, ...] = ("check", "request", "verdict")
CHECK_STEP_TITLES: dict[str, str] = {
    "check": "step.secret_check.check",
    "request": "step.secret_check.request",
    "verdict": "step.secret_check.verdict",
}

#: Результат запроса, когда curl недоступен или переменная ключа не попала в песочницу.
REQUEST_SKIP_REASONS: frozenset[str] = frozenset({"no_curl", "no_env"})

TARGET_REQUIRED_CODE = "secret.target_required"
TARGET_AMBIGUOUS_CODE = "secret.target_ambiguous"
SERVICE_UNCHECKABLE_CODE = "secret.service_uncheckable"
SANDBOX_NOT_RUNNING_CODE = "secret.sandbox_not_running"
NOT_FOUND_IN_SCOPE_CODE = "secret.not_found_in_scope"
CHECK_FAILED_CODE = "secret.check_failed"

#: Коды службы, означающие неверный запрос (400); отсутствует — 404,
#: песочница не работает — 409, остальные — 503.
CHECK_VALIDATION_CODES = frozenset(
    {
        TARGET_REQUIRED_CODE,
        TARGET_AMBIGUOUS_CODE,
        "secret.service_unknown",
    }
)
CHECK_NOT_FOUND_CODES = frozenset(
    {"sandbox.not_found", "provider.not_found", "secret.not_found", NOT_FOUND_IN_SCOPE_CODE}
)
CHECK_CONFLICT_CODES = frozenset({SANDBOX_NOT_RUNNING_CODE, SERVICE_UNCHECKABLE_CODE})

#: Коды чтения списка моделей с сервера провайдера (FR-PRV-03, T-3.8.6).
MODELS_SANDBOX_NOT_RUNNING_CODE = "models.sandbox_not_running"
MODELS_NO_CURL_CODE = "models.no_curl"
MODELS_REQUEST_FAILED_CODE = "models.request_failed"
MODELS_UNPARSABLE_CODE = "models.unparsable"
MODELS_CONFLICT_CODES = frozenset(
    {
        MODELS_SANDBOX_NOT_RUNNING_CODE,
        MODELS_NO_CURL_CODE,
        MODELS_REQUEST_FAILED_CODE,
        MODELS_UNPARSABLE_CODE,
        "library.no_current",
    }
)


def decode_key_status(http_code: int | None) -> Verdict:
    """Статус ответа на запрос с ключом — вердикт (F-04)."""
    if http_code is None or http_code == 0:
        return "unresolved"
    if 200 <= http_code < 300:
        return "ok"
    if http_code == 401:
        return "invalid"
    if http_code == 403:
        return "network"
    return "unknown"


# --- цель проверки и служба (T-3.8.1) ---------------------------------------

#: Схема заголовка ключа по умолчанию; значение переменной дописывает ``sh`` внутри песочницы.
DEFAULT_KEY_HEADER = "Authorization: Bearer"


def normalize_key_header(header: str) -> str:
    """Приводит схему заголовка к виду «Имя: префикс» для ``curl -H``.

    Привязка без двоеточия («Authorization») означает имя заголовка — значение
    подставляется после двоеточия; заданная с двоеточием («X-Api-Key:») идёт
    как есть. Семантика привязки — предположительная (7.7, камень).
    """
    return header if ":" in header else f"{header}:"


def models_endpoint(endpoint: str) -> str:
    """Адрес чтения моделей и проверки ключа провайдера: ``<endpoint>/models``."""
    return f"{endpoint.rstrip('/')}/models"


def provider_key_auth(provider: Provider) -> tuple[str | None, str | None]:
    """Переменная и схема заголовка ключа провайдера: ``(env, header)``.

    Без переменной ключа заголовка нет: прокси подставляет сервисный ключ сам
    (ключ по хосту привязки) либо ключ не требуется. ``auth.header`` заменяет
    схему по умолчанию (5.2.3).
    """
    secret = provider.auth.secret
    env = secret.env if secret is not None and secret.env else None
    if env is None:
        return None, None
    if provider.auth.header:
        return env, normalize_key_header(provider.auth.header)
    return env, DEFAULT_KEY_HEADER


@dataclass(frozen=True, slots=True)
class KeyCheckTarget:
    """Цель проверки ключа: вид, имя, адрес запроса и переменная с заголовком."""

    kind: str
    name: str
    url: str
    env: str | None = None
    header: str | None = None

    def detail(self) -> Params:
        """Подробность шага ``check``: ``{target: {kind, name, env?, url, header?}}``."""
        target: dict[str, JsonValue] = {"kind": self.kind, "name": self.name, "url": self.url}
        if self.env is not None:
            target["env"] = self.env
        if self.header is not None:
            target["header"] = self.header
        return {"target": target}


def _is_sandbox_not_found(error: SbxError) -> bool:
    if error.body.code == "sandbox.not_found":
        return True
    if any(detail.code == "cli.sandbox_not_found.cause" for detail in error.body.details):
        return True
    lowered = error.raw.lower()
    return "sandbox" in lowered and "not found" in lowered


def _sandbox_not_found(name: str, error: SbxError) -> CodeError:
    body = error.body
    return CodeError(
        ErrorBody(
            code="sandbox.not_found",
            params={"name": name},
            technical=body.technical or f"sandbox {name} not found",
            details=list(body.details),
            hints=list(body.hints),
            output=body.output,
        )
    )


def _sandbox_not_running(name: str, state: str) -> CodeError:
    """Остановленная песочница не будится: подсказка запустить её саму."""
    return CodeError(
        ErrorBody(
            code=SANDBOX_NOT_RUNNING_CODE,
            params={"name": name, "state": state},
            hints=["sandbox.hint.start_first"],
            technical=f"sandbox {name} is not running: {state}",
        )
    )


def _check_step_title(step_id: str) -> Localized:
    return Localized(code=CHECK_STEP_TITLES[step_id])


async def run_key_check(
    ctx: OperationContext, client: SbxApi, sandbox: str, target: KeyCheckTarget
) -> None:
    """``secret.check``: check → request → verdict; вердикт — данные, не ошибка.

    Сбоем операции считаются только невозможность провести проверку: сбой CLI
    (``,secret.check_failed``) и отмена. Коды выхода сценария 3 и 4 пропускают
    шаг ``request`` с причиной ``no_env``/``no_curl`` и дают вердикт ``unknown``.
    """
    await checkpoint(ctx)
    ctx.step("check", _check_step_title("check"), StepStatus.RUNNING)
    try:
        info = await call_cli(ctx, client, client.inspect, sandbox)
    except SbxError as error:
        if _is_sandbox_not_found(error):
            await ctx.log(f"sandbox {sandbox} was not found", level=LogLevel.ERROR)
            ctx.step(
                "check",
                _check_step_title("check"),
                StepStatus.FAILED,
                detail={"found": False},
            )
            raise _sandbox_not_found(sandbox, error) from error
        raise
    if info.state != "running":
        await ctx.log(f"sandbox {sandbox} is not running: {info.state}", level=LogLevel.ERROR)
        ctx.step(
            "check",
            _check_step_title("check"),
            StepStatus.FAILED,
            detail={"state": info.state},
        )
        raise _sandbox_not_running(sandbox, info.state)
    await ctx.log(
        f"key check: sandbox={sandbox} target={target.kind}:{target.name} url={target.url}"
    )
    ctx.step("check", _check_step_title("check"), StepStatus.SUCCEEDED, detail=target.detail())

    await checkpoint(ctx)
    ctx.step("request", _check_step_title("request"), StepStatus.RUNNING)
    http_code: int | None = None
    requested = False
    try:
        probe = await call_cli(
            ctx,
            client,
            client.sandbox_key_probe,
            sandbox,
            url=target.url,
            header=target.header,
            env=target.env,
            with_body=False,
        )
    except SbxError as error:
        await ctx.log(f"key probe command failed: {error.body.code}", level=LogLevel.ERROR)
        ctx.step("request", _check_step_title("request"), StepStatus.FAILED)
        params: Params = dict(error.body.params)
        if error.exit_code is not None and "exitCode" not in params:
            params["exitCode"] = error.exit_code
        # Тело ошибки CLI переносится целиком: вывод (через фильтр сокрытия
        # операции), код выхода, причина и действие из справочника (FR-GEN-03).
        raise CodeError(
            ErrorBody(
                code=CHECK_FAILED_CODE,
                params=params,
                technical=f"key probe failed in sandbox {sandbox}: {error.body.code}",
                details=list(error.body.details),
                hints=list(error.body.hints),
                output=error.body.output,
            )
        ) from error
    if probe.exit_code == PROBE_EXIT_NO_CURL:
        await ctx.log("curl is not available in sandbox", level=LogLevel.WARNING)
        ctx.step(
            "request",
            _check_step_title("request"),
            StepStatus.SKIPPED,
            detail={"reason": "no_curl"},
        )
    elif probe.exit_code == PROBE_EXIT_NO_ENV:
        await ctx.log("key variable is missing in the sandbox", level=LogLevel.WARNING)
        ctx.step(
            "request",
            _check_step_title("request"),
            StepStatus.SKIPPED,
            detail={"reason": "no_env"},
        )
    else:
        requested = True
        http_code = probe.http_code
        answered = http_code is not None and http_code > 0
        await ctx.log(f"key probe httpCode={http_code}")
        ctx.step(
            "request",
            _check_step_title("request"),
            StepStatus.SUCCEEDED if answered else StepStatus.FAILED,
            detail={"httpCode": http_code},
        )

    await checkpoint(ctx)
    # Запрос не выполнялся (нет curl или переменной) — вердикт «неопределённо»,
    # а не «имя не разрешается»: разбора статуса не было.
    verdict: Verdict = "unknown" if not requested else decode_key_status(http_code)
    await ctx.log(f"key check verdict: {verdict}")
    ctx.step(
        "verdict",
        _check_step_title("verdict"),
        StepStatus.SUCCEEDED if verdict == "ok" else StepStatus.FAILED,
        detail={"verdict": verdict, "httpCode": http_code},
    )


class KeyCheckService:
    """Проверка ключа: цель по запросу и операция ``secret.check``.

    Провайдера читает из текущей библиотеки, встроенный сервис — из каталога
    ``sbx``, пользовательский ключ — из списка ``sbx secret ls``; значения
    ключей службе не нужны и не читаются.
    """

    def __init__(
        self,
        *,
        client: SbxApi | None,
        engine: OperationEngine,
        library: LibraryService,
    ) -> None:
        self._client = client
        self._engine = engine
        self._library = library

    def require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client

    def resolve_target(
        self,
        sandbox: str,
        *,
        provider: str | None = None,
        service: str | None = None,
        env: str | None = None,
    ) -> KeyCheckTarget:
        """Цель проверки; вызывается вне цикла событий (чтения CLI — блокирующие)."""
        given = [name for name, value in _given_targets(provider, service, env) if value]
        if not given:
            raise CodeError(
                ErrorBody(
                    code=TARGET_REQUIRED_CODE,
                    technical="key check needs exactly one of provider, service or env",
                )
            )
        if len(given) > 1:
            raise CodeError(
                ErrorBody(
                    code=TARGET_AMBIGUOUS_CODE,
                    params={"fields": cast(JsonValue, ", ".join(given))},
                    technical=f"key check got several targets: {', '.join(given)}",
                )
            )
        client = self.require_client()
        self._ensure_running(client, sandbox)
        if provider is not None:
            return self._provider_target(provider)
        if service is not None:
            return self._service_target(service)
        return self._env_target(client, env or "", sandbox)

    def submit_check(self, sandbox: str, target: KeyCheckTarget) -> Operation:
        """Подача операции ``secret.check``; вызывается из цикла событий."""
        client = self.require_client()
        return self._engine.submit(
            lambda ctx: run_key_check(ctx, client, sandbox, target),
            type="secret.check",
            title=Localized(code="op.secret.check", params={"target": target.name}),
            object=sandbox,
            cancellable=True,
        )

    def _ensure_running(self, client: SbxApi, sandbox: str) -> None:
        """``sbx exec`` сам поднимает остановленную песочницу — состояние проверяется до вызова."""
        try:
            info = client.inspect(sandbox)
        except SbxError as error:
            if _is_sandbox_not_found(error):
                raise _sandbox_not_found(sandbox, error) from error
            raise
        if info.state != "running":
            raise _sandbox_not_running(sandbox, info.state)

    def _provider_target(self, name: str) -> KeyCheckTarget:
        try:
            document = self._library.current().read_document("provider", name)
        except CodeError as error:
            if error.body.code == "file.not_found":
                raise CodeError(
                    ErrorBody(
                        code="provider.not_found",
                        params={"value": name},
                        technical=f"provider {name} not found in library",
                    )
                ) from error
            raise
        model = cast(Provider, document.model)
        env, header = provider_key_auth(model)
        return KeyCheckTarget(
            kind="provider",
            name=name,
            url=models_endpoint(model.endpoint),
            env=env,
            header=header,
        )

    def _service_target(self, name: str) -> KeyCheckTarget:
        spec = find_service(name)
        if spec is None:
            raise CodeError(
                ErrorBody(
                    code="secret.service_unknown",
                    params={"service": name},
                    technical=f"{name} is not a built-in service of sbx secret set",
                )
            )
        if spec.probe_url is None:
            raise CodeError(
                ErrorBody(
                    code=SERVICE_UNCHECKABLE_CODE,
                    params={"service": name},
                    technical=f"service {name} has no probe url in the catalog",
                )
            )
        # Сервисный ключ прокси подставляет сам: заголовка и переменной нет.
        return KeyCheckTarget(kind="service", name=spec.name, url=spec.probe_url)

    def _env_target(self, client: SbxApi, env: str, sandbox: str) -> KeyCheckTarget:
        try:
            listing = client.list_secrets()
        except SbxError as error:
            raise CodeError(
                ErrorBody(
                    code=CHECK_FAILED_CODE,
                    technical=f"cannot read secret list: {error.body.code}",
                )
            ) from error
        same_env = [entry for entry in listing.custom_secrets if entry.env == env]
        # Ключ песочницы — в её области, глобальный — в глобальной; ключ чужой
        # песочницы для этой проверки не годится (его переменная здесь не действует).
        item = next((entry for entry in same_env if scope_matches(entry.scope, sandbox)), None)
        if item is None:
            item = next(
                (entry for entry in same_env if scope_matches(entry.scope, None)),
                None,
            )
        if item is None:
            if same_env:
                raise CodeError(
                    ErrorBody(
                        code=NOT_FOUND_IN_SCOPE_CODE,
                        params={"env": env, "sandbox": sandbox},
                        technical=(
                            f"custom secret for {env} exists only in other scopes; "
                            f"sandbox {sandbox} has no such key"
                        ),
                    )
                )
            raise CodeError(
                ErrorBody(
                    code="secret.not_found",
                    params={"env": env},
                    technical=f"custom secret for {env} was not found in sbx secret ls",
                )
            )
        if not item.targets:
            raise CodeError(
                ErrorBody(
                    code="secret.not_found",
                    params={"env": env},
                    technical=f"custom secret for {env} was not found in sbx secret ls",
                )
            )
        header = (
            normalize_key_header(item.header_binding) if item.header_binding else DEFAULT_KEY_HEADER
        )
        # Первый хост записи (5.2.3); адрес проверки предположительный (7.7).
        return KeyCheckTarget(
            kind="custom", name=env, url=f"https://{item.targets[0]}/", env=env, header=header
        )


def _given_targets(
    provider: str | None, service: str | None, env: str | None
) -> list[tuple[str, str | None]]:
    return [("provider", provider), ("service", service), ("env", env)]


__all__ = [
    "CHECK_CONFLICT_CODES",
    "CHECK_FAILED_CODE",
    "CHECK_NOT_FOUND_CODES",
    "CHECK_STEPS",
    "CHECK_STEP_TITLES",
    "CHECK_VALIDATION_CODES",
    "DEFAULT_KEY_HEADER",
    "MODELS_CONFLICT_CODES",
    "MODELS_NO_CURL_CODE",
    "MODELS_REQUEST_FAILED_CODE",
    "MODELS_SANDBOX_NOT_RUNNING_CODE",
    "MODELS_UNPARSABLE_CODE",
    "NOT_FOUND_IN_SCOPE_CODE",
    "REQUEST_SKIP_REASONS",
    "SANDBOX_NOT_RUNNING_CODE",
    "SERVICE_UNCHECKABLE_CODE",
    "TARGET_AMBIGUOUS_CODE",
    "TARGET_REQUIRED_CODE",
    "VERDICTS",
    "KeyCheckService",
    "KeyCheckTarget",
    "Verdict",
    "decode_key_status",
    "models_endpoint",
    "normalize_key_header",
    "provider_key_auth",
    "run_key_check",
]
