"""Входящие разрешения: служба списка, карточки и ответа (FR-NET-08, T-3.2.1).

Запрос, который политика не разрешила и не запретила, демон ``sbx`` ставит на
ожидание ответа: ``sbx policy approval ls --json`` перечисляет такие запросы,
``inspect`` показывает подробности, ``respond <id> --option <вариант>`` отвечает.
Ответ — операция ``policy.approval`` (шаги ``respond`` → ``verify``); запрос,
вызвавший подтверждение, уже отклонён — разрешение действует на later запросы.

Коды исхода ответа: вариант, которого нет среди предложенных, — 400 ещё до
вызова CLI; запроса нет в списке и демон о нём не знает — 404; известен, но
больше не ждёт ответа (уже отвечено или снято) — 409; сбой команды — 503.
Сверка после ответа: запроса больше нет в списке.

Форма элемента в JSON живьём не записана (проверка CH-07 открыта: нужен запрос
из песочницы, а на машине разработки такие команды запрещены; запись
``fixtures/sbx/policy-approval-ls.json`` — пустой список). Разбор толерантный —
в адаптере (`sbx/commands/approvals.py`), по нескольким возможным именам полей;
непонятный элемент даёт код ``network.approval_unparsable``, а не падение списка.
"""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Callable
from typing import Protocol

from pydantic import Field

from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.models import LogLevel, Operation, StepStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.approvals import ApprovalRecord
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized

#: Шаги операции ``policy.approval`` и коды заголовков шагов.
APPROVAL_STEPS: tuple[str, ...] = ("respond", "verify")
APPROVAL_STEP_TITLES: dict[str, str] = {
    "respond": "step.policy_approval.respond",
    "verify": "step.policy_approval.verify",
}
APPROVAL_TITLE_CODE = "op.policy.approval"

APPROVAL_NOT_FOUND_CODE = "network.approval_not_found"
APPROVAL_UNAVAILABLE_CODE = "network.approval_unavailable"
APPROVAL_UNPARSABLE_CODE = "network.approval_unparsable"
APPROVAL_OPTION_UNKNOWN_CODE = "network.approval_option_unknown"
APPROVAL_RESPOND_FAILED_CODE = "network.approval_respond_failed"
APPROVAL_EXPIRED_CODE = "network.approval_expired"

#: Коды проверки запроса (400); отсутствует — 404; уже отвечено — 409.
APPROVAL_VALIDATION_CODES = frozenset({APPROVAL_OPTION_UNKNOWN_CODE})
APPROVAL_NOT_FOUND_CODES = frozenset({APPROVAL_NOT_FOUND_CODE})
APPROVAL_CONFLICT_CODES = frozenset({APPROVAL_EXPIRED_CODE})

#: Сбои вызова CLI (разбор ответа — не сбой: его код уходит как есть).
_CLI_FAILURE_CODES = frozenset(
    {"sbx.command_failed", "sbx.timeout", "sbx.cancelled", "sbx.start_failed"}
)


class ApprovalOption(CamelModel):
    """Вариант ответа: идентификатор для ``--option`` и подпись (``allow`` — «Разрешить»)."""

    id: str
    label: str


class ApprovalView(CamelModel):
    """Входящее разрешение в списке: песочница, адрес и варианты ответа."""

    id: str
    sandbox: str
    title: str
    detail: str
    options: list[ApprovalOption]


class ApprovalDetailView(ApprovalView):
    """Карточка разрешения (``policy approval inspect``): что именно спрашивают."""

    method: str | None = None
    path: str | None = None
    protocol: str | None = None
    resource_type: str | None = None
    reason: str | None = None
    created_at: str | None = None


class ApprovalRespondBody(CamelModel):
    """Тело POST /network/approvals/{id}/respond: выбранный вариант ответа."""

    option: str = Field(min_length=1, max_length=64)


class ApprovalsControl(Protocol):
    """Стык службы входящих разрешений."""

    def list(self) -> list[ApprovalView]:
        """Ожидающие ответа разрешения (``policy approval ls --json``)."""

    def detail(self, approval_id: str) -> ApprovalDetailView:
        """Карточка разрешения (``policy approval inspect --json``)."""

    async def submit_respond(self, approval_id: str, option: str) -> Operation:
        """Операция ``policy.approval``: ответить вариантом ``option``."""


class ApprovalsService:
    """Служба входящих разрешений: чтения блокирующие, ответ — операция.

    Чтения (``list``, ``detail``) идут в потоке у вызывающей стороны — маршруты,
    опрос событий и «Доктор» зовут их через ``asyncio.to_thread``. Подача ответа
    — сопрограмма: предпроверка (вариант, существование запроса) читает список
    в потоке до операции, чтобы маршруты ответили 400/404/409 вместо 202.
    """

    def __init__(self, *, client: SbxApi | None, engine: OperationEngine) -> None:
        self._client = client
        self._engine = engine

    def require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client

    def list(self) -> list[ApprovalView]:
        client = self.require_client()
        try:
            records = client.approval_list()
        except SbxError as error:
            raise _cli_failure(error) from error
        return [_view(record) for record in records]

    def detail(self, approval_id: str) -> ApprovalDetailView:
        client = self.require_client()
        try:
            record = client.approval_detail(approval_id)
        except SbxError as error:
            # Код выхода 1 — CLI не знает такого запроса (как у policy inspect
            # «policy or rule not found»); остальные сбои — недоступность.
            if error.body.code == "sbx.command_failed" and error.exit_code == 1:
                raise CodeError(
                    ErrorBody(
                        code=APPROVAL_NOT_FOUND_CODE,
                        technical=f"approval {approval_id} is not pending: {error.body.technical}",
                    )
                ) from error
            raise _cli_failure(error) from error
        return _detail_view(record)

    async def submit_respond(self, approval_id: str, option: str) -> Operation:
        client = self.require_client()
        item = await _pending_item(client, approval_id)
        if item is None:
            # Нет в списке: демон о запросе не знает — 404; знает, но не ждёт
            # ответа (уже отвечено или снято) — 409.
            raise await _not_pending_error(client, approval_id)
        offered = {variant.id for variant in item.options}
        if option not in offered:
            raise CodeError(
                ErrorBody(
                    code=APPROVAL_OPTION_UNKNOWN_CODE,
                    params={"option": option},
                    technical=(
                        f"option {option} is not offered by approval {approval_id}: "
                        f"{', '.join(sorted(offered)) or 'no options'}"
                    ),
                )
            )
        object_name = item.sandbox or approval_id
        return self._engine.submit(
            lambda ctx: _run_respond(ctx, client, approval_id, option),
            type="policy.approval",
            title=Localized(code=APPROVAL_TITLE_CODE, params={"sandbox": object_name}),
            object=object_name,
            cancellable=True,
        )


def _view(record: ApprovalRecord) -> ApprovalView:
    return ApprovalView(
        id=record.id,
        sandbox=record.sandbox,
        title=record.title,
        detail=record.detail,
        options=[ApprovalOption(id=option.id, label=option.label) for option in record.options],
    )


def _detail_view(record: ApprovalRecord) -> ApprovalDetailView:
    return ApprovalDetailView(
        id=record.id,
        sandbox=record.sandbox,
        title=record.title,
        detail=record.detail,
        options=[ApprovalOption(id=option.id, label=option.label) for option in record.options],
        method=record.method,
        path=record.path,
        protocol=record.protocol,
        resource_type=record.resource_type,
        reason=record.reason,
        created_at=record.created_at,
    )


def _cli_failure(error: SbxError) -> CodeError:
    """Сбой чтения CLI — недоступность списка разрешений; разбор уходит как есть."""
    if error.body.code not in _CLI_FAILURE_CODES:
        return error
    return CodeError(
        ErrorBody(
            code=APPROVAL_UNAVAILABLE_CODE,
            params={"exitCode": error.exit_code},
            output=error.body.output,
            technical=f"policy approval ls failed: {error.body.technical}",
        )
    )


async def _pending_item(client: SbxApi, approval_id: str) -> ApprovalRecord | None:
    """Запрос из списка ожидающих; сбой чтения — недоступность."""
    try:
        records = await asyncio.to_thread(client.approval_list)
    except SbxError as error:
        raise _cli_failure(error) from error
    return next((record for record in records if record.id == approval_id), None)


async def _not_pending_error(client: SbxApi, approval_id: str) -> CodeError:
    """Различает 404 (демон не знает запрос) и 409 (уже отвечено или снято)."""
    try:
        await asyncio.to_thread(client.approval_detail, approval_id)
    except SbxError as error:
        if error.body.code == "sbx.command_failed" and error.exit_code == 1:
            return CodeError(
                ErrorBody(
                    code=APPROVAL_NOT_FOUND_CODE,
                    technical=f"approval {approval_id} is unknown: {error.body.technical}",
                )
            )
        return _cli_failure(error)
    return CodeError(
        ErrorBody(
            code=APPROVAL_EXPIRED_CODE,
            technical=f"approval {approval_id} is known to the daemon but not pending",
        )
    )


def _step_title(step_id: str) -> Localized:
    return Localized(code=APPROVAL_STEP_TITLES[step_id])


async def _checkpoint(ctx: OperationContext) -> None:
    if ctx.cancel.is_set():
        raise asyncio.CancelledError


async def _call_cli[T](ctx: OperationContext, api: SbxApi, call: Callable[[], T]) -> T:
    """Вызов CLI в потоке с отменой: ``cancel_active`` останавливает дерево процессов."""
    await _checkpoint(ctx)
    task = asyncio.ensure_future(asyncio.to_thread(call))
    cancelled = asyncio.ensure_future(ctx.cancel.wait())
    try:
        await asyncio.wait({task, cancelled}, return_when=asyncio.FIRST_COMPLETED)
        if ctx.cancel.is_set():
            # Команда короткая, но её процесс должен умереть вместе с операцией.
            await asyncio.to_thread(api.cancel_active)
            raise asyncio.CancelledError
        return task.result()
    finally:
        cancelled.cancel()
        if not task.done():
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task


async def _log_output(ctx: OperationContext, output: str, command: str) -> None:
    await ctx.log(f"command: {command}")
    lines = output.splitlines()
    if not lines:
        await ctx.log("(no output)", level=LogLevel.DEBUG)
    for line in lines:
        await ctx.log(line)


async def _run_respond(
    ctx: OperationContext, client: SbxApi, approval_id: str, option: str
) -> None:
    """Ответ на запрос: команда ``respond`` и сверка списка (запроса больше нет)."""
    await _checkpoint(ctx)
    ctx.step("respond", _step_title("respond"), StepStatus.RUNNING)
    try:
        output = await _call_cli(ctx, client, lambda: client.approval_respond(approval_id, option))
    except SbxError as error:
        await ctx.log(f"respond failed: {error.body.code}", level=LogLevel.ERROR)
        ctx.step("respond", _step_title("respond"), StepStatus.FAILED)
        if error.body.code == "sbx.demo_no_record":
            # Демо-отказ виден как есть — как у меняющих команд ключей (10.12).
            raise
        raise CodeError(
            ErrorBody(
                code=APPROVAL_RESPOND_FAILED_CODE,
                params={"exitCode": error.exit_code},
                output=error.body.output,
                technical=f"policy approval respond failed: {error.body.technical}",
            )
        ) from error
    await _log_output(ctx, output, f"sbx policy approval respond {approval_id} --option {option}")
    ctx.step("respond", _step_title("respond"), StepStatus.SUCCEEDED)

    await _checkpoint(ctx)
    ctx.step("verify", _step_title("verify"), StepStatus.RUNNING)
    try:
        fresh = await _call_cli(ctx, client, client.approval_list)
    except SbxError as error:
        await ctx.log(f"verify failed: {error.body.code}", level=LogLevel.ERROR)
        ctx.step("verify", _step_title("verify"), StepStatus.FAILED)
        raise CodeError(
            ErrorBody(
                code=APPROVAL_RESPOND_FAILED_CODE,
                params={"exitCode": error.exit_code},
                output=error.body.output,
                technical=f"approval list after respond failed: {error.body.technical}",
            )
        ) from error
    if any(record.id == approval_id for record in fresh):
        await ctx.log(
            f"approval {approval_id} is still pending after respond", level=LogLevel.ERROR
        )
        ctx.step("verify", _step_title("verify"), StepStatus.FAILED)
        raise CodeError(
            ErrorBody(
                code=APPROVAL_RESPOND_FAILED_CODE,
                technical=f"approval {approval_id} is still pending after respond",
            )
        )
    await ctx.log(f"verified: approval {approval_id} is no longer pending")
    ctx.step("verify", _step_title("verify"), StepStatus.SUCCEEDED)


__all__ = [
    "APPROVAL_CONFLICT_CODES",
    "APPROVAL_NOT_FOUND_CODE",
    "APPROVAL_NOT_FOUND_CODES",
    "APPROVAL_OPTION_UNKNOWN_CODE",
    "APPROVAL_RESPOND_FAILED_CODE",
    "APPROVAL_STEPS",
    "APPROVAL_STEP_TITLES",
    "APPROVAL_TITLE_CODE",
    "APPROVAL_UNAVAILABLE_CODE",
    "APPROVAL_UNPARSABLE_CODE",
    "APPROVAL_VALIDATION_CODES",
    "ApprovalDetailView",
    "ApprovalOption",
    "ApprovalRespondBody",
    "ApprovalView",
    "ApprovalsControl",
    "ApprovalsService",
]
