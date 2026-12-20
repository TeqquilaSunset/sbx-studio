"""Чтение списка моделей с сервера провайдера: форматы, ошибки, existing (FR-PRV-03, T-3.8.6)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio.environment.key_check import normalize_key_header
from sbx_studio.providers.model_fetch import parse_models_payload
from sbx_studio.providers.service import ProviderService
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.sandboxes import SandboxProbeResult
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError

from .fakes import ProviderClient, make_engine, make_library, make_service, write_provider

FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"


class ProbeClient(ProviderClient):
    """Клиент провайдеров с заготовленным исходом запроса из песочницы."""

    def __init__(self) -> None:
        super().__init__()
        self.probe_result: SandboxProbeResult = SandboxProbeResult(
            exit_code=0, http_code=200, body=""
        )
        self.probe_calls: list[dict[str, Any]] = []
        self.probe_error: Exception | None = None

    def sandbox_key_probe(
        self,
        sandbox: str,
        *,
        url: str,
        header: str | None,
        env: str | None,
        with_body: bool,
        on_output: Any = None,
    ) -> SandboxProbeResult:
        del on_output
        self.probe_calls.append(
            {"sandbox": sandbox, "url": url, "header": header, "env": env, "with_body": with_body}
        )
        if self.probe_error is not None:
            raise self.probe_error
        return self.probe_result


def _expect_code(action: Any, code: str) -> CodeError:
    with pytest.raises(CodeError) as caught:
        action()
    assert caught.value.body.code == code
    return caught.value


def test_parse_models_payload_three_formats() -> None:
    openai = parse_models_payload(
        json.dumps(
            {
                "data": [
                    {"id": "m-1", "owned_by": "corp"},
                    {"id": "m-2"},
                    {"id": "", "owned_by": "x"},
                    {"owned_by": "no-id"},
                    "not-a-dict",
                ]
            }
        )
    )
    assert openai is not None
    models, fmt = openai
    assert fmt == "openai"
    assert [(m.id, m.owned_by) for m in models] == [("m-1", "corp"), ("m-2", None)]

    ollama = parse_models_payload(json.dumps({"models": [{"name": "llama3"}, {"name": "qwen"}]}))
    assert ollama is not None
    models, fmt = ollama
    assert fmt == "ollama"
    assert [m.id for m in models] == ["llama3", "qwen"]

    listing = parse_models_payload(json.dumps(["alpha", "beta"]))
    assert listing is not None
    models, fmt = listing
    assert fmt == "list"
    assert [m.id for m in models] == ["alpha", "beta"]

    empty = parse_models_payload(json.dumps({"data": []}))
    assert empty == ([], "openai")

    assert parse_models_payload("not json") is None
    assert parse_models_payload(json.dumps({"unexpected": []})) is None
    assert parse_models_payload("42") is None


def test_fetch_models_openai_keeps_existing(tmp_path: Path) -> None:
    client = ProbeClient()
    client.add_sandbox("demo")
    service, _engine, lib = make_service(tmp_path, client)
    write_provider(
        lib,
        "corp",
        env="CORP_API_KEY",
        models=(("corp-model-1", "Corp 1", 8192, 2048),),
        endpoint="https://corp.example.test/v1",
    )
    client.probe_result = SandboxProbeResult(
        exit_code=0,
        http_code=200,
        body=json.dumps({"data": [{"id": "new-1", "owned_by": "corp"}, {"id": "corp-model-1"}]}),
    )

    fetched = service.fetch_models("corp", "demo")

    assert [m.id for m in fetched.models] == ["new-1", "corp-model-1"]
    assert fetched.models[0].owned_by == "corp"
    # Существующие записи не затираются: они перечислены в existing.
    assert fetched.existing == ["corp-model-1"]
    assert fetched.format == "openai"
    assert fetched.endpoint == "https://corp.example.test/v1/models"
    assert client.probe_calls == [
        {
            "sandbox": "demo",
            "url": "https://corp.example.test/v1/models",
            "header": "Authorization: Bearer",
            "env": "CORP_API_KEY",
            "with_body": True,
        }
    ]


def test_fetch_models_ollama_and_list_formats(tmp_path: Path) -> None:
    client = ProbeClient()
    client.add_sandbox("demo")
    service, _engine, lib = make_service(tmp_path, client)
    write_provider(lib, "ollama-provider", env=None, endpoint="http://localhost:11434")
    write_provider(lib, "list-provider", env="LIST_KEY")

    client.probe_result = SandboxProbeResult(
        exit_code=0, http_code=200, body=json.dumps({"models": [{"name": "llama3"}]})
    )
    fetched = service.fetch_models("ollama-provider", "demo")
    assert fetched.format == "ollama"
    assert [m.id for m in fetched.models] == ["llama3"]
    # Без переменной ключа заголовка нет (локальный провайдер).
    assert client.probe_calls[-1]["header"] is None
    assert client.probe_calls[-1]["env"] is None

    client.probe_result = SandboxProbeResult(exit_code=0, http_code=200, body=json.dumps(["alpha"]))
    fetched = service.fetch_models("list-provider", "demo")
    assert fetched.format == "list"
    assert client.probe_calls[-1]["header"] == "Authorization: Bearer"


def test_fetch_models_status_and_parse_errors(tmp_path: Path) -> None:
    client = ProbeClient()
    client.add_sandbox("demo")
    service, _engine, lib = make_service(tmp_path, client)
    write_provider(lib, "corp")

    client.probe_result = SandboxProbeResult(
        exit_code=0, http_code=401, body='{"error": "bad key"}'
    )
    error = _expect_code(lambda: service.fetch_models("corp", "demo"), "models.request_failed")
    assert error.body.params == {"httpCode": 401}

    client.probe_result = SandboxProbeResult(exit_code=0, http_code=200, body="<html>oops</html>")
    _expect_code(lambda: service.fetch_models("corp", "demo"), "models.unparsable")

    client.probe_result = SandboxProbeResult(exit_code=4, http_code=None, body=None)
    error = _expect_code(lambda: service.fetch_models("corp", "demo"), "models.no_curl")
    assert error.body.params == {"sandbox": "demo"}

    # Переменной ключа нет в песочнице (выход 3) — запрос не выполнялся.
    client.probe_result = SandboxProbeResult(exit_code=3, http_code=None, body=None)
    error = _expect_code(lambda: service.fetch_models("corp", "demo"), "models.request_failed")
    assert error.body.params == {"httpCode": 0}


def test_fetch_models_target_errors(tmp_path: Path) -> None:
    client = ProbeClient()
    client.add_sandbox("stopped", state="stopped")
    service, _engine, lib = make_service(tmp_path, client)
    write_provider(lib, "corp")

    _expect_code(lambda: service.fetch_models("ghost", "stopped"), "provider.not_found")
    _expect_code(lambda: service.fetch_models("corp", "ghost"), "sandbox.not_found")
    error = _expect_code(
        lambda: service.fetch_models("corp", "stopped"), "models.sandbox_not_running"
    )
    assert error.body.params == {"name": "stopped", "state": "stopped"}

    service2, _engine2, _lib2 = make_service(tmp_path / "no-client", None)
    _expect_code(lambda: service2.fetch_models("corp", "demo"), "system.no_sbx")


def test_fetch_models_header_from_auth_header(tmp_path: Path) -> None:
    """auth.header заменяет схему по умолчанию (привязка дополняется двоеточием)."""
    assert normalize_key_header("X-Api-Key") == "X-Api-Key:"


def test_fetch_models_demo_answers_from_document(tmp_path: Path) -> None:
    """Демо: модели документа плюс demo-model-a/b, existing — идентификаторы документа."""
    engine = make_engine(tmp_path)
    library = make_library(tmp_path)
    write_provider(
        library,
        "corp",
        env="CORP_API_KEY",
        models=(("corp-model-1", "Corp 1", None, None),),
    )
    demo_client = FakeSbx(RecordStore(FIXTURES))
    service = ProviderService(
        engine=engine,
        library=library,
        client=cast(SbxApi, demo_client),
        demo=True,
    )

    fetched = service.fetch_models("corp", "demo-tls")

    assert [m.id for m in fetched.models] == ["corp-model-1", "demo-model-a", "demo-model-b"]
    assert fetched.existing == ["corp-model-1"]
    assert fetched.format == "openai"
    assert fetched.endpoint == "https://corp.example.test/v1/models"


def test_fetch_models_probe_error_propagates(tmp_path: Path) -> None:
    client = ProbeClient()
    client.add_sandbox("demo")
    service, _engine, lib = make_service(tmp_path, client)
    write_provider(lib, "corp")
    client.probe_error = SbxError("sbx.command_failed", {"exitCode": 125}, "exec failed")
    with pytest.raises(SbxError):
        service.fetch_models("corp", "demo")
