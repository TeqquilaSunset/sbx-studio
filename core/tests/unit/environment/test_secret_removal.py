"""Интерактивное удаление ключа в псевдотерминале (FR-SEC-04): диалог и коды причин."""

from __future__ import annotations

import threading
from collections.abc import Callable
from typing import Any, cast

import pytest

from sbx_studio.environment.secret_removal import (
    SbxSecretRemoveSource,
    SecretRemovalCancelled,
    find_choice_number,
    remove_secret_interactive,
)
from sbx_studio.shared.problems import CodeError

TARGET_ENV = "SBXSTUDIO_PROBE_CH03"
TARGET_PLACEHOLDER = "sbxstudio-placeholder-ch03"
MENU = (
    "Remove which secret?\r\n"
    "  1. OTHER_ENV  other-placeholder  custom · (global)\r\n"
    f"  2. {TARGET_ENV}  {TARGET_PLACEHOLDER}  custom · (global)\r\n"
    "Choice [1-2]: "
)
CONFIRM = f"Remove custom secret {TARGET_ENV}  {TARGET_PLACEHOLDER} (global)? (y/N)"


class FakeSession:
    """Сессия-подделка: запоминает ввод, умеет завершаться и принимать Ctrl+C."""

    def __init__(
        self,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
        *,
        exit_on_ctrl_c: bool,
    ) -> None:
        self._on_output = on_output
        self._on_exit = on_exit
        self._exit_on_ctrl_c = exit_on_ctrl_c
        self.written: list[str] = []
        self.ctrl_c_calls = 0
        self.close_calls = 0
        self._alive = True
        self._exit_code: int | None = None

    def emit(self, text: str) -> None:
        self._on_output(text)

    def finish(self, code: int | None) -> None:
        if not self._alive:
            return
        self._exit_code = code
        self._alive = False
        self._on_exit(code)

    def write(self, text: str) -> None:
        self.written.append(text)

    def ctrl_c(self) -> None:
        self.ctrl_c_calls += 1
        if self._exit_on_ctrl_c:
            self.finish(0)

    def close(self) -> None:
        self.close_calls += 1
        self._alive = False

    def is_alive(self) -> bool:
        return self._alive

    def exit_code(self) -> int | None:
        return self._exit_code


class FakeSource:
    """Источник с записанным диалогом: меню → номер → подтверждение → код выхода."""

    def __init__(
        self,
        *,
        menu: str | None = MENU,
        confirm: str | None = CONFIRM,
        exit_code: int = 0,
        exit_without_confirm: int | None = None,
        on_remove: Callable[[], None] | None = None,
        exit_on_ctrl_c: bool = False,
        exit_before_menu: int | None = None,
    ) -> None:
        self.menu = menu
        self.confirm = confirm
        self.exit_code = exit_code
        self.exit_without_confirm = exit_without_confirm
        self.on_remove = on_remove
        self.exit_on_ctrl_c = exit_on_ctrl_c
        self.exit_before_menu = exit_before_menu
        self.session: FakeSession | None = None
        self.sandbox: str | None = "unset"

    def open(
        self,
        *,
        sandbox: str | None,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> FakeSession:
        self.sandbox = sandbox
        session = FakeSession(on_output, on_exit, exit_on_ctrl_c=self.exit_on_ctrl_c)
        self.session = session
        if self.exit_before_menu is not None:
            session.finish(self.exit_before_menu)
        elif self.menu is not None:
            session.emit(self.menu)
        return session

    def on_write(self, session: FakeSession, text: str) -> None:
        if text == "y\r":
            if self.exit_code == 0 and self.on_remove is not None:
                self.on_remove()
            session.finish(self.exit_code)
            return
        if text.endswith("\r") and text[:-1].isdigit():
            if self.confirm is not None:
                session.emit(self.confirm)
            elif self.exit_without_confirm is not None:
                session.finish(self.exit_without_confirm)


def _wired(source: FakeSource) -> FakeSource:
    """Подключает реакцию на ввод номера и подтверждения."""

    original_open = source.open

    def open_session(
        *,
        sandbox: str | None,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> FakeSession:
        session = original_open(sandbox=sandbox, on_output=on_output, on_exit=on_exit)
        original_write = session.write

        def write(text: str) -> None:
            original_write(text)
            source.on_write(session, text)

        session.write = write  # type: ignore[method-assign]
        return session

    source.open = open_session  # type: ignore[method-assign]
    return source


def _remove(
    source: FakeSource,
    *,
    sandbox: str | None = None,
    placeholder: str | None = TARGET_PLACEHOLDER,
    env: str | None = TARGET_ENV,
    hosts: tuple[str, ...] = ("api.example.com",),
    cancel: threading.Event | None = None,
    menu_timeout: float = 20.0,
    confirm_timeout: float = 10.0,
) -> None:
    remove_secret_interactive(
        source,
        sandbox=sandbox,
        placeholder=placeholder,
        env=env,
        hosts=hosts,
        cancel=cancel,
        menu_timeout=menu_timeout,
        confirm_timeout=confirm_timeout,
    )


def test_successful_dialog_removes_by_number_and_confirms() -> None:
    removed: list[str] = []
    source = _wired(
        FakeSource(
            on_remove=lambda: removed.append("gone"),
            exit_on_ctrl_c=True,
        )
    )

    _remove(source, sandbox="demo")

    session = source.session
    assert session is not None
    assert source.sandbox == "demo"
    assert session.written == ["2\r", "y\r"]
    assert removed == ["gone"]
    assert session.close_calls == 1
    assert session.ctrl_c_calls == 0


def test_not_in_menu_fails_with_reason() -> None:
    source = _wired(
        FakeSource(menu="Remove which secret?\r\n  1. OTHER_ENV  other  custom\r\nChoice [1-1]: ")
    )

    with pytest.raises(CodeError) as caught:
        _remove(source)

    assert caught.value.body.code == "secret.remove_failed"
    assert caught.value.body.params == {"reason": "not_in_menu"}
    assert caught.value.body.hints == ["secret.hint.manual_remove"]
    session = source.session
    assert session is not None and session.written == []
    assert session.close_calls == 1


def test_missing_confirm_prompt_fails_with_reason() -> None:
    source = _wired(FakeSource(confirm=None))

    with pytest.raises(CodeError) as caught:
        _remove(source, confirm_timeout=0.05)

    assert caught.value.body.code == "secret.remove_failed"
    assert caught.value.body.params == {"reason": "confirm"}
    session = source.session
    assert session is not None and session.written == ["2\r"]
    assert session.close_calls == 1


def test_nonzero_exit_fails_with_reason() -> None:
    source = _wired(FakeSource(exit_code=1))

    with pytest.raises(CodeError) as caught:
        _remove(source)

    assert caught.value.body.code == "secret.remove_failed"
    assert caught.value.body.params == {"reason": "exit"}
    assert caught.value.body.hints == ["secret.hint.manual_remove"]
    session = source.session
    assert session is not None and session.close_calls == 1


def test_menu_timeout_fails_with_reason() -> None:
    source = _wired(FakeSource(menu=None))

    with pytest.raises(CodeError) as caught:
        _remove(source, menu_timeout=0.05)

    assert caught.value.body.code == "secret.remove_failed"
    assert caught.value.body.params == {"reason": "menu"}
    session = source.session
    assert session is not None and session.close_calls == 1


def test_early_exit_with_zero_code_while_waiting_menu_fails_with_menu_reason() -> None:
    source = _wired(FakeSource(menu=None, exit_before_menu=0))

    with pytest.raises(CodeError) as caught:
        _remove(source)

    assert caught.value.body.params == {"reason": "menu"}
    session = source.session
    assert session is not None and session.close_calls == 1


def test_cancel_sends_ctrl_c_and_closes_session() -> None:
    source = _wired(FakeSource(menu=None, exit_on_ctrl_c=True))
    cancel = threading.Event()
    cancel.set()

    with pytest.raises(SecretRemovalCancelled):
        _remove(source, cancel=cancel)

    session = source.session
    assert session is not None
    assert session.ctrl_c_calls == 1
    assert session.close_calls == 1


def test_find_choice_number_by_placeholder_env_or_host() -> None:
    menu = (
        "Remove which secret?\n"
        "  1. OTHER_ENV  other-ph  custom · (global)\n"
        "  2. TARGET_ENV  target-ph  custom · (global)\n"
        "  3. HOSTED_ENV  hosted-ph  api.example.com  custom\n"
        "Choice [1-3]:"
    )
    assert find_choice_number(menu, placeholder="target-ph", env=None) == "2"
    assert find_choice_number(menu, placeholder=None, env="TARGET_ENV") == "2"
    assert find_choice_number(menu, placeholder=None, env=None, hosts=("api.example.com",)) == ("3")
    assert find_choice_number(menu, placeholder="missing-ph", env="TARGET_ENV") is None


def test_find_choice_number_matches_env_as_a_whole_name() -> None:
    """``API_KEY`` не находит ``MY_API_KEY``: иначе удалили бы чужой ключ."""
    menu = (
        "Remove which secret?\n"
        "  1. MY_API_KEY  ph-1  custom · (global)\n"
        "  2. API_KEY  ph-2  custom · (global)\n"
        "  3. API_KEY_TAIL  ph-3  custom · (global)\n"
        "Choice [1-3]:"
    )
    assert find_choice_number(menu, placeholder=None, env="API_KEY") == "2"


def test_find_choice_number_refuses_ambiguous_match() -> None:
    menu = (
        "Remove which secret?\n"
        "  1. API_KEY  ph-1  a.example.com  custom\n"
        "  2. API_KEY  ph-2  b.example.com  custom\n"
        "Choice [1-2]:"
    )
    assert find_choice_number(menu, placeholder=None, env="API_KEY") is None
    assert (
        find_choice_number(menu, placeholder=None, env="API_KEY", hosts=("b.example.com",)) == "2"
    )


def test_source_remove_args() -> None:
    source = SbxSecretRemoveSource(executable=["python", "fake_sbx.py"])
    assert source.remove_args(None) == ["python", "fake_sbx.py", "secret", "rm"]
    assert source.remove_args("demo") == [
        "python",
        "fake_sbx.py",
        "secret",
        "rm",
        "--sandbox",
        "demo",
    ]


def test_source_without_sandbox_parameter_is_supported() -> None:
    """Источник по образцу LoginSource.open(on_output, on_exit) тоже подходит."""

    class LoginStyleSource:
        def __init__(self) -> None:
            self.session: FakeSession | None = None

        def open(
            self,
            on_output: Callable[[str], None],
            on_exit: Callable[[int | None], None],
        ) -> FakeSession:
            session = FakeSession(on_output, on_exit, exit_on_ctrl_c=True)
            self.session = session
            session.emit(MENU)
            original_write = session.write

            def write(text: str) -> None:
                original_write(text)
                if text.endswith("\r") and text[:-1].isdigit():
                    session.emit(CONFIRM)
                elif text == "y\r":
                    session.finish(0)

            session.write = write  # type: ignore[method-assign]
            return session

    source = LoginStyleSource()
    remove_secret_interactive(
        cast(Any, source),
        sandbox="demo",
        placeholder=TARGET_PLACEHOLDER,
        env=TARGET_ENV,
        hosts=("api.example.com",),
    )
    assert source.session is not None
    assert source.session.written == ["2\r", "y\r"]
    assert source.session.close_calls == 1
