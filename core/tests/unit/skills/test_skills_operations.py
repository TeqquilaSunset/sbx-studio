"""Операции навыков: шаги, сверка списка и ошибки (T-3.7.1)."""

from __future__ import annotations

from pathlib import Path

from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.sbx.commands.skills import SkillsListing
from sbx_studio.shared.problems import CodeError, ErrorBody

from .test_skills_service import StubSkills, _service


async def test_add_success_and_verify(tmp_path: Path) -> None:
    client = StubSkills()
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_add("anthropics/skills", ["docx"], force=False)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["add", "verify"]
    assert [step.title.code for step in done.steps] == [
        "step.skills.add",
        "step.skills.verify",
    ]
    assert all(step.status is StepStatus.SUCCEEDED for step in done.steps)
    assert client.add_calls == [
        {"repository": "anthropics/skills", "names": ["docx"], "force": False}
    ]
    assert "docx" in client.skills


async def test_add_verify_failed_when_skill_missing(tmp_path: Path) -> None:
    client = StubSkills()
    client.skip_add = True
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_add("anthropics/skills", ["docx"], force=False)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "skills.verify_failed"
    assert done.error.params == {"names": "docx"}
    assert done.steps[-1].status is StepStatus.FAILED


async def test_add_cli_error_marks_step_failed(tmp_path: Path) -> None:
    client = StubSkills()

    def fail(*_args: object, **_kwargs: object) -> SkillsListing:
        raise CodeError(
            ErrorBody(
                code="skills.not_in_repository",
                params={"skill": "nosuch", "available": "pdf, docx"},
            )
        )

    client.add_skills = fail  # type: ignore[method-assign]
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_add("anthropics/skills", ["nosuch"], force=False)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "skills.not_in_repository"
    assert done.steps[0].status is StepStatus.FAILED


async def test_import_success_and_verify(tmp_path: Path) -> None:
    client = StubSkills()
    client.items = [
        type(client.items[0])(name="example-skill-a", source="agents"),
        type(client.items[0])(name="example-skill-b", source="agents"),
    ]
    client.total = 2
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_import(force=True)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["import", "verify"]
    assert client.import_calls == [{"force": True}]
    assert client.preview_calls == 1
    assert {"example-skill-a", "example-skill-b"}.issubset(set(client.skills))
    assert done.steps[0].detail == {"imported": 2}


async def test_import_verify_failed(tmp_path: Path) -> None:
    client = StubSkills()
    client.skip_import = True
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_import(force=False)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "skills.verify_failed"
    assert done.error.params == {"names": "example-skill-a"}


async def test_update_named_and_all(tmp_path: Path) -> None:
    client = StubSkills()
    client.skills = ["pdf", "docx"]
    service, engine, _ = _service(tmp_path, client)

    named = service.submit_update(["pdf"])
    done = await engine.wait_terminal(named.id)
    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["update", "verify"]
    assert client.update_calls == [{"names": ["pdf"]}]

    all_op = service.submit_update([])
    done_all = await engine.wait_terminal(all_op.id)
    assert done_all.status is OperationStatus.SUCCEEDED
    assert client.update_calls[-1] == {"names": []}
    assert done_all.steps[0].detail == {"updated": 2}


async def test_update_verify_failed_when_listing_lost_skill(tmp_path: Path) -> None:
    client = StubSkills()
    client.skip_update = True
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_update(["pdf"])
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "skills.verify_failed"
    assert done.error.params == {"names": "pdf"}


async def test_remove_success_and_verify_failed(tmp_path: Path) -> None:
    client = StubSkills()
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_remove("pdf")
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["remove", "verify"]
    assert client.remove_calls == [{"name": "pdf"}]
    assert client.skills == []

    client.skills = ["pdf"]
    client.skip_remove = True
    failed_op = service.submit_remove("pdf")
    failed = await engine.wait_terminal(failed_op.id)
    assert failed.status is OperationStatus.FAILED
    assert failed.error is not None
    assert failed.error.code == "skills.verify_failed"
    assert failed.error.params == {"name": "pdf"}
    assert failed.steps[-1].status is StepStatus.FAILED
