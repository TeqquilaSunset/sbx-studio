"""Общие проверки исхода команд адаптера: отмена, таймаут, ненулевой код.

Вынесено из ``diagnostics.py``, чтобы примеси доменов не дублировали одно и то
же тело ошибки (``SbxError`` с параметрами args/exitCode и фрагментом вывода).
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import cast

from pydantic import JsonValue

from sbx_studio.platform.processes import OutputCallback, OutputStream, ProcessResult
from sbx_studio.sbx.parsers import SbxError, combine_fragments, raw_fragment
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Params

#: Статический фильтр для аргументов в теле ошибки: зарегистрированные значения
#: операции сюда не приходят, но заголовки и ключеподобные строки скрываются всегда.
_ARG_SCRUBBER = SecretScrubber()


def _hidden_args(args: Sequence[str]) -> list[str]:
    """Аргументы для тела ошибки — без значений заголовков и ключей."""
    return _ARG_SCRUBBER.hide_args(args)


def stderr_only(on_output: OutputCallback | None) -> OutputCallback | None:
    """Колбэк вывода команды, чей стандартный вывод - данные для разбора.

    В журнал операции идут только строки ошибок: значение переменной, файл
    конфигурации, эхо ``tee`` и списки моделей не являются журналом.
    """
    if on_output is None:
        return None

    def forward(stream: OutputStream, line: str) -> None:
        if stream == "stderr":
            on_output(stream, line)

    return forward


def ensure_ok(
    result: ProcessResult,
    args: Sequence[str],
    what: str,
    *,
    timeout_seconds: float | None = None,
    timeout_hints: Sequence[str] = (),
) -> None:
    """Проверяет исход текстовой команды: отменён, таймаут или ненулевой код.

    ``timeout_seconds`` добавляет к параметрам ошибки таймаута названный предел
    в секундах, ``timeout_hints`` — подсказки-коды поверх общей подсказки
    справочника (``cli.sbx_timeout.action``).
    """
    if result.cancelled:
        raise SbxError(
            "sbx.cancelled",
            {"args": cast(JsonValue, _hidden_args(args))},
            f"{what}: command was cancelled",
            raw=raw_fragment(combine_fragments(result.stderr, result.stdout)),
        )
    if result.timed_out:
        params: Params = {"args": cast(JsonValue, _hidden_args(args))}
        if timeout_seconds is not None:
            params["timeoutSeconds"] = _seconds_param(timeout_seconds)
        error = SbxError("sbx.timeout", params, f"{what}: command timed out")
        if timeout_hints:
            error.body = error.body.model_copy(
                update={"hints": [*error.body.hints, *timeout_hints]}
            )
        raise error
    if result.exit_code != 0:
        raise SbxError(
            "sbx.command_failed",
            command_params(args, result.exit_code),
            f"{what}: sbx exited with code {result.exit_code}",
            raw=raw_fragment(combine_fragments(result.stderr, result.stdout)),
            exit_code=result.exit_code,
        )


def command_params(args: Sequence[str], exit_code: int | None) -> Params:
    """Параметры ошибки команды: скрытые аргументы и код выхода."""
    # Список строк валиден как JsonValue; cast повторяет стиль client.py.
    return {"args": cast(JsonValue, _hidden_args(args)), "exitCode": exit_code}


def _seconds_param(seconds: float) -> int | float:
    """Предел в секундах для параметров ошибки: целое число — без дробной части."""
    return int(seconds) if float(seconds).is_integer() else seconds


__all__ = ["command_params", "ensure_ok"]
