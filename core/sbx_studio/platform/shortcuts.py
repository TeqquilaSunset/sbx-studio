"""Ярлыки Windows (``.lnk``): создание, каталоги рабочего стола и меню «Программы» (FR-PRF-09).

Единственное место с этой логикой. PowerShell вызывается через ``-EncodedCommand``
(base64 от UTF-16LE): текст скрипта не попадает в командную строку, а пользовательские
значения передаются отдельно в base64 (UTF-8) и декодируются внутри PowerShell —
так типографские кавычки U+2018..U+201B и ``$()`` остаются данными. Не Windows —
кодированная ошибка ``shortcut.unsupported_platform``.
"""

from __future__ import annotations

import base64
import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Literal

from sbx_studio.platform.processes import TIMEOUT_NORMAL_S, ProcessResult, ProcessRunner
from sbx_studio.shared.problems import CodeError, ErrorBody

POWERSHELL_EXECUTABLE = "powershell.exe"
SHORTCUT_SUFFIX = ".lnk"
SHORTCUT_PREFIX = "sbx-studio "
#: Предел имени файла ярлыка вместе с расширением и префиксом.
MAX_SHORTCUT_FILENAME_LENGTH = 120
#: Сколько символов вывода PowerShell сохранять в техническом тексте ошибки.
ERROR_TAIL_LENGTH = 2000

# Недопустимые в имени файла Windows символы и управляющие коды.
_INVALID_FILENAME_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f\x7f]')


def _error(code: str, technical: str, hints: list[str] | None = None) -> CodeError:
    return CodeError(ErrorBody(code=code, technical=technical, hints=list(hints) if hints else []))


def _require_windows() -> None:
    if sys.platform != "win32":
        raise _error(
            "shortcut.unsupported_platform",
            f"Windows shortcuts are not supported on {sys.platform}",
        )


def _ps_text(value: str) -> str:
    """Выражение PowerShell со строкой из base64 (UTF-8).

    Base64 состоит только из ASCII-символов, поэтому значение не может закрыть
    литерал PowerShell ни прямым, ни типографским апострофом (U+2018..U+201B).
    """
    encoded = base64.b64encode(value.encode("utf-8")).decode("ascii")
    return f"[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{encoded}'))"


def _encode_script(script: str) -> str:
    """Текст скрипта для ``-EncodedCommand``: base64 от UTF-16LE."""
    return base64.b64encode(script.encode("utf-16-le")).decode("ascii")


def _powershell_command(script: str) -> list[str]:
    return [
        POWERSHELL_EXECUTABLE,
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        _encode_script(script),
    ]


def _succeeded(result: ProcessResult) -> bool:
    return result.exit_code == 0 and not result.cancelled and not result.timed_out


def _output_tail(result: ProcessResult) -> str:
    parts = [part.strip() for part in (result.stderr, result.stdout) if part.strip()]
    text = "\n".join(parts)
    if text:
        return text[-ERROR_TAIL_LENGTH:]
    if result.timed_out:
        return "powershell timed out"
    if result.cancelled:
        return "powershell was cancelled"
    return f"powershell exited with code {result.exit_code}"


def _run_powershell(script: str, runner: ProcessRunner | None) -> ProcessResult:
    command = _powershell_command(script)
    active = runner if runner is not None else ProcessRunner()
    try:
        return active.run(command, timeout=TIMEOUT_NORMAL_S)
    except OSError as error:
        raise _error("shortcut.create_failed", f"powershell failed: {error}") from error


def create_shortcut(
    *,
    target: str,
    arguments: list[str],
    shortcut_path: Path,
    description: str,
    working_dir: str | None = None,
    runner: ProcessRunner | None = None,
) -> None:
    """Создаёт ярлык Windows через COM ``WScript.Shell`` в PowerShell.

    Аргументы собираются в одну строку командной строки ярлыка
    (``subprocess.list2cmdline``); ошибка PowerShell — ``shortcut.create_failed``.
    """
    _require_windows()
    lines = [
        "$ErrorActionPreference = 'Stop'",
        "$shell = New-Object -ComObject WScript.Shell",
        f"$shortcut = $shell.CreateShortcut({_ps_text(str(shortcut_path))})",
        f"$shortcut.TargetPath = {_ps_text(target)}",
        f"$shortcut.Arguments = {_ps_text(subprocess.list2cmdline(arguments))}",
        f"$shortcut.Description = {_ps_text(description)}",
    ]
    if working_dir is not None:
        lines.append(f"$shortcut.WorkingDirectory = {_ps_text(working_dir)}")
    lines.append("$shortcut.Save()")
    result = _run_powershell("\n".join(lines), runner)
    if not _succeeded(result):
        raise _error("shortcut.create_failed", _output_tail(result))


def shortcut_locations(
    runner: ProcessRunner | None = None,
) -> dict[Literal["desktop", "programs"], Path]:
    """Каталоги рабочего стола и меню «Программы» текущего пользователя.

    Каталоги вычисляет PowerShell (``[Environment]::GetFolderPath``) и отдаёт
    JSON в стандартном выводе — с UTF-8 для кириллических имён пользователей.
    """
    _require_windows()
    script = (
        "$ErrorActionPreference = 'Stop'\n"
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n"
        "$desktop = [Environment]::GetFolderPath('Desktop')\n"
        "$programs = [Environment]::GetFolderPath('Programs')\n"
        "@{ desktop = $desktop; programs = $programs } | ConvertTo-Json -Compress\n"
    )
    result = _run_powershell(script, runner)
    if not _succeeded(result):
        raise _error("shortcut.create_failed", _output_tail(result))
    try:
        payload = json.loads(result.stdout.strip())
    except ValueError as error:
        raise _error(
            "shortcut.create_failed",
            f"malformed shortcut locations output: {error}",
        ) from error
    if not isinstance(payload, dict):
        raise _error("shortcut.create_failed", "malformed shortcut locations output")
    desktop = payload.get("desktop")
    programs = payload.get("programs")
    if not isinstance(desktop, str) or not desktop or not isinstance(programs, str) or not programs:
        raise _error("shortcut.create_failed", "shortcut locations are empty")
    return {"desktop": Path(desktop), "programs": Path(programs)}


def shortcut_filename(title: str) -> str:
    """Имя файла ярлыка: ``sbx-studio <заголовок>.lnk`` без недопустимых символов.

    Недопустимые символы имени файла заменяются на ``_``; полное имя вместе с
    расширением обрезается до 120 символов.
    """
    cleaned = _INVALID_FILENAME_CHARS.sub("_", title).strip().rstrip(". ")
    base = f"{SHORTCUT_PREFIX}{cleaned}" if cleaned else SHORTCUT_PREFIX.rstrip()
    room = MAX_SHORTCUT_FILENAME_LENGTH - len(SHORTCUT_SUFFIX)
    if len(base) > room:
        base = base[:room].rstrip(". ")
    return f"{base}{SHORTCUT_SUFFIX}"


__all__ = [
    "MAX_SHORTCUT_FILENAME_LENGTH",
    "POWERSHELL_EXECUTABLE",
    "create_shortcut",
    "shortcut_filename",
    "shortcut_locations",
]
