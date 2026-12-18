"""Правила хранилищ `stores/<id>.yaml`: адрес, пространство имён, префикс и репозиторий."""

from __future__ import annotations

import json

import pytest

from sbx_studio.library.validate import validate_document
from sbx_studio.library.yaml_io import load_bytes
from sbx_studio.shared.problems import Issue


def store_issues(document: str) -> list[Issue]:
    node, _ = load_bytes(document.encode("utf-8"))
    return validate_document("store", "main", node)


def codes(issues: list[Issue]) -> list[str]:
    return [issue.code for issue in issues]


def oci_document(
    *,
    endpoint: str = "registry.local:5000",
    namespace: str = "sbx",
    path_prefix: str | None = None,
) -> str:
    lines = [
        "schema: 1",
        "title: Main",
        "kind: oci",
        f"endpoint: {json.dumps(endpoint, ensure_ascii=False)}",
        f"namespace: {json.dumps(namespace, ensure_ascii=False)}",
    ]
    if path_prefix is not None:
        lines.append(f"pathPrefix: {json.dumps(path_prefix, ensure_ascii=False)}")
    lines.extend(["auth:", "  method: anonymous"])
    return "\n".join(lines) + "\n"


def file_document(
    *,
    endpoint: str = "https://nexus.corp.local",
    namespace: str = "sbx-images",
    path_prefix: str | None = None,
    repository: str = "templates",
) -> str:
    lines = [
        "schema: 1",
        "title: Файловое хранилище",
        "kind: file",
        f"endpoint: {json.dumps(endpoint, ensure_ascii=False)}",
        f"namespace: {json.dumps(namespace, ensure_ascii=False)}",
    ]
    if path_prefix is not None:
        lines.append(f"pathPrefix: {json.dumps(path_prefix, ensure_ascii=False)}")
    lines.extend(
        [
            "auth:",
            "  method: anonymous",
            "file:",
            "  type: nexus-raw",
            f"  repository: {json.dumps(repository, ensure_ascii=False)}",
        ]
    )
    return "\n".join(lines) + "\n"


@pytest.mark.parametrize(
    "endpoint",
    [
        "registry.local",
        "registry.local:5000",
        "registry.local:65535",
        "192.168.1.10:5000",
    ],
)
def test_oci_endpoint_valid(endpoint: str) -> None:
    assert store_issues(oci_document(endpoint=endpoint)) == []


@pytest.mark.parametrize(
    "endpoint",
    [
        "https://registry.local",
        "registry.local:0",
        "registry.local:65536",
        "registry.local:abc",
        "registry.local:5000/path",
        " ",
    ],
)
def test_oci_endpoint_invalid(endpoint: str) -> None:
    issues = store_issues(oci_document(endpoint=endpoint))
    assert codes(issues) == ["store.endpoint_invalid"]
    assert issues[0].key == "endpoint"
    assert issues[0].params == {"value": endpoint}


@pytest.mark.parametrize(
    "endpoint",
    [
        "https://nexus.corp.local",
        "http://nexus.corp.local:8080/repository",
        "https://192.168.1.5:8443/base",
        "https://[::1]:8443/base",
        "https://nexus.corp.local/",
    ],
)
def test_file_endpoint_valid(endpoint: str) -> None:
    assert store_issues(file_document(endpoint=endpoint)) == []


@pytest.mark.parametrize(
    "endpoint",
    [
        "nexus.corp.local",
        "ftp://nexus.corp.local",
        "http://",
        "http:///path",
        "http://user@nexus.corp.local",
        "http://user:pass@nexus.corp.local",
        "https://nexus.corp.local?x=1",
        "https://nexus.corp.local#frag",
        "https://nexus.corp.local:0",
        "https://nexus.corp.local:70000",
        "https://nexus.corp.local:abc",
        "https://nexus.corp.local:",
        " https://nexus.corp.local",
        "https://nexus corp.local",
        "https://nexus.corp.local/\x01",
    ],
)
def test_file_endpoint_invalid(endpoint: str) -> None:
    issues = store_issues(file_document(endpoint=endpoint))
    assert codes(issues) == ["store.endpoint_invalid"]
    assert issues[0].key == "endpoint"
    assert issues[0].params == {"value": endpoint}


@pytest.mark.parametrize("namespace", ["sbx", "corp/sbx", "sbx-images_1.0", "a"])
def test_namespace_valid(namespace: str) -> None:
    assert store_issues(oci_document(namespace=namespace)) == []
    assert store_issues(file_document(namespace=namespace)) == []


@pytest.mark.parametrize(
    "namespace",
    [
        "sbx name",
        " sbx",
        "sbx ",
        "sbx\n",
        "sbx/",
        "/sbx",
        "sbx//corp",
        "sbx/../corp",
        "..",
        "sbx\\corp",
        "sbx?x",
        "пространство",
    ],
)
def test_namespace_invalid(namespace: str) -> None:
    issues = store_issues(oci_document(namespace=namespace))
    assert codes(issues) == ["store.namespace_invalid"]
    assert issues[0].key == "namespace"
    assert issues[0].params == {"value": namespace}


@pytest.mark.parametrize(
    "path_prefix",
    [None, "", "/repository/sbx-templates", "/v2", "/a/b-c_d"],
)
def test_path_prefix_valid(path_prefix: str | None) -> None:
    assert store_issues(oci_document(path_prefix=path_prefix)) == []


@pytest.mark.parametrize(
    "path_prefix",
    [
        "repository/sbx",
        "/repository/../v2",
        "/repo..bar",
        "/repo name",
        "/repo\n",
        "/repo\x01",
        "/repo/",
        "/",
        "/repo?x=1",
        "/repo#frag",
        "/repo\\x",
        "/repo/./v2",
    ],
)
def test_path_prefix_invalid(path_prefix: str) -> None:
    issues = store_issues(oci_document(path_prefix=path_prefix))
    assert codes(issues) == ["store.path_prefix_invalid"]
    assert issues[0].key == "pathPrefix"
    assert issues[0].params == {"value": path_prefix}


@pytest.mark.parametrize("repository", ["templates", "sbx-images", "org/repo", "bucket_1.releases"])
def test_repository_valid(repository: str) -> None:
    assert store_issues(file_document(repository=repository)) == []


@pytest.mark.parametrize(
    "repository",
    [
        "",
        " ",
        "../repo",
        "repo/../x",
        "/repo",
        "repo/",
        "repo//x",
        "repo name",
        "repo\\x",
        "repo?x",
        "repo\n",
    ],
)
def test_repository_invalid(repository: str) -> None:
    issues = store_issues(file_document(repository=repository))
    assert codes(issues) == ["store.repository_invalid"]
    assert issues[0].key == "file.repository"
    assert issues[0].params == {"value": repository}
