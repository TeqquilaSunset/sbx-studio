"""Команды навыков агентов: ``skills ls/add/update/import/rm`` (FR-SKL-01…05).

Примесь настоящего клиента (``SkillsCommands``) работает через ``_run`` и
``_runner`` хоста (``SbxClient``); примесь подделки (``SkillsFake``) отвечает
из записи ``skills-ls.json`` и меняет список в памяти, печатая строки из
записанных выводов (``tools/checks/skills/captures``).

Список навыков приходит JSON-объектом ``{"store", "skills"}`` — только имена.
Dry-run импорта — текстом: каталоги агентов (найденные и отсутствующие) и
строки ``Would import skill "<имя>"``. После каждой меняющей команды список
читается заново для сверки результата.

``add`` и ``update`` клонируют репозиторий по сети — длительные команды без
таймаута, с отменой по событию ``cancel`` тактом ``SKILLS_POLL_SEC`` (как
``build_kit``). Ошибки CLI разбираются ``parse_skills_error``: отсутствующий
в репозитории навык, требование подтверждения и обновление импортированного
с компьютера навыка.
"""

from __future__ import annotations

import re
import threading
from typing import TYPE_CHECKING, Protocol

from pydantic import Field

from sbx_studio.platform.processes import TIMEOUT_NORMAL_S, OutputCallback, current_scope
from sbx_studio.sbx.commands._results import command_params, ensure_ok, stderr_only
from sbx_studio.sbx.models import TolerantModel
from sbx_studio.sbx.parsers import (
    FAKE_STDERR_EXIT_125,
    SbxError,
    combine_fragments,
    get_sequence,
    parse_json,
    raw_fragment,
)
from sbx_studio.shared.problems import CodeError, ErrorBody

if TYPE_CHECKING:
    from collections.abc import Callable, Sequence

    from sbx_studio.platform.processes import (
        CommandScope,
        ProcessHandle,
        ProcessResult,
        ProcessRunner,
    )
    from sbx_studio.sbx.fixtures import SbxRecord

#: Такт проверки события отмены у длительных команд add и update.
SKILLS_POLL_SEC = 0.2

#: Вывод ``skills import --dry-run`` с известных папок агентов хоста (CH-29).
_DEMO_IMPORT_PREVIEW = "\n".join(
    [
        r"Skills directory found at <домашний каталог>\.agents\skills:",
        'Would import skill "example-skill-a"',
        'Would import skill "example-skill-b"',
        r"No skills directory found at <домашний каталог>\.claude\skills; nothing to import",
        r"No skills directory found at <домашний каталог>\.config\opencode\skills; "
        "nothing to import",
        r"No skills directory found at <домашний каталог>\.copilot\skills; nothing to import",
        r"No skills directory found at <домашний каталог>\.cursor\skills; nothing to import",
        r"No skills directory found at <домашний каталог>\.factory\skills; nothing to import",
        r"Dry run: 2 skills would be imported into <состояние sbx>\agent-skills",
    ]
)

#: Доступные навыки демо-репозитория — из перечня ошибки ``add`` (CH-29).
_DEMO_REPO_SKILLS: tuple[str, ...] = (
    "academy-guide",
    "algorithmic-art",
    "brand-guidelines",
    "canvas-design",
    "claude-api",
    "discernment-nudge",
    "doc-coauthoring",
    "docx",
    "frontend-design",
    "internal-comms",
    "mcp-builder",
    "pdf",
    "pptx",
    "skill-creator",
    "slack-gif-creator",
    "template-skill",
    "theme-factory",
    "web-artifacts-builder",
    "webapp-testing",
    "xlsx",
)

#: Строки вывода меняющих команд из записей CH-29.
_ADD_HINT = (
    "Sandboxes sharing skills read-only link store entries at start, so a newly stored "
    "skill appears there after their next start; read-write sandboxes see it immediately. "
    "Agents may also scan skills only on startup."
)
_CONFIRM_STDIN = (
    "error: stdin is not a terminal; run this command in a terminal to answer the prompt"
)


# --- модели адаптера --------------------------------------------------------


class SkillsListing(TolerantModel):
    """Ответ ``sbx skills ls --format json``: хранилище и имена навыков."""

    store: str | None = None
    skills: list[str] = Field(default_factory=list)


class ImportDirectory(TolerantModel):
    """Каталог агента хоста в сухом прогоне импорта: путь и найден ли он."""

    path: str = ""
    found: bool = False


class ImportItem(TolerantModel):
    """Навык, который будет импортирован из каталога агента хоста."""

    name: str = ""
    source: str = ""


class SkillsImportPreview(TolerantModel):
    """Разобранный сухой прогон ``sbx skills import --dry-run``."""

    directories: list[ImportDirectory] = Field(default_factory=list)
    items: list[ImportItem] = Field(default_factory=list)
    total: int = 0


# --- сборка аргументов (общая для клиента и подделки) -----------------------


def skills_ls_args() -> list[str]:
    return ["skills", "ls", "--format", "json"]


def skills_import_preview_args() -> list[str]:
    return ["skills", "import", "--dry-run"]


def skills_import_args(force: bool) -> list[str]:
    args = ["skills", "import"]
    if force:
        args.append("--force")
    return args


def skills_add_args(repository: str, names: Sequence[str], force: bool = False) -> list[str]:
    args = ["skills", "add", repository]
    for name in names:
        args += ["--skill", name]
    if force:
        args.append("--force")
    return args


def skills_update_args(names: Sequence[str]) -> list[str]:
    return ["skills", "update", *names]


def skills_remove_args(name: str) -> list[str]:
    return ["skills", "rm", name, "--force"]


# --- разбор выводов ---------------------------------------------------------


_FOUND_RE = re.compile(r"^Skills directory found at (.+):\s*$")
_NOT_FOUND_RE = re.compile(r"^No skills directory found at (.+?); nothing to import\s*$")
_WOULD_IMPORT_RE = re.compile(r'^Would import skill "([^"]+)"\s*$')
_TOTAL_RE = re.compile(r"^Dry run:\s*(\d+) skills? would be imported\b")

#: Каталоги агентов хоста в порядке проверки и имя источника навыка.
_SOURCE_BY_DIR: tuple[tuple[str, str], ...] = (
    (".agents/skills", "agents"),
    (".claude/skills", "claude"),
    (".config/opencode/skills", "opencode"),
    (".copilot/skills", "copilot"),
    (".cursor/skills", "cursor"),
    (".factory/skills", "factory"),
)

_NOT_IN_REPOSITORY_RE = re.compile(
    r'skill "(?P<skill>[^"]+)" not found in repository; available skills:\s*(?P<available>.+)'
)
_NOT_FROM_REPOSITORY_RE = re.compile(
    r'skill "(?P<skill>[^"]+)" was not installed from a repository'
)
_CONFIRMATION_MARKERS = ("stdin is not a terminal", "prompts are disabled")


def parse_skills_ls(text: str) -> SkillsListing:
    """Разбирает JSON ``skills ls``; неверный ответ — ``sbx.parse_failed``."""
    payload = parse_json(text, what="skills ls", raw=text)
    if not isinstance(payload, dict):
        raise SbxError(
            "sbx.parse_failed",
            {"expected": "object", "got": type(payload).__name__, "what": "skills ls"},
            f"skills ls: expected a JSON object, got {type(payload).__name__}",
            raw=raw_fragment(text),
        )
    store_value = payload.get("store")
    store = store_value if isinstance(store_value, str) and store_value != "" else None
    skills = [item for item in get_sequence(payload, "skills") if isinstance(item, str)]
    return SkillsListing(store=store, skills=skills)


def import_source(path: str) -> str:
    """Источник навыка по каталогу агента: ``agents``, ``claude``, ``opencode``…"""
    normalized = path.replace("\\", "/").rstrip("/").lower()
    for suffix, source in _SOURCE_BY_DIR:
        if normalized.endswith(suffix):
            return source
    return ""


def parse_skills_import_preview(text: str) -> SkillsImportPreview:
    """Разбирает текстовый сухой прогон импорта навыков.

    Строки ``Skills directory found at …`` и ``No skills directory found at …``
    дают каталоги, ``Would import skill "…"`` — навыки с источником текущего
    найденного каталога, ``Dry run: N skills …`` — итог (без итоговой строки —
    число найденных навыков).
    """
    directories: list[ImportDirectory] = []
    items: list[ImportItem] = []
    current_source = ""
    total: int | None = None
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        found = _FOUND_RE.match(line)
        if found is not None:
            path = found.group(1).strip()
            directories.append(ImportDirectory(path=path, found=True))
            current_source = import_source(path)
            continue
        missing = _NOT_FOUND_RE.match(line)
        if missing is not None:
            path = missing.group(1).strip()
            directories.append(ImportDirectory(path=path, found=False))
            current_source = ""
            continue
        would = _WOULD_IMPORT_RE.match(line)
        if would is not None:
            items.append(ImportItem(name=would.group(1), source=current_source))
            continue
        total_match = _TOTAL_RE.match(line)
        if total_match is not None:
            total = int(total_match.group(1))
    return SkillsImportPreview(
        directories=directories,
        items=items,
        total=total if total is not None else len(items),
    )


def parse_skills_error(text: str) -> CodeError:
    """Разбирает известные ошибки ``sbx skills`` в кодированную ошибку.

    ``not found in repository; available skills: …`` → ``skills.not_in_repository``
    (параметры ``skill`` и ``available``); ``stdin is not a terminal`` и
    ``prompts are disabled`` → ``skills.confirmation_required`` с подсказкой
    ``skills.hint.force``; ``was not installed from a repository`` →
    ``skills.update_unsupported``; прочее — ``sbx.command_failed``.
    """
    match = _NOT_IN_REPOSITORY_RE.search(text)
    if match is not None:
        return CodeError(
            ErrorBody(
                code="skills.not_in_repository",
                params={
                    "skill": match.group("skill"),
                    "available": match.group("available").strip(),
                },
                technical=text.strip(),
                output=raw_fragment(text),
            )
        )
    lowered = text.lower()
    if any(marker in lowered for marker in _CONFIRMATION_MARKERS):
        return CodeError(
            ErrorBody(
                code="skills.confirmation_required",
                hints=["skills.hint.force"],
                technical=text.strip(),
                output=raw_fragment(text),
            )
        )
    match = _NOT_FROM_REPOSITORY_RE.search(text)
    if match is not None:
        return CodeError(
            ErrorBody(
                code="skills.update_unsupported",
                params={"skill": match.group("skill")},
                technical=text.strip(),
                output=raw_fragment(text),
            )
        )
    return CodeError(
        ErrorBody(
            code="sbx.command_failed",
            technical=text.strip() or "skills command failed",
            output=raw_fragment(text),
        )
    )


# --- общий протокол и примеси ------------------------------------------------


class SkillsApi(Protocol):
    """Команды навыков: их реализуют ``SbxClient`` и ``FakeSbx``."""

    def list_skills(self, *, on_output: OutputCallback | None = None) -> SkillsListing: ...

    def preview_skills_import(
        self, *, on_output: OutputCallback | None = None
    ) -> SkillsImportPreview: ...

    def import_skills(
        self, *, force: bool = False, on_output: OutputCallback | None = None
    ) -> SkillsListing: ...

    def add_skills(
        self,
        repository: str,
        names: Sequence[str],
        *,
        force: bool = False,
        on_output: OutputCallback | None = None,
        cancel: threading.Event | None = None,
    ) -> SkillsListing: ...

    def update_skills(
        self,
        names: Sequence[str],
        *,
        on_output: OutputCallback | None = None,
        cancel: threading.Event | None = None,
    ) -> SkillsListing: ...

    def remove_skill(
        self, name: str, *, on_output: OutputCallback | None = None
    ) -> SkillsListing: ...


def _output_text(result: ProcessResult) -> str:
    return "\n".join(part for part in (result.stdout, result.stderr) if part)


class SkillsCommands:
    """Примесь настоящего клиента: команды навыков на ``_run``/``_runner`` хоста."""

    if TYPE_CHECKING:
        # Атрибуты хоста (SbxClient): объявлены только для проверки типов.
        _executable: Sequence[str]

        _env_extra: dict[str, str] | None

        _active: dict[ProcessHandle, CommandScope | None]

        _runner: ProcessRunner

        _active_lock: threading.Lock

        def _run(
            self,
            args: Sequence[str],
            *,
            stdin: bytes | None = None,
            timeout: float | None = TIMEOUT_NORMAL_S,
            on_output: OutputCallback | None = None,
        ) -> ProcessResult: ...

    def _run_cancellable(
        self,
        args: Sequence[str],
        *,
        what: str,
        on_output: OutputCallback | None,
        cancel: threading.Event | None,
    ) -> ProcessResult:
        """Длительная команда без таймаута: отмена по ``cancel`` тактом 0,2 с."""
        try:
            handle = self._runner.start(
                [*self._executable, *args],
                timeout=None,
                env_extra=self._env_extra,
                on_output=on_output,
            )
        except OSError as exc:
            raise SbxError(
                "sbx.start_failed",
                command_params(args, None) | {"reason": type(exc).__name__},
                f"{what} failed to start: {exc}",
            ) from exc
        with self._active_lock:
            self._active[handle] = current_scope()
        try:
            while True:
                if cancel is not None and cancel.is_set():
                    handle.cancel()
                try:
                    result = handle.wait(timeout=SKILLS_POLL_SEC)
                except TimeoutError:
                    continue
                break
        finally:
            with self._active_lock:
                self._active.pop(handle, None)
        return result

    def _check_after_command(self, result: ProcessResult, args: Sequence[str], what: str) -> None:
        """Проверяет исход меняющей команды; известные ошибки — из справочника навыков."""
        if result.cancelled:
            raise SbxError(
                "sbx.cancelled",
                {"args": list(args)},
                f"{what}: command was cancelled",
                raw=raw_fragment(combine_fragments(result.stderr, result.stdout)),
            )
        if result.timed_out:
            raise SbxError("sbx.timeout", {"args": list(args)}, f"{what}: command timed out")
        if result.exit_code != 0:
            parsed = parse_skills_error(_output_text(result))
            if parsed.body.code != "sbx.command_failed":
                raise parsed
            raise SbxError(
                "sbx.command_failed",
                command_params(args, result.exit_code),
                f"{what}: sbx exited with code {result.exit_code}",
                raw=raw_fragment(combine_fragments(result.stderr, result.stdout)),
                exit_code=result.exit_code,
            )

    # --- команды ------------------------------------------------------------

    def list_skills(self, *, on_output: OutputCallback | None = None) -> SkillsListing:
        args = skills_ls_args()
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=stderr_only(on_output))
        ensure_ok(result, args, "skills ls")
        return parse_skills_ls(result.stdout)

    def preview_skills_import(
        self, *, on_output: OutputCallback | None = None
    ) -> SkillsImportPreview:
        args = skills_import_preview_args()
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "skills import preview")
        return parse_skills_import_preview(_output_text(result))

    def import_skills(
        self, *, force: bool = False, on_output: OutputCallback | None = None
    ) -> SkillsListing:
        args = skills_import_args(force)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        self._check_after_command(result, args, "skills import")
        return self.list_skills(on_output=on_output)

    def add_skills(
        self,
        repository: str,
        names: Sequence[str],
        *,
        force: bool = False,
        on_output: OutputCallback | None = None,
        cancel: threading.Event | None = None,
    ) -> SkillsListing:
        args = skills_add_args(repository, names, force)
        result = self._run_cancellable(args, what="skills add", on_output=on_output, cancel=cancel)
        self._check_after_command(result, args, "skills add")
        return self.list_skills(on_output=on_output)

    def update_skills(
        self,
        names: Sequence[str],
        *,
        on_output: OutputCallback | None = None,
        cancel: threading.Event | None = None,
    ) -> SkillsListing:
        args = skills_update_args(names)
        result = self._run_cancellable(
            args, what="skills update", on_output=on_output, cancel=cancel
        )
        self._check_after_command(result, args, "skills update")
        return self.list_skills(on_output=on_output)

    def remove_skill(self, name: str, *, on_output: OutputCallback | None = None) -> SkillsListing:
        args = skills_remove_args(name)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        self._check_after_command(result, args, "skills remove")
        return self.list_skills(on_output=on_output)


class SkillsFake:
    """Примесь подделки: список из записи ``skills-ls.json``, правки — в памяти."""

    if TYPE_CHECKING:
        # Атрибуты хоста (FakeSbx): объявлены только для проверки типов.
        _delay_ms: int

        _scenario: str | None

        _sleep: Callable[[float], None]

        _skills_state: SkillsListing | None

        _skill_origins: dict[str, str]

        def _emulate_call(
            self, args: Sequence[str], *, raise_on_error: bool = True
        ) -> SbxRecord: ...

        def _stream(self, record: SbxRecord, on_output: OutputCallback | None) -> None: ...

    def _pause_delay(self) -> None:
        if self._delay_ms > 0:
            self._sleep(self._delay_ms / 1000)

    def _check_scenario(self, args: list[str], what: str) -> None:
        scenario = self._scenario
        if scenario == "exit-125":
            raise SbxError(
                "sbx.command_failed",
                {"args": list(args), "exitCode": 125},
                f"fake sbx: exit 125 for {list(args)}",
                raw=FAKE_STDERR_EXIT_125,
                exit_code=125,
            )
        if scenario == "timeout":
            raise SbxError(
                "sbx.timeout",
                {"args": list(args)},
                f"fake sbx: timeout scenario for {what}",
            )

    def _check_cancel(self, cancel: threading.Event | None, args: Sequence[str], what: str) -> None:
        if cancel is not None and cancel.is_set():
            raise SbxError(
                "sbx.cancelled",
                {"args": list(args)},
                f"fake sbx: {what} cancelled",
            )

    def _skills_listing(self, *, on_output: OutputCallback | None = None) -> SkillsListing:
        state: SkillsListing | None = getattr(self, "_skills_state", None)
        if state is None:
            record = self._emulate_call(skills_ls_args())
            self._stream(record, on_output)
            parsed = parse_skills_ls(record.stdout)
            state = SkillsListing(store=parsed.store, skills=list(parsed.skills))
            self._skills_state = state
            self._skill_origins = dict.fromkeys(parsed.skills, "local")
        return SkillsListing(store=state.store, skills=list(state.skills))

    def _set_skills(self, skills: list[str]) -> None:
        if getattr(self, "_skills_state", None) is None:
            self._skills_listing()
        assert self._skills_state is not None
        self._skills_state.skills = list(skills)

    def _store_label(self) -> str:
        state: SkillsListing | None = getattr(self, "_skills_state", None)
        if state is not None and state.store:
            return state.store
        return "agent-skills"

    def _emit(self, on_output: OutputCallback | None, line: str) -> None:
        if on_output is not None:
            on_output("stdout", line)

    # --- команды ------------------------------------------------------------

    def list_skills(self, *, on_output: OutputCallback | None = None) -> SkillsListing:
        return self._skills_listing(on_output=on_output)

    def preview_skills_import(
        self, *, on_output: OutputCallback | None = None
    ) -> SkillsImportPreview:
        args = skills_import_preview_args()
        self._check_scenario(args, "skills import preview")
        self._pause_delay()
        preview = parse_skills_import_preview(_DEMO_IMPORT_PREVIEW)
        for line in _DEMO_IMPORT_PREVIEW.splitlines():
            self._emit(on_output, line)
        return preview

    def import_skills(
        self, *, force: bool = False, on_output: OutputCallback | None = None
    ) -> SkillsListing:
        args = skills_import_args(force)
        self._check_scenario(args, "skills import")
        self._pause_delay()
        state = self._skills_listing()
        origins = dict(getattr(self, "_skill_origins", {}))
        preview = parse_skills_import_preview(_DEMO_IMPORT_PREVIEW)
        names = [item.name for item in preview.items]
        existing = [name for name in names if name in state.skills]
        if existing and not force:
            raise parse_skills_error(_CONFIRM_STDIN)
        added: list[str] = []
        for name in names:
            if name not in state.skills:
                added.append(name)
            origins[name] = "local"
        self._set_skills([*state.skills, *added])
        self._skill_origins = origins
        for line in _DEMO_IMPORT_PREVIEW.splitlines():
            if line.startswith("Would import skill "):
                self._emit(on_output, line.replace("Would import skill", "Imported skill", 1))
        count = len(added)
        self._emit(
            on_output,
            f"Imported {count} skill{'' if count == 1 else 's'} into {self._store_label()}",
        )
        return self._skills_listing()

    def add_skills(
        self,
        repository: str,
        names: Sequence[str],
        *,
        force: bool = False,
        on_output: OutputCallback | None = None,
        cancel: threading.Event | None = None,
    ) -> SkillsListing:
        args = skills_add_args(repository, names, force)
        self._check_scenario(args, "skills add")
        self._pause_delay()
        self._check_cancel(cancel, args, "skills add")
        state = self._skills_listing()
        requested = [name for name in names if name.strip()]
        target = requested if requested else list(_DEMO_REPO_SKILLS)
        missing = [name for name in target if name not in _DEMO_REPO_SKILLS]
        if missing:
            available = ", ".join(_DEMO_REPO_SKILLS)
            raise parse_skills_error(
                f'error: skill "{missing[0]}" not found in repository; available skills: '
                f"{available}"
            )
        existing = [name for name in target if name in state.skills]
        if existing and not force:
            raise parse_skills_error(_CONFIRM_STDIN)
        origins = dict(getattr(self, "_skill_origins", {}))
        updated = list(state.skills)
        for name in target:
            if name not in updated:
                updated.append(name)
            origins[name] = "repository"
        self._set_skills(updated)
        self._skill_origins = origins
        for name in target:
            self._emit(on_output, f"Added skill {name}")
        count = len(target)
        self._emit(
            on_output,
            f"Added {count} skill{'' if count == 1 else 's'} into {self._store_label()}",
        )
        self._emit(on_output, _ADD_HINT)
        return self._skills_listing()

    def update_skills(
        self,
        names: Sequence[str],
        *,
        on_output: OutputCallback | None = None,
        cancel: threading.Event | None = None,
    ) -> SkillsListing:
        args = skills_update_args(names)
        self._check_scenario(args, "skills update")
        self._pause_delay()
        self._check_cancel(cancel, args, "skills update")
        state = self._skills_listing()
        origins = dict(getattr(self, "_skill_origins", {}))
        target = list(names) if names else list(state.skills)
        for name in target:
            if origins.get(name, "local") != "repository":
                raise parse_skills_error(
                    f'error: skill "{name}" was not installed from a repository; '
                    "install it from a repository"
                )
        for name in target:
            self._emit(on_output, f'Skill "{name}" is already up to date')
        return self._skills_listing()

    def remove_skill(self, name: str, *, on_output: OutputCallback | None = None) -> SkillsListing:
        args = skills_remove_args(name)
        self._check_scenario(args, "skills remove")
        self._pause_delay()
        state = self._skills_listing()
        if name not in state.skills:
            raise CodeError(
                ErrorBody(
                    code="skills.not_found",
                    params={"name": name},
                    technical=f"skill {name!r} is not installed",
                )
            )
        self._set_skills([item for item in state.skills if item != name])
        origins = dict(getattr(self, "_skill_origins", {}))
        origins.pop(name, None)
        self._skill_origins = origins
        self._emit(on_output, f"Removed skill {name}")
        return self._skills_listing()


__all__ = [
    "SKILLS_POLL_SEC",
    "ImportDirectory",
    "ImportItem",
    "SkillsApi",
    "SkillsCommands",
    "SkillsFake",
    "SkillsImportPreview",
    "SkillsListing",
    "import_source",
    "parse_skills_error",
    "parse_skills_import_preview",
    "parse_skills_ls",
    "skills_add_args",
    "skills_import_args",
    "skills_import_preview_args",
    "skills_ls_args",
    "skills_remove_args",
    "skills_update_args",
]
