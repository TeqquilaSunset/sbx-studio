"""Операции импорта ключей: окружение и файл, частичный сбой, полный сбой, сокрытие."""

from __future__ import annotations

from pathlib import Path
from typing import cast

import pytest

from sbx_studio.environment.operations import SecretService
from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import Operation, OperationStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.secrets import CustomSecretSpec, ServiceSecretSpec
from sbx_studio.sbx.models import CustomSecretInfo, SecretInfo, SecretsList
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber

MARKER_ENV = "sk-env-MARKER-1234567890"
MARKER_FILE = "sk-file-MARKER-0987654321"

FILE_CONTENT = (
    "# пакетная настройка\n"
    "api.example.com API_KEY=first-secret-value\n"
    "other.io FAIL_KEY=second-secret-value\n"
    "third.io EXTRA_KEY=third-secret-value\n"
)


class StubClient:
    """Заглушка SbxApi: списки в памяти, сбои записи — по имени переменной или сервиса."""

    def __init__(self) -> None:
        self.services: list[SecretInfo] = []
        self.custom: list[CustomSecretInfo] = []
        self.service_calls: list[tuple[ServiceSecretSpec, str | None]] = []
        self.custom_calls: list[tuple[CustomSecretSpec, str | None]] = []
        self.fail_envs: set[str] = set()
        self.fail_services: set[str] = set()

    def list_secrets(self, sandbox: str | None = None, *, on_output: object = None) -> SecretsList:
        del on_output
        return SecretsList(secrets=list(self.services), custom_secrets=list(self.custom))

    def set_service_secret(
        self, spec: ServiceSecretSpec, value: str | None, *, on_output: object = None
    ) -> None:
        self.service_calls.append((spec, value))
        if spec.service in self.fail_services:
            raise SbxError(
                "sbx.command_failed",
                {"args": ["secret", "set", spec.service], "exitCode": 1},
                f"service secret for {spec.service} failed",
            )
        self.services = [item for item in self.services if item.name != spec.service]
        self.services.append(SecretInfo(scope="global", type="service", name=spec.service))

    def set_custom_secret(
        self, spec: CustomSecretSpec, value: str | None, *, on_output: object = None
    ) -> list[CustomSecretInfo]:
        self.custom_calls.append((spec, value))
        if spec.env in self.fail_envs:
            raise SbxError(
                "sbx.command_failed",
                {"args": ["secret", "set-custom"], "exitCode": 1},
                f"custom secret for {spec.env} failed",
            )
        item = CustomSecretInfo(
            scope="global",
            targets=list(spec.hosts),
            env=spec.env,
            placeholder="generated",
            value="(stored)",
        )
        self.custom = [c for c in self.custom if not (c.env == item.env and c.scope == "global")]
        self.custom.append(item)
        return [item.model_copy(deep=True)]

    def cancel_active(self) -> int:
        return 0


def _engine(tmp_path: Path) -> OperationEngine:
    return OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
        cancel_grace=4.0,
    )


def _service(
    tmp_path: Path,
    stub: StubClient | None = None,
    *,
    environ: dict[str, str] | None = None,
) -> tuple[SecretService, StubClient, OperationEngine]:
    engine = _engine(tmp_path)
    client = stub if stub is not None else StubClient()
    service = SecretService(
        client=cast(SbxApi, client),
        engine=engine,
        environ=environ
        if environ is not None
        else {"OPENAI_API_KEY": MARKER_ENV, "GH_TOKEN": "ghp-second-MARKER"},
    )
    return service, client, engine


def _verify_detail(operation: Operation) -> dict[str, int]:
    verify = next(step for step in operation.steps if step.id == "verify")
    detail = verify.detail
    return {
        str(key): value if isinstance(value, int) and not isinstance(value, bool) else 0
        for key, value in detail.items()
    }


def _files_with_marker(root: Path, marker: str) -> list[Path]:
    return [
        path
        for path in root.rglob("*")
        if path.is_file() and marker in path.read_bytes().decode("utf-8", errors="replace")
    ]


def _closure_holds(handler: object, marker: str, *, skip: object | None = None) -> bool:
    """Ищет маркер в замыкании обработчика, не обходя саму службу и функции."""
    seen: set[int] = set()

    def scan(obj: object) -> bool:
        if obj is skip or id(obj) in seen:
            return False
        seen.add(id(obj))
        if isinstance(obj, str):
            return marker in obj
        if isinstance(obj, (bytes, bytearray)):
            return marker.encode() in obj
        if isinstance(obj, dict):
            return any(scan(key) or scan(value) for key, value in obj.items())
        if isinstance(obj, (list, tuple, set, frozenset)):
            return any(scan(item) for item in obj)
        if obj is None or isinstance(obj, (bool, int, float)) or callable(obj):
            return False
        if isinstance(obj, type):
            return False
        for slot in getattr(type(obj), "__slots__", ()):
            if hasattr(obj, slot) and scan(getattr(obj, slot)):
                return True
        if hasattr(obj, "__dict__"):
            return any(scan(value) for value in vars(obj).values())
        return False

    for cell in getattr(handler, "__closure__", None) or ():
        try:
            content = cell.cell_contents
        except ValueError:
            continue
        if scan(content):
            return True
    return False


async def test_import_env_writes_values_and_counts(tmp_path: Path) -> None:
    service, stub, engine = _service(tmp_path)

    op = await service.submit_import_env(
        items=[("openai", "OPENAI_API_KEY"), ("github", "GH_TOKEN")], force=False
    )
    assert op.type == "secret.import"
    assert op.title.code == "op.secret.import_env"
    assert op.title.params == {"count": 2}
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert _verify_detail(done) == {"written": 2, "failed": 0, "skipped": 0}
    assert [(spec.service, value) for spec, value in stub.service_calls] == [
        ("openai", MARKER_ENV),
        ("github", "ghp-second-MARKER"),
    ]
    assert MARKER_ENV not in done.model_dump_json()
    for line in engine.logs.read(op.id).lines:
        assert MARKER_ENV not in line.text
    assert _files_with_marker(tmp_path, MARKER_ENV) == []


async def test_import_env_missing_variable_rejected_at_submit(tmp_path: Path) -> None:
    service, stub, _engine = _service(tmp_path)
    with pytest.raises(CodeError) as caught:
        await service.submit_import_env(items=[("openai", "MISSING_VAR")])
    assert caught.value.body.code == "secret.source_unavailable"
    assert caught.value.body.params == {"name": "MISSING_VAR"}
    assert stub.service_calls == []


async def test_import_env_unknown_service_rejected_at_submit(tmp_path: Path) -> None:
    service, _stub, _engine = _service(tmp_path)
    with pytest.raises(CodeError) as caught:
        await service.submit_import_env(items=[("not-a-service", "OPENAI_API_KEY")])
    assert caught.value.body.code == "secret.service_unknown"


async def test_import_env_conflict_when_already_stored(tmp_path: Path) -> None:
    stub = StubClient()
    stub.services.append(SecretInfo(scope="global", type="service", name="openai"))
    service, _stub, _engine = _service(tmp_path, stub)
    with pytest.raises(CodeError) as caught:
        await service.submit_import_env(items=[("openai", "OPENAI_API_KEY")], force=False)
    assert caught.value.body.code == "secret.service_exists"
    with pytest.raises(CodeError):
        # Тот же сервис вторым элементом тоже поднимает конфликт.
        await service.submit_import_env(
            items=[("github", "GH_TOKEN"), ("openai", "OPENAI_API_KEY")]
        )


async def test_import_env_same_service_twice_counts_skip(tmp_path: Path) -> None:
    service, stub, engine = _service(tmp_path)

    op = await service.submit_import_env(
        items=[("openai", "OPENAI_API_KEY"), ("openai", "GH_TOKEN")], force=False
    )
    done = await engine.wait_terminal(op.id)
    # Вторая попытка того же сервиса видит записанный ключ и пропускается.
    assert done.status is OperationStatus.SUCCEEDED
    assert _verify_detail(done) == {"written": 1, "failed": 0, "skipped": 1}
    assert len(stub.service_calls) == 1


async def test_import_env_partial_failure_is_success_with_counts(tmp_path: Path) -> None:
    stub = StubClient()
    stub.fail_services = {"github"}
    service, _stub, engine = _service(tmp_path, stub)

    op = await service.submit_import_env(
        items=[("openai", "OPENAI_API_KEY"), ("github", "GH_TOKEN")]
    )
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.SUCCEEDED
    assert _verify_detail(done) == {"written": 1, "failed": 1, "skipped": 0}


async def test_import_env_all_failed_raises_import_failed(tmp_path: Path) -> None:
    stub = StubClient()
    stub.fail_services = {"openai", "github"}
    service, _stub, engine = _service(tmp_path, stub)

    op = await service.submit_import_env(
        items=[("openai", "OPENAI_API_KEY"), ("github", "GH_TOKEN")]
    )
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None and done.error.code == "secret.import_failed"
    assert done.error.params == {"written": 0, "failed": 2}


async def test_import_env_force_overwrites(tmp_path: Path) -> None:
    stub = StubClient()
    stub.services.append(SecretInfo(scope="global", type="service", name="openai"))
    service, client_stub, engine = _service(tmp_path, stub)

    op = await service.submit_import_env(items=[("openai", "OPENAI_API_KEY")], force=True)
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.SUCCEEDED
    assert client_stub.service_calls[0][0].force is True


async def test_import_file_preview_counts_statuses(tmp_path: Path) -> None:
    service, _stub, _engine = _service(tmp_path)
    preview = await service.preview_import(FILE_CONTENT)
    assert preview.total == 3
    assert preview.accepted == 3
    assert [entry.env for entry in preview.entries] == ["API_KEY", "FAIL_KEY", "EXTRA_KEY"]
    assert all(entry.status == "new" for entry in preview.entries)
    # Отсутствие значений в ответе проверяет контрактный тест: здесь данные
    # несут значения в памяти для самой операции импорта.


async def test_import_file_conflict_preview(tmp_path: Path) -> None:
    stub = StubClient()
    stub.custom.append(
        CustomSecretInfo(
            scope="global",
            targets=["another.example.com"],
            env="API_KEY",
            placeholder="ph",
            value="(stored)",
        )
    )
    service, _stub, _engine = _service(tmp_path, stub)
    preview = await service.preview_import(FILE_CONTENT)
    assert preview.entries[0].status == "conflict"
    assert preview.accepted == 2


async def test_import_file_writes_selected_entries_and_hides_values(tmp_path: Path) -> None:
    service, stub, engine = _service(tmp_path)

    op = await service.submit_import_file(content=FILE_CONTENT, entries=[0, 2])
    assert op.title.code == "op.secret.import"
    assert op.title.params == {"count": 2}
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert _verify_detail(done) == {"written": 2, "failed": 0, "skipped": 0}
    assert [(spec.env, value) for spec, value in stub.custom_calls] == [
        ("API_KEY", "first-secret-value"),
        ("EXTRA_KEY", "third-secret-value"),
    ]
    for marker in (MARKER_FILE, "first-secret-value", "third-secret-value"):
        assert marker not in done.model_dump_json()
        for line in engine.logs.read(op.id).lines:
            assert marker not in line.text
    assert _files_with_marker(tmp_path, "first-secret-value") == []


async def test_import_env_handler_does_not_carry_values(tmp_path: Path) -> None:
    service, _stub, engine = _service(tmp_path)

    op = await service.submit_import_env(items=[("openai", "OPENAI_API_KEY")])
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert done.params is None
    assert MARKER_ENV not in done.model_dump_json()
    assert _closure_holds(engine._ops[op.id].handler, MARKER_ENV, skip=service) is False


async def test_import_file_content_is_released_from_handler(tmp_path: Path) -> None:
    """После операции замыкание обработчика не держит содержимое файла со значениями."""
    service, _stub, engine = _service(tmp_path)

    op = await service.submit_import_file(content=FILE_CONTENT, entries=[0, 1, 2])
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert done.params is None
    for marker in ("first-secret-value", "second-secret-value", "third-secret-value"):
        assert marker not in done.model_dump_json()
        assert _closure_holds(engine._ops[op.id].handler, marker, skip=service) is False
    assert _files_with_marker(tmp_path, "first-secret-value") == []


async def test_import_file_partial_failure_is_success_with_counts(tmp_path: Path) -> None:
    stub = StubClient()
    stub.fail_envs = {"FAIL_KEY"}
    service, _stub, engine = _service(tmp_path, stub)

    op = await service.submit_import_file(content=FILE_CONTENT, entries=[0, 1, 2])
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.SUCCEEDED
    assert _verify_detail(done) == {"written": 2, "failed": 1, "skipped": 0}


async def test_import_file_all_failed_raises_import_failed(tmp_path: Path) -> None:
    stub = StubClient()
    stub.fail_envs = {"API_KEY", "FAIL_KEY", "EXTRA_KEY"}
    service, _stub, engine = _service(tmp_path, stub)

    op = await service.submit_import_file(content=FILE_CONTENT, entries=[0, 1, 2])
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None and done.error.code == "secret.import_failed"
    assert done.error.params == {"written": 0, "failed": 3}


async def test_import_file_stop_on_error_skips_the_rest(tmp_path: Path) -> None:
    stub = StubClient()
    stub.fail_envs = {"FAIL_KEY"}
    service, client_stub, engine = _service(tmp_path, stub)

    op = await service.submit_import_file(
        content=FILE_CONTENT, entries=[0, 1, 2], stop_on_error=True
    )
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.SUCCEEDED
    assert _verify_detail(done) == {"written": 1, "failed": 1, "skipped": 1}
    assert len(client_stub.custom_calls) == 2


async def test_import_file_conflict_entries_are_skipped(tmp_path: Path) -> None:
    stub = StubClient()
    stub.custom.append(
        CustomSecretInfo(
            scope="global",
            targets=["another.example.com"],
            env="API_KEY",
            placeholder="ph",
            value="(stored)",
        )
    )
    service, client_stub, engine = _service(tmp_path, stub)

    op = await service.submit_import_file(content=FILE_CONTENT, entries=[0, 1, 2])
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.SUCCEEDED
    assert _verify_detail(done) == {"written": 2, "failed": 0, "skipped": 1}
    assert [spec.env for spec, _value in client_stub.custom_calls] == ["FAIL_KEY", "EXTRA_KEY"]


async def test_import_file_rejections(tmp_path: Path) -> None:
    service, stub, _engine = _service(tmp_path)

    with pytest.raises(CodeError) as too_large:
        await service.submit_import_file(content="x" * (64 * 1024 + 1), entries=[0])
    assert too_large.value.body.code == "secret.import_too_large"

    with pytest.raises(CodeError) as empty:
        await service.submit_import_file(content="# только комментарий\n", entries=[0])
    assert empty.value.body.code == "secret.import_invalid"

    with pytest.raises(CodeError) as nothing:
        await service.submit_import_file(content=FILE_CONTENT, entries=[99])
    assert nothing.value.body.code == "secret.import_nothing"
    assert stub.custom_calls == []
