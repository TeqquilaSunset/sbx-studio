"""Ошибка с кодом, параметрами и подробностями — общий вид для API и операций (раздел 10.9)."""

from __future__ import annotations

from pydantic import Field

from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.text import Params


class Issue(CamelModel):
    """Одна подробность ошибки: где и что не так.

    Пользовательский текст интерфейс собирает по `code` и `params`; `hint` —
    код подсказки из того же словаря. Свободный текст в подробности не пишется:
    пояснение разработчику принадлежит `technical` тела ошибки.
    """

    file: str | None = None
    key: str | None = None
    line: int | None = None
    column: int | None = None
    code: str
    params: Params = Field(default_factory=dict)
    hint: str | None = None


class ErrorBody(CamelModel):
    """Тело ошибки: код для интерфейса, технический текст для журналов.

    `output` — ограниченный фрагмент вывода CLI для карточки ошибки (FR-GEN-03);
    у ошибок не из CLI он пуст.
    """

    code: str
    params: Params = Field(default_factory=dict)
    technical: str = ""
    details: list[Issue] = Field(default_factory=list)
    hints: list[str] = Field(default_factory=list)
    output: str = ""


class CodeError(Exception):
    """Исключение ядра с телом ошибки; слои выше переводят его в ApiError или в ошибку операции."""

    def __init__(self, body: ErrorBody) -> None:
        super().__init__(body.technical or body.code)
        self.body = body
