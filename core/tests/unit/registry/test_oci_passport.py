"""Подписи паспорта `io.sbx-studio.*` (11.5.2, 5.9.1)."""

from __future__ import annotations

import json

import pytest

from sbx_studio.registry.oci_passport import (
    PASSPORT_LABEL_PREFIX,
    ReleasePassport,
    config_labels,
    passport_from_config,
    passport_from_labels,
    passport_to_labels,
)


def full_passport() -> ReleasePassport:
    return ReleasePassport(
        schema=1,
        image="dotnet10",
        version="1.0.0",
        title=".NET 10",
        agent_kind="opencode",
        agent_release="1.2.3",
        server_port=8080,
        network_allow=["api.example.test", "registry.example.test"],
        env=["DOTNET_ROOT", "PATH"],
        provider="openai",
        certificates=["corp-root-ca"],
        sbx_version="0.56.0",
        library_schema=1,
        created_at="2026-12-18T10:00:00Z",
        size=1462979072,
        sha256="a" * 64,
    )


def test_passport_roundtrip_and_label_budget() -> None:
    passport = full_passport()
    labels = passport_to_labels(passport)
    assert len(labels) == 16  # 15-16 полей паспорта укладываются с запасом
    assert labels[f"{PASSPORT_LABEL_PREFIX}image"] == "dotnet10"
    assert labels[f"{PASSPORT_LABEL_PREFIX}version"] == "1.0.0"
    assert labels[f"{PASSPORT_LABEL_PREFIX}agent.kind"] == "opencode"
    assert labels[f"{PASSPORT_LABEL_PREFIX}server.port"] == "8080"
    assert json.loads(labels[f"{PASSPORT_LABEL_PREFIX}network.allow"]) == [
        "api.example.test",
        "registry.example.test",
    ]
    assert sum(len(key) + len(value) for key, value in labels.items()) < 2048

    decoded = passport_from_labels(labels)
    assert decoded == passport


def test_optional_fields_omitted_and_defaults_applied() -> None:
    minimal = ReleasePassport(image="demo", version="0.1.0")
    labels = passport_to_labels(minimal)
    assert f"{PASSPORT_LABEL_PREFIX}provider" not in labels
    assert f"{PASSPORT_LABEL_PREFIX}server.port" not in labels
    decoded = passport_from_labels(labels)
    assert decoded is not None
    assert decoded.image == "demo"
    assert decoded.version == "0.1.0"
    assert decoded.schema == 1
    assert decoded.network_allow == []
    assert decoded.env == []
    assert decoded.provider is None


def test_labels_without_identity_are_skipped_and_unknown_ignored() -> None:
    assert passport_from_labels({"org.example.image": "x"}) is None
    assert passport_from_labels({f"{PASSPORT_LABEL_PREFIX}image": "x"}) is None
    assert passport_from_labels({f"{PASSPORT_LABEL_PREFIX}version": "1"}) is None

    labels = {
        f"{PASSPORT_LABEL_PREFIX}image": "synth",
        f"{PASSPORT_LABEL_PREFIX}version": "1.0.0",
        f"{PASSPORT_LABEL_PREFIX}label.000": "x" * 60,
    }
    passport = passport_from_labels(labels)
    assert passport is not None
    assert passport.image == "synth"
    assert passport.version == "1.0.0"


def test_malformed_list_label_raises() -> None:
    labels = {
        f"{PASSPORT_LABEL_PREFIX}image": "demo",
        f"{PASSPORT_LABEL_PREFIX}version": "1.0.0",
        f"{PASSPORT_LABEL_PREFIX}env": "not-json",
    }
    with pytest.raises(ValueError, match=r"io\.sbx-studio\.env"):
        passport_from_labels(labels)


def test_config_labels_reads_nested_and_top_level() -> None:
    nested = {
        "config": {
            "Labels": {
                f"{PASSPORT_LABEL_PREFIX}image": "demo",
                f"{PASSPORT_LABEL_PREFIX}version": "1.0.0",
                "other": "value",
            }
        }
    }
    assert config_labels(nested)[f"{PASSPORT_LABEL_PREFIX}image"] == "demo"
    passport = passport_from_config(nested)
    assert passport is not None and passport.version == "1.0.0"
    assert passport_from_config({"config": {}}) is None
    assert config_labels({"Labels": {"k": "v"}}) == {"k": "v"}
    assert config_labels({}) == {}
