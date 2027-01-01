"""Состояние мастера первого запуска: умолчания, шаги, nextStep, сохранение."""

from __future__ import annotations

from pathlib import Path

from sbx_studio.onboarding.service import OnboardingService
from sbx_studio.onboarding.state import (
    EMPLOYEE_ONBOARDING_STEPS,
    FULL_ONBOARDING_STEPS,
    ONBOARDING_STEPS,
    is_empty_state,
    mark_demo_completed,
    next_step,
    parse_state,
    state_to_settings,
    steps_for_mode,
)
from sbx_studio.store.settings import SettingsStore


def _service(tmp_path: Path) -> OnboardingService:
    # Проверки состояния — про полный режим: чистая установка теперь даёт
    # режим сотрудника (T-3.14.1), поэтому выключаем его явно.
    (tmp_path / "settings.json").write_text('{"simpleInterface": false}', encoding="utf-8")
    settings = SettingsStore(tmp_path / "settings.json")
    # Для проверок состояния службе достаточно хранилища; прочие зависимости
    # не вызываются, поэтому допустимы заглушки-объекты.
    return OnboardingService(
        settings=settings,
        health=object(),  # type: ignore[arg-type]
        library=object(),  # type: ignore[arg-type]
        client=None,
        engine=object(),  # type: ignore[arg-type]
    )


def test_missing_fields_mean_not_started_and_all_pending() -> None:
    state = parse_state({})
    assert state.started is False
    assert state.completed is False
    assert state.completed_at is None
    assert ONBOARDING_STEPS == (
        "sbx",
        "install",
        "login",
        "store",
        "ssh",
        "policy",
        "telemetry",
        "library",
        "image",
        "key",
        "profile",
    )
    assert [state.steps[step].status for step in ONBOARDING_STEPS] == ["pending"] * len(
        ONBOARDING_STEPS
    )
    assert next_step(state) == "sbx"


def test_ssh_step_comes_after_login_in_full_mode() -> None:
    assert "ssh" in FULL_ONBOARDING_STEPS
    assert FULL_ONBOARDING_STEPS.index("ssh") == FULL_ONBOARDING_STEPS.index("login") + 1


def test_store_step_comes_after_login_in_union_but_not_in_full_mode() -> None:
    assert ONBOARDING_STEPS.index("store") == ONBOARDING_STEPS.index("login") + 1
    assert "store" not in FULL_ONBOARDING_STEPS
    assert "store" in EMPLOYEE_ONBOARDING_STEPS
    assert FULL_ONBOARDING_STEPS == (
        "sbx",
        "install",
        "login",
        "ssh",
        "policy",
        "telemetry",
        "library",
        "image",
        "key",
        "profile",
    )
    assert EMPLOYEE_ONBOARDING_STEPS == ("sbx", "install", "login", "store", "key")


def test_steps_for_mode_switches_composition() -> None:
    assert steps_for_mode(False) == FULL_ONBOARDING_STEPS
    assert steps_for_mode(True) == EMPLOYEE_ONBOARDING_STEPS
    assert set(EMPLOYEE_ONBOARDING_STEPS) <= set(ONBOARDING_STEPS)
    assert len(steps_for_mode(False)) == 10
    assert len(steps_for_mode(True)) == 5


def test_next_step_honours_mode_steps() -> None:
    state = parse_state({})
    for step in ("sbx", "install", "login"):
        state.steps[step].status = "done"
    # Полный режим минует шаг хранилища, режим сотрудника ведёт на него
    assert next_step(state, steps_for_mode(False)) == "ssh"
    assert next_step(state, steps_for_mode(True)) == "store"
    state.steps["store"].status = "done"
    assert next_step(state, steps_for_mode(True)) == "key"


def test_parse_state_keeps_store_status_for_shared_dictionary() -> None:
    saved = {
        "started": True,
        "steps": {
            "sbx": {"status": "done", "at": "2026-12-15T10:00:00.000Z"},
            "install": {"status": "done"},
            "login": {"status": "done"},
            "store": {"status": "done", "at": "2027-01-01T10:00:00.000Z"},
            "key": {"status": "pending"},
        },
    }
    state = parse_state(saved)
    assert state.steps["store"].status == "done"
    assert state.steps["store"].at == "2027-01-01T10:00:00.000Z"
    assert next_step(state, steps_for_mode(True)) == "key"
    # Полный режим читает то же состояние: статус store сохранён, но шаг не в составе
    assert state.steps["store"].status == "done"
    assert next_step(state, steps_for_mode(False)) == "ssh"


def test_key_step_comes_after_image() -> None:
    assert "key" in ONBOARDING_STEPS
    assert ONBOARDING_STEPS.index("key") == ONBOARDING_STEPS.index("image") + 1


def test_saved_state_without_key_step_reads_it_as_pending() -> None:
    # Состояние, сохранённое до появления шага `key`: записи нет, шаг читается
    # как `pending` и становится следующим, когда предыдущие шаги закрыты.
    saved = {
        "started": True,
        "steps": {
            "sbx": {"status": "done", "at": "2026-12-15T10:00:00.000Z"},
            "install": {"status": "done"},
            "login": {"status": "done"},
            "ssh": {"status": "skipped"},
            "policy": {"status": "done"},
            "telemetry": {"status": "done"},
            "library": {"status": "done"},
            "image": {"status": "done"},
        },
    }
    state = parse_state(saved)
    assert state.steps["key"].status == "pending"
    assert state.steps["key"].at is None
    # В полном режиме шаг `store` не показывается; в общем составе он pending
    assert next_step(state, steps_for_mode(False)) == "key"
    assert state.steps["store"].status == "pending"
    assert next_step(state) == "store"


def test_parse_tolerates_partial_and_foreign_values() -> None:
    state = parse_state(
        {
            "started": True,
            "steps": {
                "sbx": {"status": "done", "at": "2026-12-15T10:00:00.000Z"},
                "unknown": {"status": "done"},
                "login": {"status": "странный"},
            },
        }
    )
    assert state.started is True
    assert state.steps["sbx"].status == "done"
    assert state.steps["login"].status == "pending"
    assert "unknown" not in state.steps
    assert next_step(state) == "install"


def test_set_step_advances_next_and_persists_across_restart(tmp_path: Path) -> None:
    service = _service(tmp_path)
    service.set_step("sbx", "done")
    state = service.set_step("install", "skipped")
    assert state.started is True
    assert state.completed is False
    assert state.steps["sbx"].status == "done"
    assert state.steps["sbx"].at is not None
    assert state.steps["install"].status == "skipped"
    assert next_step(state) == "login"

    # Новый экземпляр хранилища читает тот же файл.
    reread = OnboardingService(
        settings=SettingsStore(tmp_path / "settings.json"),
        health=object(),  # type: ignore[arg-type]
        library=object(),  # type: ignore[arg-type]
        client=None,
        engine=object(),  # type: ignore[arg-type]
    ).state()
    assert reread == state


def test_pending_resets_timestamp(tmp_path: Path) -> None:
    service = _service(tmp_path)
    service.set_step("sbx", "done")
    state = service.set_step("sbx", "pending")
    assert state.steps["sbx"].status == "pending"
    assert state.steps["sbx"].at is None


def test_finish_with_skipped_marks_remaining_steps(tmp_path: Path) -> None:
    service = _service(tmp_path)
    service.set_step("sbx", "done")
    state = service.finish(skipped=True)
    assert state.completed is True
    assert state.started is True
    assert state.completed_at is not None
    assert state.steps["sbx"].status == "done"
    assert all(state.steps[step].status == "skipped" for step in ONBOARDING_STEPS[1:])
    assert all(state.steps[step].at is not None for step in ONBOARDING_STEPS[1:])
    assert next_step(state) is None


def test_finish_without_skipped_keeps_pending_but_next_is_null(tmp_path: Path) -> None:
    service = _service(tmp_path)
    state = service.finish(skipped=False)
    assert state.completed is True
    assert state.steps["sbx"].status == "pending"
    assert next_step(state) is None


def test_state_roundtrip_to_settings_shape() -> None:
    state = parse_state(state_to_settings(parse_state({"started": True})))
    assert state.started is True
    assert set(state.steps) == set(ONBOARDING_STEPS)


def test_demo_mark_only_on_empty_state(tmp_path: Path) -> None:
    settings = SettingsStore(tmp_path / "settings.json")
    assert is_empty_state(settings.data.onboarding)
    assert mark_demo_completed(settings) is True
    state = parse_state(settings.data.onboarding)
    assert state.started is True and state.completed is True
    assert state.completed_at is not None
    assert next_step(state) is None

    # Непустое состояние демо-старт не перезаписывает.
    assert mark_demo_completed(settings) is False
    assert parse_state(SettingsStore(settings.path).data.onboarding).completed is True
