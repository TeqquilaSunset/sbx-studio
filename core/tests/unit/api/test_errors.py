import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import BaseModel

from sbx_studio.api.errors import (
    ApiError,
    bad_request,
    conflict,
    install_error_handlers,
    not_found,
    unauthorized,
)
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue


class _Body(BaseModel):
    name: str


@pytest.fixture
def client() -> TestClient:
    app = FastAPI()
    install_error_handlers(app)

    @app.get("/api/v1/boom")
    async def _boom() -> None:
        raise conflict(
            "library.file_changed", params={"path": "images/a.yaml"}, technical="hash mismatch"
        )

    @app.get("/api/v1/missing")
    async def _missing() -> None:
        raise not_found("operation.not_found", params={"id": "op_x"})

    @app.post("/api/v1/echo")
    async def _echo(body: _Body) -> dict[str, str]:
        return {"name": body.name}

    @app.get("/api/v1/broken")
    async def _broken() -> None:
        raise RuntimeError("secret details must not leak")

    @app.get("/api/v1/service")
    async def _service() -> None:
        raise CodeError(ErrorBody(code="library.locked", technical="file is open"))

    return TestClient(app, raise_server_exceptions=False)


def test_api_error_shape(client: TestClient) -> None:
    response = client.get("/api/v1/boom")

    assert response.status_code == 409
    assert response.json() == {
        "error": {
            "code": "library.file_changed",
            "params": {"path": "images/a.yaml"},
            "technical": "hash mismatch",
            "details": [],
            "hints": [],
            "output": "",
        }
    }


def test_service_error_becomes_conflict(client: TestClient) -> None:
    response = client.get("/api/v1/service")

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "library.locked"


def test_api_error_envelope_carries_output(client: TestClient) -> None:
    response = client.get("/api/v1/boom")

    assert response.status_code == 409
    assert response.json()["error"]["output"] == ""


def test_api_error_keeps_cli_output() -> None:
    error = ApiError(
        409,
        "sbx.command_failed",
        params={"exitCode": 1},
        output="error: failure",
    )

    assert error.body.output == "error: failure"


def test_validation_error_lists_fields(client: TestClient) -> None:
    response = client.post("/api/v1/echo", json={"name": 1})

    assert response.status_code == 400
    body = response.json()["error"]
    assert body["code"] == "request.invalid"
    assert body["details"][0]["key"] == "name"


def test_server_errors_have_the_same_shape(client: TestClient) -> None:
    """Ответы самого сервера (нет маршрута, метод не тот) — тоже объект ошибки с кодом."""
    missing = client.get("/api/v1/no-such-route")
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "request.not_found"
    assert missing.json()["error"]["params"] == {"status": 404}

    wrong_method = client.post("/api/v1/boom")
    assert wrong_method.status_code == 405
    assert wrong_method.json()["error"]["code"] == "request.method_not_allowed"
    assert wrong_method.headers["allow"] == "GET"


def test_unhandled_error_hides_message(client: TestClient) -> None:
    response = client.get("/api/v1/broken")

    assert response.status_code == 500
    assert response.json() == {
        "error": {
            "code": "internal.error",
            "params": {},
            "technical": "RuntimeError",
            "details": [],
            "hints": [],
            "output": "",
        }
    }
    assert "secret details" not in response.text


def test_helpers_set_status_and_details() -> None:
    error = ApiError(422, "x.y", details=[Issue(file="a.yaml", line=3, code="schema.type")])

    assert error.body.details[0].line == 3
    assert bad_request("a").status == 400
    assert unauthorized("a").status == 401
    assert conflict("a").status == 409
