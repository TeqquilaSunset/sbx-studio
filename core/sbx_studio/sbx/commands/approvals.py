"""Команды входящих разрешений (T-3.2.1, FR-NET-08): список, карточка, ответ.

Примесь настоящего клиента (``ApprovalsCommands``) запускает процессы через
``_run`` хоста (``SbxClient``), примесь подделки (``ApprovalsFake``) отвечает
синтетическими демо-данными. Чтения идут с коротким таймаутом; ответ —
меняющая команда, в демо-режиме недоступна (``sbx.demo_no_record``).

Форма элемента JSON живьём не записана (проверка CH-07: нужен запрос из
песочницы, а на машине разработки такие команды запрещены), поэтому разбор
толерантный — по нескольким возможным именам полей (камень в
``07-sbx-cli-reference.md``). Непонятный элемент даёт ``SbxError`` с кодом
``network.approval_unparsable``, а не падение всего списка.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Protocol, cast

from pydantic import JsonValue

from sbx_studio.platform.processes import (
    TIMEOUT_FAST_S,
    TIMEOUT_NORMAL_S,
    OutputCallback,
    ProcessResult,
)
from sbx_studio.sbx.commands._results import ensure_ok
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.text import Params

#: Код ошибки разбора элемента (совпадает с ``network/approvals.py``);
#: строка повторена из-за направления импортов — адаптер не импортирует сеть.
UNPARSABLE_CODE = "network.approval_unparsable"


# --- сборка аргументов (общая для клиента и подделки) ------------------------


def approval_ls_args() -> list[str]:
    return ["policy", "approval", "ls", "--json"]


def approval_inspect_args(approval_id: str) -> list[str]:
    return ["policy", "approval", "inspect", approval_id, "--json"]


def approval_respond_args(approval_id: str, option: str) -> list[str]:
    return ["policy", "approval", "respond", approval_id, "--option", option]


# --- толерантный разбор элемента ---------------------------------------------


@dataclass(frozen=True, slots=True)
class ApprovalOptionRecord:
    """Вариант ответа, как его отдал CLI: идентификатор для ``--option``."""

    id: str
    label: str


@dataclass(frozen=True, slots=True)
class ApprovalRecord:
    """Элемент списка или карточка разрешения в нормализованном виде.

    Поля карточки (``method``, ``path`` и прочие) CLI может не прислать —
    тогда они ``None``; служба сети отображает их как отсутствующие.
    """

    id: str
    sandbox: str
    title: str
    detail: str
    options: list[ApprovalOptionRecord]
    method: str | None = None
    path: str | None = None
    protocol: str | None = None
    resource_type: str | None = None
    reason: str | None = None
    created_at: str | None = None


def _first_str(data: Mapping[str, Any], *keys: str) -> str:
    """Первое непустое строковое поле из перечня возможных имён."""
    for key in keys:
        value = data.get(key)
        if isinstance(value, str) and value:
            return value
    return ""


def _optional_str(data: Mapping[str, Any], *keys: str) -> str | None:
    value = _first_str(data, *keys)
    return value or None


def _parse_option(payload: object) -> ApprovalOptionRecord | None:
    """Вариант ответа; без идентификатора вариант непригоден — пропускается."""
    if not isinstance(payload, Mapping):
        return None
    option_id = _first_str(payload, "id", "optionId", "option_id", "value")
    if not option_id:
        return None
    label = _first_str(payload, "label", "name", "title")
    return ApprovalOptionRecord(id=option_id, label=label or option_id)


def parse_approval_item(payload: object) -> ApprovalRecord:
    """Элемент списка или карточка из ответа CLI; без идентификатора — ошибка разбора."""
    if not isinstance(payload, Mapping):
        raise _unparsable(payload)
    approval_id = _first_str(payload, "id", "approvalId", "approval_id")
    if not approval_id:
        raise _unparsable(payload)
    detail = _first_str(payload, "detail", "details")
    reason = _first_str(payload, "reason")
    # Описанием может быть и `reason`: тогда карточка показывает его в обоих полях.
    if not detail:
        detail = reason
    raw_options = payload.get("options")
    options: list[ApprovalOptionRecord] = []
    if isinstance(raw_options, Sequence) and not isinstance(raw_options, (str, bytes)):
        for entry in raw_options:
            option = _parse_option(entry)
            if option is not None:
                options.append(option)
    return ApprovalRecord(
        id=approval_id,
        sandbox=_first_str(payload, "sandbox", "sandboxId", "sandbox_id"),
        title=_first_str(payload, "title", "resource", "target", "name"),
        detail=detail,
        options=options,
        method=_optional_str(payload, "method"),
        path=_optional_str(payload, "path"),
        protocol=_optional_str(payload, "protocol"),
        resource_type=_optional_str(payload, "resourceType", "resource_type"),
        reason=_optional_str(payload, "reason"),
        created_at=_optional_str(payload, "createdAt", "created_at"),
    )


def parse_approval_list(payload: object) -> list[ApprovalRecord]:
    """Список ожидающих запросов; команда возвращает массив JSON (0.57.0)."""
    items: Sequence[object] | None
    if isinstance(payload, list):
        items = payload
    elif isinstance(payload, Mapping):
        # Толерантность к обёртке: если CLI вернёт объект со списком внутри.
        for key in ("approvals", "items", "pending", "requests"):
            value = payload.get(key)
            if isinstance(value, list):
                items = value
                break
        else:
            items = None
    else:
        items = None
    if items is None:
        raise _unparsable(payload)
    parsed: list[ApprovalRecord] = []
    for index, entry in enumerate(items):
        try:
            parsed.append(parse_approval_item(entry))
        except Exception as error:  # элемент нестандартного вида — код, а не падение
            raise _unparsable(entry, index=index) from error
    return parsed


def parse_approval_detail(payload: object, *, approval_id: str) -> ApprovalRecord:
    """Карточка разрешения; отсутствие идентификатора — ошибка разбора."""
    record = parse_approval_item(payload)
    if record.id != approval_id:
        # CLI прислал чужую карточку: считать её ответом на нельзя.
        raise _unparsable(payload)
    return record


def _unparsable(payload: object, *, index: int | None = None) -> SbxError:
    params: Params = {"what": "approval"}
    if index is not None:
        params["index"] = index
    return SbxError(UNPARSABLE_CODE, params, f"approval item is not parsable: {payload!r:.200}")


# --- общий протокол и примеси ------------------------------------------------


class ApprovalsApi(Protocol):
    """Команды входящих разрешений: их реализуют ``SbxClient`` и ``FakeSbx``."""

    def approval_list(self) -> list[ApprovalRecord]: ...

    def approval_detail(self, approval_id: str) -> ApprovalRecord: ...

    def approval_respond(self, approval_id: str, option: str) -> str: ...


class ApprovalsCommands:
    """Примесь настоящего клиента: чтения на ``_run_and_parse_json``, ответ на ``_run``."""

    if TYPE_CHECKING:
        # Атрибуты хоста (SbxClient): объявлены только для проверки типов.
        def _run(
            self,
            args: Sequence[str],
            *,
            stdin: bytes | None = None,
            timeout: float | None = TIMEOUT_NORMAL_S,
            on_output: OutputCallback | None = None,
        ) -> ProcessResult: ...

        def _run_and_parse_json(
            self,
            args: Sequence[str],
            *,
            what: str,
            stdin: bytes | None = None,
            timeout: float | None = TIMEOUT_NORMAL_S,
            on_output: OutputCallback | None = None,
        ) -> object: ...

    def approval_list(self) -> list[ApprovalRecord]:
        payload = self._run_and_parse_json(
            approval_ls_args(), what="policy approval ls", timeout=TIMEOUT_FAST_S
        )
        return parse_approval_list(payload)

    def approval_detail(self, approval_id: str) -> ApprovalRecord:
        payload = self._run_and_parse_json(
            approval_inspect_args(approval_id),
            what="policy approval inspect",
            timeout=TIMEOUT_FAST_S,
        )
        return parse_approval_detail(payload, approval_id=approval_id)

    def approval_respond(self, approval_id: str, option: str) -> str:
        # Ответ — меняющая команда с текстовым выводом без машинного флага
        # (0.57.0): итог — по коду выхода, текст целиком — в журнал операции.
        args = approval_respond_args(approval_id, option)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S)
        ensure_ok(result, args, "policy approval respond")
        return "\n".join(part for part in (result.stdout, result.stderr) if part)


class ApprovalsFake:
    """Примесь подделки: два синтетических демо-запроса; ответ недоступен.

    Данные демо живут здесь, а не в записи ``policy-approval-ls.json`` —
    настоящая запись остаётся пустым списком (формы элемента живьём нет).
    """

    #: Демо-запросы: TCP-подключение без правила и HTTP-запрос (контракт 3.2).
    DEMO_APPROVALS: tuple[ApprovalRecord, ...] = (
        ApprovalRecord(
            id="network:demo-1",
            sandbox="demo-tls",
            title="api.example.com:443",
            detail="No allow rule matches this connection",
            options=[
                ApprovalOptionRecord(id="allow", label="Allow"),
                ApprovalOptionRecord(id="dismiss", label="Dismiss"),
            ],
            protocol="tcp",
            resource_type="network",
            reason='approval required by policy "default deny"',
        ),
        ApprovalRecord(
            id="network:demo-2",
            sandbox="demo-tls",
            title="GET blocked.example.com:443/v1/data",
            detail="HTTP request requires approval",
            options=[
                ApprovalOptionRecord(id="allow", label="Allow"),
                ApprovalOptionRecord(id="dismiss", label="Dismiss"),
            ],
            method="GET",
            path="/v1/data",
            protocol="tcp",
            resource_type="http",
            reason='approval required by policy "default deny"',
        ),
    )

    def approval_list(self) -> list[ApprovalRecord]:
        return list(self.DEMO_APPROVALS)

    def approval_detail(self, approval_id: str) -> ApprovalRecord:
        for record in self.DEMO_APPROVALS:
            if record.id == approval_id:
                return record
        # Как настоящий CLI для неизвестного идентификатора: код выхода 1.
        args = approval_inspect_args(approval_id)
        raise SbxError(
            "sbx.command_failed",
            {"args": cast(JsonValue, args), "exitCode": 1},
            f"policy approval inspect: sbx exited with code 1 ({approval_id} is not pending)",
            exit_code=1,
        )

    def approval_respond(self, approval_id: str, option: str) -> str:
        # Меняющая команда в демо-режиме недоступна — как команды ключей.
        args = approval_respond_args(approval_id, option)
        raise SbxError(
            "sbx.demo_no_record",
            {"args": cast(JsonValue, args)},
            f"fake sbx: responding to approvals is unavailable in demo: {args}",
        )


__all__ = [
    "UNPARSABLE_CODE",
    "ApprovalOptionRecord",
    "ApprovalRecord",
    "ApprovalsApi",
    "ApprovalsCommands",
    "ApprovalsFake",
    "approval_inspect_args",
    "approval_ls_args",
    "approval_respond_args",
    "parse_approval_detail",
    "parse_approval_item",
    "parse_approval_list",
]
