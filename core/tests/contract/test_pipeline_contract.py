"""Контракт маршрутов конвейера сборки через приложение (T-2.3.2/3/5).

Приложение собирается как настоящее: каркас API с проверкой сеанса и
заголовка `X-Sbx-Studio`, служба конвейера на заглушках клиента и сборщика.
Клиент открыт контекстом, чтобы цикл событий приложения жил между запросами
и операция сборки дошла до отчёта.
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any, NoReturn, cast

from fastapi import APIRouter
from fastapi.testclient import TestClient
from unit.pipeline.fakes import (
    FakeRender,
    StubBuilder,
    StubClient,
    as_client,
    make_engine,
)

from sbx_studio.api.app import create_app
from sbx_studio.api.ops import build_operation_router
from sbx_studio.api.pipeline import build_pipeline_router
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.config import AppConfig
from sbx_studio.app.state import AppState
from sbx_studio.pipeline.ports import BuilderPort
from sbx_studio.pipeline.service import PipelineService
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

BOOTSTRAP = "b" * 43
PORT = 8123
PREFIX = "/api/v1"
STATE_HEADER_ONLY = {STATE_HEADER: STATE_HEADER_VALUE}
BOOTSTRAP_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}


class Harness:
    """Каркас API и служба конвейера на заглушках."""

    def __init__(self, tmp_path: Path, *, with_client: bool = True) -> None:
        self.render = FakeRender(tmp_path / "studio")
        self.client_stub = StubClient()
        engine = make_engine(tmp_path)
        service = PipelineService(
            engine=engine,
            render=self.render,
            client=as_client(self.client_stub) if with_client else None,
            builder=cast(BuilderPort, StubBuilder()),
            scrubber=SecretScrubber(),
            demo=True,
        )
        scrubber = SecretScrubber()
        data_dir = tmp_path / "data"
        self.state = AppState(
            version="0.1.0.dev0",
            config=AppConfig.create(data_dir=data_dir, port=PORT),
            settings=SettingsStore(data_dir / "settings.json"),
            auth=AuthService(BOOTSTRAP, scrubber=scrubber),
            scrubber=scrubber,
            policy=SecurityPolicy(port=PORT),
            port=PORT,
            started_at=utcnow(),
            webui_dir=data_dir / "webui",
        )
        versioned = APIRouter()
        versioned.include_router(build_operation_router(engine, engine.logs), prefix=PREFIX)
        versioned.include_router(build_pipeline_router(service), prefix=PREFIX)
        self._client = TestClient(
            create_app(self.state, extra_routers=[versioned]),
            base_url=f"http://127.0.0.1:{PORT}",
        )
        self.http: TestClient = self._client

    def __enter__(self) -> Harness:
        self.http = self._client.__enter__()
        ticket = self.http.post(f"{PREFIX}/auth/tickets", headers=BOOTSTRAP_HEADERS).json()[
            "ticket"
        ]
        exchanged = self.http.post(
            f"{PREFIX}/auth/session",
            json={"ticket": ticket},
            headers=STATE_HEADER_ONLY,
        )
        assert exchanged.status_code == 204
        return self

    def __exit__(self, *exc: object) -> None:
        self._client.__exit__(*exc)


def wait_report(http: TestClient, image_id: str, timeout: float = 5.0) -> dict[str, Any]:
    """Окончательный отчёт: после проверок отчёт пишется ещё без шаблона и
    переписывается после шага ``template``; первый ответ 200 может быть
    промежуточным (на медленном компьютере конвейера так и случилось)."""
    deadline = time.monotonic() + timeout
    last: dict[str, Any] | None = None
    while time.monotonic() < deadline:
        response = http.get(f"{PREFIX}/images/{image_id}/report")
        if response.status_code == 200:
            last = response.json()
            if last.get("template") is not None:
                return last
        else:
            assert response.status_code == 404
        time.sleep(0.02)
    raise AssertionError(f"final build report never appeared, last report: {last}")


def test_report_missing_is_404(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.get(f"{PREFIX}/images/demo/report")
        assert response.status_code == 404
        error = response.json()["error"]
        assert error["code"] == "pipeline.report_not_found"
        assert error["params"]["id"] == "demo"


def test_build_returns_202_and_writes_report(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.post(f"{PREFIX}/images/demo/build", headers=STATE_HEADER_ONLY)

        assert response.status_code == 202
        body = response.json()
        assert body["type"] == "image.build"
        assert body["object"] == "demo"
        assert body["title"]["code"] == "op.image.build"
        assert body["title"]["params"] == {"name": "demo"}
        assert body["queueClass"] == "build"
        assert body["status"] in {"queued", "running", "succeeded"}

        report = wait_report(h.http, "demo")
        assert set(report) == {
            "image",
            "version",
            "builtAt",
            "operationId",
            "durationSec",
            "kitTag",
            "template",
            "checks",
            "passed",
            "failed",
            "skipped",
            "sandbox",
            "sourceInputs",
            "toolOverrides",
            "templateSkipped",
            "checkedAt",
            "checkedBy",
        }
        assert report["image"] == "demo"
        assert report["version"] == "1.0.0"
        assert report["operationId"] == body["id"]
        assert report["template"] == "docker.io/library/demo:1.0.0"
        assert report["passed"] == 1
        assert report["checks"][0]["id"] == "opencode-version"


def test_preflight_before_and_after_render(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        before = h.http.post(f"{PREFIX}/images/demo/preflight", headers=STATE_HEADER_ONLY)
        assert before.status_code == 200
        body_before = before.json()
        assert body_before["rendered"] is False
        assert body_before["ready"] is False
        assert body_before["problems"][0]["code"] == "render.not_rendered"

        kit = h.render.kit_dir("demo")
        kit.mkdir(parents=True, exist_ok=True)
        (kit / "kit.yaml").write_text("# kit\n", encoding="utf-8")
        (kit / "checks.sh").write_text("#!/bin/bash\n", encoding="utf-8")
        h.render.write_render_manifest("demo", outputs={"kit.yaml": "sha"}, assets=[])

        after = h.http.post(f"{PREFIX}/images/demo/preflight", headers=STATE_HEADER_ONLY)
        assert after.status_code == 200
        body_after = after.json()
        assert body_after["rendered"] is True
        assert body_after["checksScript"] is True
        assert body_after["ready"] is True
        assert body_after["problems"] == []
        assert body_after["assets"] == []
        assert body_after["downloadCount"] == 0
        assert body_after["downloadBytes"] == 0


def test_build_without_sbx_is_503(tmp_path: Path) -> None:
    with Harness(tmp_path, with_client=False) as h:
        response = h.http.post(f"{PREFIX}/images/demo/build", headers=STATE_HEADER_ONLY)
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "system.no_sbx"


def wait_operation(http: TestClient, op_id: str, timeout: float = 5.0) -> dict[str, Any]:
    """Дождаться терминального статуса операции через API."""
    deadline = time.monotonic() + timeout
    last: dict[str, Any] | None = None
    while time.monotonic() < deadline:
        response = http.get(f"{PREFIX}/operations/{op_id}")
        assert response.status_code == 200
        last = response.json()
        if last["status"] in {"succeeded", "failed", "interrupted"}:
            return last
        time.sleep(0.02)
    raise AssertionError(f"operation did not finish, last: {last}")


def test_build_with_overrides_and_without_template_contract(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.post(
            f"{PREFIX}/images/demo/build",
            json={"template": False, "toolOverrides": {"met": "1.2.3"}},
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 202
        body = response.json()
        final = wait_operation(h.http, body["id"])
        assert final["status"] == "succeeded"
        template_step = next(step for step in final["steps"] if step["id"] == "template")
        assert template_step["status"] == "skipped"
        assert template_step["detail"] == {"skipped": "no_template"}

        report_response = h.http.get(f"{PREFIX}/images/demo/report")
        assert report_response.status_code == 200
        report = report_response.json()
        assert report["template"] is None
        assert report["templateSkipped"] is True
        assert report["toolOverrides"] == {"met": "1.2.3"}
        assert report["sourceInputs"]["image"]
        assert h.render.render_overrides == [{"met": "1.2.3"}]
        assert h.render.override_checks == [("demo", {"met": "1.2.3"})]
        assert h.client_stub.template_save_calls == []
        assert len(h.client_stub.remove_calls) == 1


def test_build_override_invalid_and_request_invalid(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        h.render.override_error = CodeError(
            ErrorBody(
                code="pipeline.override_invalid",
                params={"name": "demo", "tool": "met"},
            )
        )
        rejected = h.http.post(
            f"{PREFIX}/images/demo/build",
            json={"toolOverrides": {"met": "1.2"}},
            headers=STATE_HEADER_ONLY,
        )
        assert rejected.status_code == 400
        assert rejected.json()["error"]["code"] == "pipeline.override_invalid"

        invalid = h.http.post(
            f"{PREFIX}/images/demo/build",
            json={"template": "not-a-bool"},
            headers=STATE_HEADER_ONLY,
        )
        assert invalid.status_code == 400
        assert invalid.json()["error"]["code"] == "request.invalid"


def test_check_route_contract(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        build = h.http.post(f"{PREFIX}/images/demo/build", headers=STATE_HEADER_ONLY)
        assert build.status_code == 202
        build_id = build.json()["id"]
        wait_report(h.http, "demo")
        # Ждём завершения сборки: иначе проверка встанет в очередь класса `build`
        # и в её шагах появится пояснение ожидания `queued` (FR-OPS-06).
        build_final = wait_operation(h.http, build_id)
        assert build_final["status"] == "succeeded"
        h.client_stub.create_from_template_calls.clear()
        h.client_stub.remove_calls.clear()

        response = h.http.post(f"{PREFIX}/images/demo/check", headers=STATE_HEADER_ONLY)
        assert response.status_code == 202
        body = response.json()
        assert body["type"] == "image.check"
        assert body["object"] == "demo"
        assert body["queueClass"] == "build"
        assert body["title"]["code"] == "op.image.check"
        final = wait_operation(h.http, body["id"])
        assert final["status"] == "succeeded"
        assert [step["id"] for step in final["steps"]] == ["create", "checks", "cleanup"]

        report = h.http.get(f"{PREFIX}/images/demo/report").json()
        assert report["checkedBy"] == body["id"]
        assert report["checkedAt"] is not None
        assert report["template"] == "docker.io/library/demo:1.0.0"
        assert len(h.client_stub.create_from_template_calls) == 1
        sandbox, reference = h.client_stub.create_from_template_calls[0]
        assert sandbox.startswith("sbxstudio-check-demo-")
        assert reference == "docker.io/library/demo:1.0.0"
        assert h.client_stub.remove_calls == [sandbox]


def test_check_route_errors(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        missing_template = h.http.post(f"{PREFIX}/images/demo/check", headers=STATE_HEADER_ONLY)
        assert missing_template.status_code == 409
        assert missing_template.json()["error"]["code"] == "pipeline.template_missing"

    with Harness(tmp_path / "second", with_client=False) as h:
        response = h.http.post(f"{PREFIX}/images/demo/check", headers=STATE_HEADER_ONLY)
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "system.no_sbx"

    with Harness(tmp_path / "third") as h:

        def missing_image(name: str) -> NoReturn:
            raise CodeError(ErrorBody(code="render.image_not_found", params={"name": name}))

        h.render.ensure_image = missing_image  # type: ignore[method-assign]
        response = h.http.post(f"{PREFIX}/images/ghost/check", headers=STATE_HEADER_ONLY)
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "render.image_not_found"
