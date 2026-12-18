"""Автотест с маркером ключа реестра в службе хранилищ (FR-REG-02, FR-SEC-09, NFR-SEC-07).

Значение передаётся в ``sbx secret set --registry`` только стандартным вводом;
поддельный sbx повторяет его в оба канала (худший случай). После сохранения
хранилища и при ошибке CLI маркера нет в файлах библиотеки, истории, журнале
ядра, тексте ошибки и параметрах.
"""

from __future__ import annotations

import json
import logging
import sys
from pathlib import Path
from typing import Any

import pytest

from sbx_studio.library.service import LibraryService
from sbx_studio.platform.credentials import registry_password_key
from sbx_studio.platform.processes import ProcessRunner
from sbx_studio.registry.stores import StoreService
from sbx_studio.sbx.client import SbxClient
from sbx_studio.sbx.commands.secrets import RegistrySecretSpec, set_registry_secret_args
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

REPO_ROOT = Path(__file__).resolve().parents[3]
FAKE_SCRIPT = REPO_ROOT / "tools" / "fake_sbx.py"
MARKER = "registry-secret-MARKER-security-9876543210abcdef"
SPEC = RegistrySecretSpec(
    registry="nexus.corp.local:8443",
    username="sbx-deploy",
    force=False,
)
HOST = "nexus.corp.local:8443"


def _write_record(directory: Path, name: str, *, exit_code: int = 0) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    (directory / f"{name}.json").write_text(
        json.dumps(
            {
                "tool": "sbx",
                "version": "v0.56.0",
                "args": set_registry_secret_args(SPEC),
                "exitCode": exit_code,
                "durationMs": 10,
                "stdout": "",
                "stderr": "",
                "recordedAt": "2026-12-14T16:00:00Z",
                "redactions": [],
            }
        ),
        encoding="utf-8",
    )


class _FakeCredentials:
    """Хранилище ОС в памяти: запоминает вызовы и хранит значение по ключу."""

    def __init__(self) -> None:
        self.data: dict[str, str] = {}

    def available(self) -> bool:
        return True

    def get(self, key: str) -> str | None:
        return self.data.get(key)

    def set(self, key: str, value: str) -> None:
        self.data[key] = value

    def delete(self, key: str) -> None:
        self.data.pop(key, None)


def _oci_document() -> dict[str, Any]:
    return {
        "schema": 1,
        "title": "Corp Nexus",
        "kind": "oci",
        "endpoint": HOST,
        "namespace": "sbx",
        "auth": {"method": "credentials", "username": "sbx-deploy"},
    }


def _service(
    tmp_path: Path,
    *,
    records: Path,
    scrubber: SecretScrubber,
) -> tuple[StoreService, Any, _FakeCredentials]:
    credentials = _FakeCredentials()
    runner = ProcessRunner(scrubber=scrubber)
    client = SbxClient(
        runner=runner,
        executable=[sys.executable, str(FAKE_SCRIPT)],
        env_extra={
            "FAKE_SBX_ECHO_STDIN": "1",
            "FAKE_SBX_FIXTURES": str(records),
        },
    )
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    library.create_library(tmp_path / "lib", "Тест")
    service = StoreService(
        library,
        credentials=credentials,
        secrets_provider=lambda: client,
        scrubber=scrubber,
    )
    return service, library, credentials


def _assert_marker_absent_in_tree(root: Path) -> None:
    for path in root.rglob("*"):
        if path.is_file():
            content = path.read_text(encoding="utf-8", errors="replace")
            assert MARKER not in content, path


def test_marker_absent_from_library_files_history_and_journal(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    records = tmp_path / "records"
    _write_record(records, "secret-set-registry")
    scrubber = SecretScrubber()
    service, library, credentials = _service(tmp_path, records=records, scrubber=scrubber)

    with caplog.at_level(logging.INFO, logger="sbx_studio.sbx.cmd"):
        saved = service.write_store("corp", _oci_document(), None, secret=MARKER)

    assert scrubber.contains_registered(MARKER) is False
    assert MARKER not in saved.document_json().__repr__()
    assert credentials.data == {registry_password_key("corp"): MARKER}
    _assert_marker_absent_in_tree(library.current().root)
    _assert_marker_absent_in_tree(tmp_path)
    messages = [record.getMessage() for record in caplog.records]
    assert messages, "core journal must record the call"
    assert all(MARKER not in message for message in messages)


def test_marker_absent_from_error_and_files_when_sbx_fails(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    records = tmp_path / "records"
    _write_record(records, "secret-set-registry-fail", exit_code=1)
    scrubber = SecretScrubber()
    service, library, credentials = _service(tmp_path, records=records, scrubber=scrubber)

    with (
        caplog.at_level(logging.INFO, logger="sbx_studio.sbx.cmd"),
        pytest.raises(CodeError) as caught,
    ):
        service.write_store("corp", _oci_document(), None, secret=MARKER)

    body = caught.value.body
    assert body.code == "store.credential_failed"
    assert body.output == ""
    assert MARKER not in body.model_dump_json()
    assert MARKER not in str(caught.value)
    assert body.hints == ["store.hint.credential_failed"]
    assert scrubber.contains_registered(MARKER) is False
    assert credentials.data == {}
    _assert_marker_absent_in_tree(library.current().root)
    _assert_marker_absent_in_tree(tmp_path)
    messages = [record.getMessage() for record in caplog.records]
    assert messages, "core journal must record the call"
    assert all(MARKER not in message for message in messages)
    assert service.list_stores() == []
