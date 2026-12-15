"""Демо-библиотека `fixtures/demo-library` (10.12): состав, проверка, копия, регистрация.

Сами данные проходят собственную проверку библиотеки, кроме намеренно
сломанного образа `broken-demo` — он отчитывается ровно об ожидаемых проблемах.
Копия в каталог данных идемпотентна: правки пользователя демо не перезаписывает.
"""

from __future__ import annotations

import re
from collections import Counter
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from sbx_studio.app.demo import (
    DEMO_LIBRARY_ID,
    DEMO_LIBRARY_NAME,
    attach_demo_library,
    copy_demo_library,
    demo_library_source,
    ensure_demo_library,
)
from sbx_studio.library.service import Library, LibraryService
from sbx_studio.library.validate import validate_library
from sbx_studio.shared.problems import Issue
from sbx_studio.store.settings import SettingsStore

DEMO_ROOT = Path(str(demo_library_source()))

EXPECTED_BROKEN_ISSUES = {
    ("images/broken-demo.yaml", "network.groups[0]", "group.not_found"),
    ("images/broken-demo.yaml", "network.allow[0]", "host.scheme"),
}


def _issue_mark(issue: Issue) -> tuple[str, str, str]:
    return (issue.file or "", issue.key or "", issue.code)


def test_demo_library_source_exists() -> None:
    """Источник демо-данных находится и из рабочего дерева, и из ресурсов пакета."""
    assert (DEMO_ROOT / "library.yaml").is_file()
    assert (DEMO_ROOT / "certs" / "demo-ca.pem").is_file()


def test_demo_library_passes_own_validation_except_marked_image() -> None:
    """Проверка отчитывается ровно об ожидаемых проблемах сломанного образа."""
    result = validate_library(DEMO_ROOT)
    assert {_issue_mark(issue) for issue in result.issues} == EXPECTED_BROKEN_ISSUES
    # Ни ошибок, ни предупреждений, кроме двух намеренных — в демо-данных нет.
    assert len(result.issues) == len(EXPECTED_BROKEN_ISSUES)


def test_demo_document_ids_match_strict_pattern() -> None:
    """Имя файла без расширения — идентификатор: буквы, цифры, дефисы (2-41).

    Ограничение ревью библиотеки: файлы с другим именем список не показывает,
    а чтение и запись дают `<вид>.name_invalid` — демо-данные обязаны проходить.
    """
    pattern = re.compile(r"^[a-zA-Z0-9-]{2,41}$")
    for directory in ("groups", "images", "providers"):
        for path in sorted((DEMO_ROOT / directory).glob("*.yaml")):
            assert pattern.fullmatch(path.stem), f"{path} violates the id pattern"
    certificate = (DEMO_ROOT / "certs" / "demo-ca.pem").stem
    assert pattern.fullmatch(certificate)


def test_demo_library_composition() -> None:
    """Состав: группы с разными видами записей, провайдеры с ключами-ссылками, образы."""
    library = Library("lib-demo", DEMO_LIBRARY_NAME, DEMO_ROOT)
    groups = {item.id for item in library.list_documents("group")}
    images = {item.id for item in library.list_documents("image")}
    providers = {item.id for item in library.list_documents("provider")}
    assert groups == {"opencode", "git-hostings", "pypi", "demo-cloud"}
    assert images == {
        "demo-agent-tools",
        "demo-shell",
        "demo-provider-cert",
        "broken-demo",
        "demo-asset-fail",
    }
    assert providers == {"demo-cloud", "demo-local"}

    # Разные виды записей хостов: точный домен, *, **, порт, IPv4, CIDR, IPv6.
    entries = [host for name in groups for host in library.read_document("group", name).model.hosts]
    kinds = Counter(
        "**" if entry.startswith("**.") else "*" if entry.startswith("*.") else "plain"
        for entry in entries
    )
    assert kinds["**"] >= 1
    assert kinds["*"] >= 2
    assert kinds["plain"] >= 4
    assert any(":" in entry and not entry.startswith("[") for entry in entries)
    assert any(entry.startswith("[") for entry in entries)
    assert any("/" in entry for entry in entries)

    # Ключи провайдеров — только ссылки (credentialRef): значений в файлах нет.
    cloud = library.read_document("provider", "demo-cloud").model
    assert cloud.auth.secret is not None
    assert cloud.auth.secret.env == "DEMO_CLOUD_API_KEY"
    assert cloud.auth.secret.host is None
    for path in (DEMO_ROOT / "providers").glob("*.yaml"):
        text = path.read_text(encoding="utf-8").lower()
        assert "apikey" not in text and "bearer" not in text

    # Группа с комментарием есть (сценарий 9.3.1: правка формы хранит комментарий).
    assert library.read_document("group", "opencode").model.comment is not None


def test_copy_demo_library_is_idempotent(tmp_path: Path) -> None:
    """Повторная копия ничего не перезаписывает: правки пользователя остаются."""
    assert copy_demo_library(tmp_path) is True
    assert (tmp_path / "library.yaml").is_file()
    manifest = tmp_path / "library.yaml"
    user_edit = "# user edit\n" + manifest.read_text(encoding="utf-8")
    manifest.write_text(user_edit, encoding="utf-8")

    assert copy_demo_library(tmp_path) is False
    assert manifest.read_text(encoding="utf-8") == user_edit


def test_ensure_demo_library_registers_and_survives_restart(tmp_path: Path) -> None:
    """Регистрация: демо-библиотека в списке и текущая; повторный старт — без дубля."""
    settings = SettingsStore(tmp_path / "settings.json")
    root = ensure_demo_library(settings, tmp_path / "data")
    assert root == tmp_path / "data" / "demo-library"
    assert (root / "library.yaml").is_file()
    data = settings.data
    assert [item.id for item in data.libraries] == [DEMO_LIBRARY_ID]
    assert data.current_library == DEMO_LIBRARY_ID
    assert data.libraries[0].name == DEMO_LIBRARY_NAME

    # Второй запуск: копия не повторяется, дубля в списке нет, текущая та же.
    assert ensure_demo_library(settings, tmp_path / "data") == root
    assert [item.id for item in settings.data.libraries] == [DEMO_LIBRARY_ID]
    assert settings.data.current_library == DEMO_LIBRARY_ID


def test_attach_demo_library_keeps_user_current(tmp_path: Path) -> None:
    """Своего «текущая» демо не переключает; по пути не дублируется."""
    settings = SettingsStore(tmp_path / "settings.json")
    own = LibraryService(settings).create_library(tmp_path / "own", name="Своя")
    assert settings.data.current_library == own.id

    demo_root = tmp_path / "data" / "demo-library"
    assert attach_demo_library(settings, demo_root) is True
    assert settings.data.current_library == own.id  # выбор пользователя не тронут
    assert len(settings.data.libraries) == 2

    assert attach_demo_library(settings, demo_root) is False
    assert len(settings.data.libraries) == 2


def test_demo_certificate_is_parseable_long_lived_and_keyless() -> None:
    """Сертификат демо читается, живёт дольше десяти лет, приватного ключа нет."""
    x509 = pytest.importorskip("cryptography.x509")

    pem = (DEMO_ROOT / "certs" / "demo-ca.pem").read_bytes()
    assert b"BEGIN CERTIFICATE" in pem
    assert b"PRIVATE KEY" not in pem  # приватный ключ не попадает в репозиторий
    certificate = x509.load_pem_x509_certificate(pem)
    common_name = certificate.subject.get_attributes_for_oid(x509.NameOID.COMMON_NAME)
    assert common_name[0].value == "sbx-studio Demo CA"
    assert certificate.not_valid_after_utc - datetime.now(tz=UTC) > timedelta(days=3650)


def test_copy_demo_library_repairs_partial_copy(tmp_path: Path) -> None:
    """Прерванная копия дописывается; существующие файлы не перезаписываются."""
    assert copy_demo_library(tmp_path) is True
    lost = tmp_path / "images" / "demo-shell.yaml"
    lost.unlink()
    manifest = tmp_path / "library.yaml"
    manifest.write_text("# user edit\n" + manifest.read_text(encoding="utf-8"), "utf-8")

    assert copy_demo_library(tmp_path) is True  # дописан один файл
    assert lost.is_file()
    assert manifest.read_text(encoding="utf-8").startswith("# user edit\n")
    assert copy_demo_library(tmp_path) is False  # дальше копия полная


def test_copy_demo_library_restores_manifest_without_overwriting(tmp_path: Path) -> None:
    """Удалённый манифест восстанавливается, правки пользователя — нет."""
    assert copy_demo_library(tmp_path) is True
    group = tmp_path / "groups" / "pypi.yaml"
    group.write_text("# user edit\n" + group.read_text(encoding="utf-8"), "utf-8")
    (tmp_path / "library.yaml").unlink()

    assert copy_demo_library(tmp_path) is True
    assert (tmp_path / "library.yaml").is_file()
    assert group.read_text(encoding="utf-8").startswith("# user edit\n")
