"""Паспорт выпуска схемы 2: провайдеры, открытые сертификаты, ресурсы и env (T-3.14.7)."""

from __future__ import annotations

import json
import shutil
from pathlib import Path
from typing import cast

import pytest

from sbx_studio.library.models import (
    AGENT_DATA_VOLUME_PATH,
    Image,
    ImageResources,
    ImageVolume,
    Provider,
    image_persists_agent_data,
)
from sbx_studio.library.service import LibraryService
from sbx_studio.library.validate import (
    validate_document,
    validate_document_result,
    validate_library,
)
from sbx_studio.library.yaml_io import new_map
from sbx_studio.registry.oci_passport import (
    PASSPORT_LABEL_PREFIX,
    PassportCertificate,
    PassportProvider,
    ReleasePassport,
    passport_from_labels,
    passport_to_labels,
)
from sbx_studio.registry.release import (
    ensure_image_from_passport,
    image_document_from_passport,
    manifest_json_for_passport,
    release_passport_for_image,
    save_image_from_passport,
)
from sbx_studio.shared.problems import CodeError
from sbx_studio.store.settings import SettingsStore

REPO_ROOT = Path(__file__).resolve().parents[4]
DEMO_LIBRARY = REPO_ROOT / "fixtures" / "demo-library"
DEMO_PEM = (DEMO_LIBRARY / "certs" / "demo-ca.pem").read_bytes().decode("utf-8")
SECRET_VALUE = "secret-value-MARKER-schema2-1234567890"


def _demo_service(tmp_path: Path) -> LibraryService:
    settings = SettingsStore(tmp_path / "settings.json")
    service = LibraryService(settings)
    target = tmp_path / "demo-library"
    shutil.copytree(DEMO_LIBRARY, target)
    service.attach_library(target, "Demo")
    return service


def _fresh_service(tmp_path: Path) -> LibraryService:
    settings = SettingsStore(tmp_path / "settings.json")
    service = LibraryService(settings)
    service.create_library(tmp_path / "fresh", "Fresh")
    return service


def _provider(
    provider_id: str = "corp-cloud",
    *,
    certificates: list[str] | None = None,
) -> PassportProvider:
    return PassportProvider.model_validate(
        {
            "id": provider_id,
            "schema": 1,
            "title": "Corp Cloud",
            "endpoint": "https://api.corp.test/v1",
            "local": False,
            "auth": {"secret": {"env": "CORP_API_KEY", "host": "api.corp.test"}},
            "network": {"groups": [], "hostServices": []},
            "certificates": list(certificates or []),
            "models": [
                {"id": "corp-large", "title": "Corp Large", "context": 262144},
                {"id": "corp-fast", "title": "Corp Fast", "context": 131072},
            ],
            "defaultModel": "corp-large",
            "agent": {"opencode": {"name": "Corp Cloud", "npm": "@corp/opencode"}},
        }
    )


def _schema2_passport(
    image: str = "corp-image", *, provider_id: str = "corp-cloud"
) -> ReleasePassport:
    return ReleasePassport(
        schema=2,
        image=image,
        version="1.2.3",
        title="Corp image",
        agent_kind="opencode",
        agent_release="1.2.3",
        server_port=8080,
        network_allow=["api.corp.test:443"],
        env=["CORP_API_KEY"],
        provider=provider_id,
        certificates=["demo-ca"],
        sbx_version="v0.56.0",
        library_schema=1,
        created_at="2026-12-18T10:00:00.000Z",
        size=123,
        sha256="a" * 64,
        providers=[_provider(provider_id, certificates=["demo-ca"])],
        certificate_pems=[PassportCertificate(name="demo-ca", pem=DEMO_PEM)],
        resources=ImageResources(cpus=2, memory="4g"),
        volumes=[ImageVolume(path=AGENT_DATA_VOLUME_PATH, size="2g", mode="0755")],
    )


def test_schema2_labels_roundtrip_and_are_compact() -> None:
    passport = _schema2_passport()
    labels = passport_to_labels(passport)

    assert len(labels) == 20
    providers_label = labels[f"{PASSPORT_LABEL_PREFIX}providers"]
    assert ": " not in providers_label and ", " not in providers_label
    assert json.loads(providers_label)[0]["endpoint"] == "https://api.corp.test/v1"
    assert json.loads(labels[f"{PASSPORT_LABEL_PREFIX}certificatePems"])[0]["name"] == "demo-ca"
    assert json.loads(labels[f"{PASSPORT_LABEL_PREFIX}resources"]) == {
        "cpus": 2,
        "memory": "4g",
    }
    assert json.loads(labels[f"{PASSPORT_LABEL_PREFIX}volumes"]) == [
        {"path": AGENT_DATA_VOLUME_PATH, "size": "2g", "mode": "0755", "tmpfs": False}
    ]
    volumes_label = labels[f"{PASSPORT_LABEL_PREFIX}volumes"]
    assert ": " not in volumes_label and ", " not in volumes_label

    decoded = passport_from_labels(labels)
    assert decoded == passport
    assert decoded is not None and decoded.schema == 2
    assert decoded.providers[0].id == "corp-cloud"
    assert decoded.providers[0].models[0].id == "corp-large"
    assert decoded.providers[0].auth.secret is not None
    assert decoded.providers[0].auth.secret.env == "CORP_API_KEY"
    assert decoded.resources == ImageResources(cpus=2, memory="4g")
    assert decoded.volumes == passport.volumes


def test_empty_schema2_fields_are_not_written_and_schema1_reads_as_before() -> None:
    minimal = ReleasePassport(schema=2, image="demo", version="0.1.0")
    labels = passport_to_labels(minimal)
    assert f"{PASSPORT_LABEL_PREFIX}providers" not in labels
    assert f"{PASSPORT_LABEL_PREFIX}certificatePems" not in labels
    assert f"{PASSPORT_LABEL_PREFIX}resources" not in labels
    assert f"{PASSPORT_LABEL_PREFIX}volumes" not in labels
    decoded = passport_from_labels(labels)
    assert decoded == minimal
    assert decoded is not None and decoded.schema == 2

    legacy = passport_from_labels(
        {
            f"{PASSPORT_LABEL_PREFIX}image": "legacy",
            f"{PASSPORT_LABEL_PREFIX}version": "1.0.0",
            f"{PASSPORT_LABEL_PREFIX}certificates": '["old-ca"]',
            f"{PASSPORT_LABEL_PREFIX}env": '["OLD_KEY"]',
        }
    )
    assert legacy is not None
    assert legacy.schema == 1
    assert legacy.providers == []
    assert legacy.certificate_pems == []
    assert legacy.resources is None
    assert legacy.volumes == []


@pytest.mark.parametrize(
    ("suffix", "value"),
    [
        ("providers", "not-json"),
        ("providers", '{"id":"corp"}'),
        ("providers", '[{"id":"corp"}]'),
        ("certificatePems", '"broken"'),
        ("certificatePems", '[{"name":"demo-ca"}]'),
        ("resources", "[]"),
        ("resources", "{}"),
        ("resources", "null"),
        ("resources", '{"cpus":0}'),
        ("volumes", "not-json"),
        ("volumes", '{"path":"/home/agent/.local/share/opencode"}'),
        ("volumes", '[{"size":"2g"}]'),
    ],
)
def test_broken_schema2_labels_raise_value_error(suffix: str, value: str) -> None:
    labels = {
        f"{PASSPORT_LABEL_PREFIX}image": "demo",
        f"{PASSPORT_LABEL_PREFIX}version": "1.0.0",
        f"{PASSPORT_LABEL_PREFIX}{suffix}": value,
    }
    with pytest.raises(ValueError) as caught:
        passport_from_labels(labels)
    assert f"{PASSPORT_LABEL_PREFIX}{suffix}" in str(caught.value)


def test_release_passport_schema2_carries_provider_certificates_resources_and_no_secret(
    tmp_path: Path,
) -> None:
    service = _demo_service(tmp_path)
    bound = service.current()
    extra_pem = (bound.root / "certs" / "demo-ca.pem").read_bytes()
    bound.write_certificate("extra-ca", extra_pem)
    bound.write_document(
        "image",
        "full-schema2",
        {
            "schema": 1,
            "title": "Full schema 2",
            "version": "2.0.0",
            "agent": {"kind": "opencode"},
            "network": {"groups": ["opencode"]},
            "env": {"CORP_API_KEY": SECRET_VALUE, "DOTNET_CLI_TELEMETRY_OPTOUT": "1"},
            "certificates": ["extra-ca", "demo-ca"],
            "provider": "demo-cloud",
            "resources": {"cpus": 2, "memory": "4g"},
        },
        None,
    )

    passport = release_passport_for_image(bound, "full-schema2", size=10, sha256="b" * 64)

    assert passport.schema == 2
    assert passport.provider == "demo-cloud"
    assert [provider.id for provider in passport.providers] == ["demo-cloud"]
    local_provider = cast(Provider, bound.read_document("provider", "demo-cloud").model)
    assert passport.providers[0].model_dump(exclude={"id"}) == local_provider.model_dump()
    assert passport.certificates == ["extra-ca", "demo-ca"]
    # Сертификаты образа, потом провайдера, без дублей.
    assert [item.name for item in passport.certificate_pems] == ["extra-ca", "demo-ca"]
    assert all(item.pem == DEMO_PEM for item in passport.certificate_pems)
    assert passport.resources == ImageResources(cpus=2, memory="4g")
    assert passport.env == ["CORP_API_KEY", "DOTNET_CLI_TELEMETRY_OPTOUT"]

    manifest = manifest_json_for_passport(passport)
    assert manifest == passport.model_dump(by_alias=True)
    assert manifest["schema"] == 2
    assert manifest["providers"][0]["id"] == "demo-cloud"
    assert manifest["providers"][0]["defaultModel"] == "demo-fast"
    assert manifest["certificatePems"][0]["name"] == "extra-ca"
    assert manifest["resources"] == {"cpus": 2, "memory": "4g"}

    labels = passport_to_labels(passport)
    assert passport_from_labels(labels) == passport
    published = json.dumps(manifest, ensure_ascii=False) + json.dumps(labels, ensure_ascii=False)
    assert SECRET_VALUE not in published
    assert SECRET_VALUE not in passport.model_dump_json()
    assert "auth" in manifest["providers"][0]
    assert "secret" not in manifest["providers"][0]
    assert "CORP_API_KEY" in published  # ссылка на переменную ключа есть, значения нет


def test_release_passport_skips_missing_certificate_file(tmp_path: Path) -> None:
    service = _demo_service(tmp_path)
    bound = service.current()
    bound.write_document(
        "image",
        "missing-cert",
        {
            "schema": 1,
            "title": "Missing cert",
            "version": "1.0.0",
            "agent": {"kind": "shell"},
            "certificates": ["ghost-ca"],
        },
        None,
    )

    passport = release_passport_for_image(bound, "missing-cert")

    assert passport.schema == 2
    assert passport.certificates == ["ghost-ca"]
    assert passport.certificate_pems == []


@pytest.mark.parametrize(
    ("provider_ids", "named", "expected"),
    [
        (["one"], None, "one"),
        (["one"], "one", "one"),
        (["one", "two"], "two", "two"),
        (["one", "two"], None, None),
        (["one"], "other", None),
    ],
)
def test_image_document_provider_choice_is_never_ambiguous(
    provider_ids: list[str], named: str | None, expected: str | None
) -> None:
    passport = ReleasePassport(
        schema=2,
        image="doc",
        version="1.0.0",
        title="Doc",
        agent_kind="shell",
        provider=named,
        providers=[_provider(item) for item in provider_ids],
    )
    document = image_document_from_passport(passport)
    assert document.get("provider") == expected
    assert validate_document("image", "doc", new_map(document)) == []


def test_image_document_schema2_transfers_env_certificates_and_resources() -> None:
    passport = ReleasePassport(
        schema=2,
        image="doc",
        version="1.0.0",
        title="Doc",
        agent_kind="shell",
        network_allow=["api.corp.test:443"],
        env=["CORP_API_KEY", "SECOND_KEY"],
        provider="corp-cloud",
        certificates=["ignored-ca"],
        providers=[_provider("corp-cloud", certificates=["demo-ca"])],
        certificate_pems=[PassportCertificate(name="demo-ca", pem=DEMO_PEM)],
        resources=ImageResources(cpus=2, memory="4g"),
    )
    document = image_document_from_passport(passport)

    assert document["provider"] == "corp-cloud"
    assert document["certificates"] == ["demo-ca"]
    assert document["env"] == {"CORP_API_KEY": "", "SECOND_KEY": ""}
    assert document["resources"] == {"cpus": 2, "memory": "4g"}
    assert validate_document("image", "doc", new_map(document)) == []
    result = validate_document_result("image", "doc", new_map(document))
    assert "env.empty_value" in [issue.code for issue in result.warnings]
    model = Image.model_validate(document)
    assert model.provider == "corp-cloud"
    assert model.certificates == ["demo-ca"]
    assert model.env == {"CORP_API_KEY": "", "SECOND_KEY": ""}
    assert model.resources == ImageResources(cpus=2, memory="4g")

    fallback = passport.model_copy(update={"certificate_pems": []})
    fallback_document = image_document_from_passport(fallback)
    assert fallback_document["certificates"] == ["ignored-ca"]


def test_image_document_schema1_keeps_old_behaviour() -> None:
    passport = ReleasePassport(
        schema=1,
        image="legacy",
        version="1.0.0",
        title="Legacy",
        agent_kind="shell",
        env=["CORP_API_KEY"],
        provider="corp-cloud",
        certificates=["demo-ca"],
    )
    document = image_document_from_passport(passport)
    assert "provider" not in document
    assert "certificates" not in document
    assert "env" not in document
    assert "resources" not in document
    assert validate_document("image", "legacy", new_map(document)) == []


def test_ensure_image_from_passport_creates_provider_certificate_resources_and_env(
    tmp_path: Path,
) -> None:
    service = _fresh_service(tmp_path)
    bound = service.current()
    passport = _schema2_passport("corp-app")

    image_id, created = ensure_image_from_passport(bound, passport)
    assert (image_id, created) == ("corp-app", True)

    provider_document = bound.read_document("provider", "corp-cloud")
    provider = cast(Provider, provider_document.model)
    assert provider.title == "Corp Cloud"
    assert provider.auth.secret is not None and provider.auth.secret.env == "CORP_API_KEY"
    assert [model.id for model in provider.models] == ["corp-large", "corp-fast"]
    assert validate_document("provider", "corp-cloud", provider_document.node) == []
    cert_path = bound.root / "certs" / "demo-ca.pem"
    assert cert_path.read_bytes() == DEMO_PEM.encode("utf-8")

    image_document = bound.read_document("image", "corp-app")
    image = cast(Image, image_document.model)
    assert image.provider == "corp-cloud"
    assert image.certificates == ["demo-ca"]
    assert image.env == {"CORP_API_KEY": ""}
    assert image.resources == ImageResources(cpus=2, memory="4g")
    assert image.network.allow == ["api.corp.test:443"]
    assert validate_document("image", "corp-app", image_document.node) == []
    library_result = validate_library(bound.root)
    assert library_result.ok, library_result.issues
    assert library_result.issues == []

    first_bytes = {
        path: (bound.root / path).read_bytes()
        for path in ("images/corp-app.yaml", "providers/corp-cloud.yaml", "certs/demo-ca.pem")
    }
    assert ensure_image_from_passport(bound, passport) == ("corp-app", False)
    for path, content in first_bytes.items():
        assert (bound.root / path).read_bytes() == content


def test_ensure_image_from_passport_keeps_existing_provider_and_certificate(tmp_path: Path) -> None:
    service = _fresh_service(tmp_path)
    bound = service.current()
    bound.write_document(
        "provider",
        "corp-cloud",
        {
            "schema": 1,
            "title": "Existing provider",
            "endpoint": "https://existing.corp.test/v1",
        },
        None,
    )
    custom_pem = b"-----BEGIN CERTIFICATE-----\ncustom\n-----END CERTIFICATE-----\n"
    bound.write_certificate("demo-ca", custom_pem)

    assert ensure_image_from_passport(bound, _schema2_passport("second-app")) == (
        "second-app",
        True,
    )

    provider = cast(Provider, bound.read_document("provider", "corp-cloud").model)
    assert provider.title == "Existing provider"
    assert provider.endpoint == "https://existing.corp.test/v1"
    assert (bound.root / "certs" / "demo-ca.pem").read_bytes() == custom_pem
    image = cast(Image, bound.read_document("image", "second-app").model)
    assert image.provider == "corp-cloud" and image.certificates == ["demo-ca"]


def test_save_image_from_passport_replaces_and_creates_missing_assets(tmp_path: Path) -> None:
    service = _fresh_service(tmp_path)
    bound = service.current()
    first = _schema2_passport("corp-app")
    assert save_image_from_passport(bound, first) == ("corp-app", True)

    with pytest.raises(CodeError) as caught:
        save_image_from_passport(bound, first)
    assert caught.value.body.code == "image.already_exists"
    assert caught.value.body.params == {"name": "corp-app"}

    updated = first.model_copy(
        update={
            "title": "Updated image",
            "provider": "corp-alt",
            "certificates": ["corp-alt-ca"],
            "providers": [_provider("corp-alt")],
            "certificate_pems": [PassportCertificate(name="corp-alt-ca", pem=DEMO_PEM)],
            "resources": ImageResources(cpus=4, memory="8g"),
        }
    )
    assert save_image_from_passport(bound, updated, replace=True) == ("corp-app", False)

    image = cast(Image, bound.read_document("image", "corp-app").model)
    assert image.title == "Updated image"
    assert image.provider == "corp-alt"
    assert image.certificates == ["corp-alt-ca"]
    assert image.resources == ImageResources(cpus=4, memory="8g")
    assert bound.read_document("provider", "corp-alt").model is not None
    assert (bound.root / "certs" / "corp-alt-ca.pem").read_bytes() == DEMO_PEM.encode("utf-8")
    # Прежние файлы остаются как были.
    assert (bound.root / "providers" / "corp-cloud.yaml").is_file()
    assert (bound.root / "certs" / "demo-ca.pem").is_file()


def test_schema2_labels_fit_16_kib_with_provider_and_2kb_certificate() -> None:
    pem_body = "".join("A" * 64 + "\n" for _ in range(30))
    pem = f"-----BEGIN CERTIFICATE-----\n{pem_body}-----END CERTIFICATE-----\n"
    assert 1950 <= len(pem) <= 2200
    passport = ReleasePassport(
        schema=2,
        image="dotnet10",
        version="1.0.0",
        title=".NET 10 + OpenCode",
        agent_kind="opencode",
        agent_release="2.5.0",
        server_port=4096,
        network_allow=["api.corp.test:443", "registry.corp.test:8443"],
        env=["DOTNET_CLI_TELEMETRY_OPTOUT", "CORP_API_KEY"],
        provider="corp-cloud",
        certificates=["corp-root-ca"],
        sbx_version="0.56.0",
        library_schema=1,
        created_at="2026-12-18T10:00:00.000Z",
        size=123456,
        sha256="c" * 64,
        providers=[_provider("corp-cloud", certificates=["corp-root-ca"])],
        certificate_pems=[PassportCertificate(name="corp-root-ca", pem=pem)],
        resources=ImageResources(cpus=2, memory="4g"),
    )
    labels = passport_to_labels(passport)
    total_bytes = sum(
        len(key.encode("utf-8")) + len(value.encode("utf-8")) for key, value in labels.items()
    )
    assert total_bytes <= 16 * 1024
    assert total_bytes > len(pem)
    assert passport_from_labels(labels) == passport


def test_schema2_passport_can_be_released_from_demo_provider_group(tmp_path: Path) -> None:
    service = _demo_service(tmp_path)
    passport = release_passport_for_image(service.current(), "demo-provider-cert")
    assert passport.schema == 2
    assert [provider.id for provider in passport.providers] == ["demo-cloud"]
    assert [item.name for item in passport.certificate_pems] == ["demo-ca"]
    assert passport.provider == "demo-cloud"
    assert passport.certificates == ["demo-ca"]


def test_release_passport_carries_volumes_and_image_from_passport_restores_them(
    tmp_path: Path,
) -> None:
    service = _demo_service(tmp_path)
    bound = service.current()
    bound.write_document(
        "image",
        "volume-image",
        {
            "schema": 1,
            "title": "Volume image",
            "version": "1.0.0",
            "agent": {"kind": "opencode"},
            "volumes": [
                {"path": AGENT_DATA_VOLUME_PATH, "size": "2g", "mode": "0755"},
                {"path": "/var/cache/tool", "tmpfs": True},
            ],
        },
        None,
    )

    passport = release_passport_for_image(bound, "volume-image")

    assert passport.schema == 2
    assert passport.volumes == [
        ImageVolume(path=AGENT_DATA_VOLUME_PATH, size="2g", mode="0755"),
        ImageVolume(path="/var/cache/tool", tmpfs=True),
    ]
    assert passport_from_labels(passport_to_labels(passport)) == passport
    assert manifest_json_for_passport(passport)["volumes"] == [
        {"path": AGENT_DATA_VOLUME_PATH, "size": "2g", "mode": "0755", "tmpfs": False},
        {"path": "/var/cache/tool", "size": None, "mode": None, "tmpfs": True},
    ]

    document = image_document_from_passport(passport)
    assert document["volumes"] == [
        {"path": AGENT_DATA_VOLUME_PATH, "size": "2g", "mode": "0755", "tmpfs": False},
        {"path": "/var/cache/tool", "tmpfs": True},
    ]
    assert validate_document("image", "volume-image", new_map(document)) == []

    fresh = _fresh_service(tmp_path / "second")
    assert ensure_image_from_passport(fresh.current(), passport) == ("volume-image", True)
    image = cast(Image, fresh.current().read_document("image", "volume-image").model)
    assert image.volumes == passport.volumes
    assert image_persists_agent_data(image)


def test_image_document_schema1_keeps_no_volumes_but_filled_volumes_are_transferred() -> None:
    legacy = ReleasePassport(
        schema=1,
        image="legacy-volume",
        version="1.0.0",
        title="Legacy volume",
        agent_kind="opencode",
    )
    document = image_document_from_passport(legacy)
    assert "volumes" not in document

    filled = legacy.model_copy(update={"volumes": [ImageVolume(path="/data/tool", size="1g")]})
    filled_document = image_document_from_passport(filled)
    assert filled_document["volumes"] == [{"path": "/data/tool", "size": "1g", "tmpfs": False}]
    assert validate_document("image", "legacy-volume", new_map(filled_document)) == []


def test_image_persists_agent_data_requires_non_tmpfs_agent_volume() -> None:
    base = {
        "schema": 1,
        "title": "Agent volume",
        "version": "1.0.0",
        "agent": {"kind": "opencode"},
    }
    with_volume = Image.model_validate(
        {**base, "volumes": [{"path": AGENT_DATA_VOLUME_PATH, "size": "2g"}]}
    )
    other_volume = Image.model_validate({**base, "volumes": [{"path": "/data/other"}]})
    tmpfs_volume = Image.model_validate(
        {**base, "volumes": [{"path": AGENT_DATA_VOLUME_PATH, "tmpfs": True}]}
    )
    no_volumes = Image.model_validate(base)

    assert image_persists_agent_data(with_volume)
    assert not image_persists_agent_data(other_volume)
    assert not image_persists_agent_data(tmpfs_volume)
    assert not image_persists_agent_data(no_volumes)


def test_schema2_labels_with_volumes_fit_16_kib() -> None:
    pem_body = "".join("A" * 64 + "\n" for _ in range(30))
    pem = f"-----BEGIN CERTIFICATE-----\n{pem_body}-----END CERTIFICATE-----\n"
    passport = _schema2_passport()
    passport = passport.model_copy(
        update={
            "certificate_pems": [PassportCertificate(name="demo-ca", pem=pem)],
            "volumes": [
                ImageVolume(path=AGENT_DATA_VOLUME_PATH, size="2g", mode="0755"),
                ImageVolume(path="/home/agent/.cache/nuget", size="1g"),
            ],
        }
    )
    labels = passport_to_labels(passport)
    total_bytes = sum(
        len(key.encode("utf-8")) + len(value.encode("utf-8")) for key, value in labels.items()
    )
    assert total_bytes <= 16 * 1024
    assert passport_from_labels(labels) == passport
