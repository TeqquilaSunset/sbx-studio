"""Служба провайдеров: список с наличием ключа и активный провайдер песочницы."""

from __future__ import annotations

import json
from collections.abc import Sequence
from pathlib import Path

from sbx_studio.library.service import LibraryService
from sbx_studio.providers.models import ProviderView
from sbx_studio.sbx.models import SecretInfo
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError
from sbx_studio.store.settings import SettingsStore

from .fakes import (
    ProviderClient,
    make_library,
    make_service,
    template,
    write_image,
    write_provider,
)


def _view(views: Sequence[ProviderView], name: str) -> ProviderView:
    return next(view for view in views if view.name == name)


def test_views_list_providers_with_key_presence_and_usage(tmp_path: Path) -> None:
    library = make_library(tmp_path)
    write_provider(
        library,
        "corp",
        env="CORP_API_KEY",
        certificates=("corp-ca",),
        models=(
            ("qwen3-coder:30b", "Qwen Coder", 262144, 64000),
            ("fast", None, None, None),
        ),
        default_model="qwen3-coder:30b",
        title="Corp Cloud",
        endpoint="https://ai.corp.example/v1",
    )
    write_provider(
        library,
        "local",
        env=None,
        local=True,
        title="Local",
        endpoint="http://localhost:11434/v1",
        models=(("llama", "Llama", 8192, 2048),),
        default_model="llama",
    )
    write_image(library, "corp-agent", provider="corp")
    write_image(library, "plain-agent", provider=None)
    client = ProviderClient()
    client.secret_envs = {"CORP_API_KEY"}
    service, _engine, _library = make_service(tmp_path, client, library=library)

    views = service.views()

    assert [view.name for view in views] == ["corp", "local"]
    corp = _view(views, "corp")
    assert corp.title == "Corp Cloud"
    assert corp.endpoint == "https://ai.corp.example/v1"
    assert corp.local is False
    assert corp.secret_env == "CORP_API_KEY"
    assert corp.key_present is True
    assert corp.default_model == "qwen3-coder:30b"
    assert [model.model_dump(by_alias=True) for model in corp.models] == [
        {"id": "qwen3-coder:30b", "title": "Qwen Coder", "context": 262144, "output": 64000},
        {"id": "fast", "title": None, "context": None, "output": None},
    ]
    assert corp.images == ["corp-agent"]
    assert corp.certificates == ["corp-ca"]
    local = _view(views, "local")
    assert local.local is True
    assert local.secret_env is None
    assert local.key_present is False
    assert local.images == []


def test_views_key_present_by_service_key_on_provider_host(tmp_path: Path) -> None:
    # Хост привязки провайдера — хост встроенного сервиса, и для этого сервиса
    # записан ключ: «ключ задан», даже без пользовательской переменной (T-3.8.3).
    library = make_library(tmp_path)
    write_provider(library, "hosted", env=None, host="api.anthropic.com")
    write_provider(library, "unknown-host", env=None, host="ai.corp.example")
    write_provider(library, "no-secret", env=None)
    client = ProviderClient()
    client.service_secrets = [
        SecretInfo(scope="global", type="service", name="anthropic", secret="(stored)")
    ]
    service, _engine, _library = make_service(tmp_path, client, library=library)

    views = service.views()

    assert _view(views, "hosted").key_present is True
    # Хост не из каталога сервисов и провайдер без привязки — ключа нет.
    assert _view(views, "unknown-host").key_present is False
    assert _view(views, "no-secret").key_present is False

    # Сервисный ключ снят — «ключ задан» исчезает.
    client.service_secrets = []
    assert _view(service.views(), "hosted").key_present is False


def test_views_service_key_does_not_count_for_other_services(tmp_path: Path) -> None:
    # Записан ключ сервиса `github`, а хост провайдера — сервис `anthropic`:
    # чужой сервисный ключ «ключ задан» не даёт.
    library = make_library(tmp_path)
    write_provider(library, "hosted", env=None, host="api.anthropic.com")
    client = ProviderClient()
    client.service_secrets = [
        SecretInfo(scope="global", type="service", name="github", secret="(stored)")
    ]
    service, _engine, _library = make_service(tmp_path, client, library=library)

    views = service.views()

    assert _view(views, "hosted").key_present is False


def test_views_env_key_still_counts_with_host_binding(tmp_path: Path) -> None:
    # Переменная провайдера записана — ключ задан независимо от сервисных ключей.
    library = make_library(tmp_path)
    write_provider(library, "corp", env="CORP_API_KEY", host="api.anthropic.com")
    client = ProviderClient()
    client.secret_envs = {"CORP_API_KEY"}
    service, _engine, _library = make_service(tmp_path, client, library=library)

    views = service.views()

    assert _view(views, "corp").key_present is True


def test_views_without_client_or_secret_list_error_gives_null_key_present(
    tmp_path: Path,
) -> None:
    library = make_library(tmp_path)
    write_provider(library, "corp", env="CORP_API_KEY")
    library2 = make_library(tmp_path / "no-client")
    write_provider(library2, "corp", env="CORP_API_KEY")
    service, _engine, _library = make_service(tmp_path / "no-client", None, library=library2)

    views = service.views()

    assert views[0].key_present is None
    assert views[0].secret_env == "CORP_API_KEY"

    client = ProviderClient()
    client.list_secrets_error = SbxError("sbx.command_failed", {}, "secret ls failed")
    service2, _engine2, _library2 = make_service(tmp_path, client, library=library)
    views2 = service2.views()
    assert views2[0].key_present is None


def test_views_require_current_library(tmp_path: Path) -> None:
    library = LibraryService(SettingsStore(tmp_path / "empty-settings.json"))
    service, _engine, _library = make_service(tmp_path, None, library=library)
    try:
        service.views()
    except CodeError as error:
        assert error.body.code == "library.no_current"
    else:  # pragma: no cover
        raise AssertionError("expected library.no_current")


def test_sandbox_provider_reads_current_from_config(tmp_path: Path) -> None:
    library = make_library(tmp_path)
    write_provider(library, "corp", env="CORP_API_KEY")
    write_provider(library, "local", env=None)
    client = ProviderClient()
    client.templates = [template()]
    client.add_sandbox("demo", image="docker.io/library/opencode:0.1.0")
    client.config_text["demo"] = json.dumps({"provider": {"corp": {"options": {}}}})
    service, _engine, _library = make_service(tmp_path, client, library=library)

    view = service.sandbox_provider("demo")

    assert view.current == "corp"
    assert view.image is None
    assert view.key_env == "CORP_API_KEY"
    assert view.candidates == ["corp", "local"]
    assert view.agent_supported is True
    assert view.config_broken is False
    assert client.config_reads == ["demo"]


def test_sandbox_provider_image_provider_and_key_env(tmp_path: Path) -> None:
    library = make_library(tmp_path)
    write_provider(library, "corp", env="CORP_API_KEY")
    write_image(library, "corpimg", provider="corp")
    client = ProviderClient()
    client.templates = [template(repository="docker.io/library/corpimg", tag="1.0.0")]
    client.add_sandbox(
        "demo",
        image="docker.io/library/corpimg:1.0.0",
        image_digest="sha256:x",
    )
    service, _engine, _library = make_service(tmp_path, client, library=library)

    view = service.sandbox_provider("demo")

    assert view.current is None
    assert view.image == "corp"
    assert view.key_env == "CORP_API_KEY"
    assert view.agent_supported is True
    assert view.config_broken is False


def test_sandbox_provider_missing_and_broken_config(tmp_path: Path) -> None:
    library = make_library(tmp_path)
    write_provider(library, "corp")
    client = ProviderClient()
    client.templates = [template()]
    client.add_sandbox("demo")
    client.config_text["demo"] = None
    service, _engine, _library = make_service(tmp_path, client, library=library)

    missing = service.sandbox_provider("demo")
    assert missing.current is None
    assert missing.config_broken is False

    client.config_text["demo"] = "{not json"
    broken = service.sandbox_provider("demo")
    assert broken.current is None
    assert broken.config_broken is True


def test_sandbox_provider_stopped_sandbox_is_not_read(tmp_path: Path) -> None:
    library = make_library(tmp_path)
    write_provider(library, "corp")
    client = ProviderClient()
    client.templates = [template()]
    client.add_sandbox("demo", state="stopped")
    client.config_text["demo"] = '{"provider": {"corp": {}}}'
    service, _engine, _library = make_service(tmp_path, client, library=library)

    view = service.sandbox_provider("demo")

    assert view.current is None
    assert view.config_broken is False
    assert client.config_reads == []


def test_sandbox_provider_agent_supported_by_shell_image(tmp_path: Path) -> None:
    library = make_library(tmp_path)
    write_image(library, "shellimg", agent="shell")
    client = ProviderClient()
    client.templates = [template(repository="docker.io/library/shellimg", tag="1.0.0")]
    client.add_sandbox("demo", image="docker.io/library/shellimg:1.0.0", agent="shell")
    service, _engine, _library = make_service(tmp_path, client, library=library)

    view = service.sandbox_provider("demo")

    assert view.agent_supported is False


def test_sandbox_provider_unknown_sandbox_and_no_client(tmp_path: Path) -> None:
    client = ProviderClient()
    service, _engine, _library = make_service(tmp_path, client)
    try:
        service.sandbox_provider("ghost")
    except CodeError as error:
        assert error.body.code == "sandbox.not_found"
        assert error.body.params == {"name": "ghost"}
    else:  # pragma: no cover
        raise AssertionError("expected sandbox.not_found")

    service2, _engine2, _library2 = make_service(tmp_path / "no-client", None)
    try:
        service2.sandbox_provider("demo")
    except CodeError as error:
        assert error.body.code == "system.no_sbx"
    else:  # pragma: no cover
        raise AssertionError("expected system.no_sbx")
    try:
        service2.submit_switch("demo", "corp")
    except CodeError as error:
        assert error.body.code == "system.no_sbx"
    else:  # pragma: no cover
        raise AssertionError("expected system.no_sbx")
