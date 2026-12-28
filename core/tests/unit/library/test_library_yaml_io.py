"""Юнит-тесты yaml_io: атомарная запись, история версий, unsupported-конструкции."""

from __future__ import annotations

import logging
from pathlib import Path, PurePosixPath

import pytest

from sbx_studio.library.yaml_io import (
    HISTORY_LIMIT,
    YamlDecodeError,
    YamlFormatting,
    YamlReadError,
    dump_bytes,
    formatting_from_bytes,
    has_mixed_newlines,
    load_bytes,
    load_file,
    merge_map,
    new_map,
    round_trip_equal,
    save_document,
    to_plain,
)

BASE_DOC = "# группа\nschema: 1\ntitle: Тест\nhosts:\n  - alpha.example.com\n".encode()


def test_round_trip_equal_tolerates_only_missing_final_newline() -> None:
    assert round_trip_equal(BASE_DOC, BASE_DOC)
    # Файл без перевода строки в конце — тот же исходник, запись добавит перевод.
    assert round_trip_equal(BASE_DOC, BASE_DOC.rstrip(b"\n"))
    assert round_trip_equal(BASE_DOC.rstrip(b"\n"), BASE_DOC.rstrip(b"\n"))
    # Иное расхождение — не круг.
    assert not round_trip_equal(BASE_DOC, BASE_DOC.replace(b"alpha", b"beta"))
    assert not round_trip_equal(BASE_DOC, BASE_DOC.replace(b"  - alpha", b"- alpha"))


def test_load_and_dump_round_trip(tmp_path: Path) -> None:
    path = tmp_path / "doc.yaml"
    path.write_bytes(BASE_DOC)
    node, formatting = load_file(path)
    assert node["schema"] == 1
    assert dump_bytes(node, formatting) == BASE_DOC


def test_save_document_is_atomic_and_skips_unchanged(tmp_path: Path) -> None:
    path = tmp_path / "doc.yaml"
    path.write_bytes(BASE_DOC)
    node, formatting = load_file(path)
    data = to_plain(node)
    assert isinstance(data, dict)
    assert save_document(tmp_path, PurePosixPath("doc.yaml"), node, formatting) is False
    data["title"] = "Другой"
    merge_map(node, data)
    assert save_document(tmp_path, PurePosixPath("doc.yaml"), node, formatting) is True
    assert path.read_bytes() == BASE_DOC.replace("Тест".encode(), "Другой".encode())


def test_history_keeps_last_five_versions(tmp_path: Path) -> None:
    (tmp_path / "groups").mkdir()
    path = tmp_path / "groups" / "opencode.yaml"
    path.write_bytes(BASE_DOC)
    relative = PurePosixPath("groups/opencode.yaml")
    history = tmp_path / ".studio" / "history" / "groups"
    for step in range(1, 8):
        node, formatting = load_file(path)
        data = to_plain(node)
        assert isinstance(data, dict)
        data["title"] = f"Версия {step}"
        merge_map(node, data)
        save_document(tmp_path, relative, node, formatting)
        history_current = history / "opencode.yaml.1"
        # В истории — версия до правки: для первого шага это исходный файл.
        previous = (
            BASE_DOC
            if step == 1
            else BASE_DOC.replace("Тест".encode(), f"Версия {step - 1}".encode())
        )
        assert history_current.read_bytes() == previous
    names = sorted(item.name for item in history.iterdir())
    assert names == [f"opencode.yaml.{number}" for number in range(1, HISTORY_LIMIT + 1)]
    # После семи правок: .1 — версия до последней (6), .2 — ещё на шаг старше (5).
    assert (history / "opencode.yaml.2").read_bytes() == BASE_DOC.replace(
        "Тест".encode(), "Версия 5".encode()
    )


def test_save_document_copies_formatting_of_source(tmp_path: Path) -> None:
    (tmp_path / "groups").mkdir()
    raw = BASE_DOC.replace(b"\n", b"\r\n")
    path = tmp_path / "groups" / "crlf.yaml"
    path.write_bytes(raw)
    node, formatting = load_file(path)
    data = to_plain(node)
    assert isinstance(data, dict)
    data["title"] = "CRLF сохранён"
    merge_map(node, data)
    save_document(tmp_path, PurePosixPath("groups/crlf.yaml"), node, formatting)
    assert path.read_bytes() == raw.replace("Тест".encode(), "CRLF сохранён".encode())


def test_syntax_error_reports_line_and_column(tmp_path: Path) -> None:
    path = tmp_path / "broken.yaml"
    path.write_bytes(b"schema: 1\n  bad: [\n")
    with pytest.raises(YamlReadError) as caught:
        load_file(path)
    assert caught.value.line == 2
    assert caught.value.column is not None and caught.value.column >= 3


def test_empty_document_is_read_error(tmp_path: Path) -> None:
    path = tmp_path / "empty.yaml"
    path.write_bytes("# только комментарий\n".encode())
    with pytest.raises(YamlReadError):
        load_file(path)


def test_scalar_document_is_read_error(tmp_path: Path) -> None:
    path = tmp_path / "scalar.yaml"
    path.write_bytes("просто строка\n".encode())
    with pytest.raises(YamlReadError):
        load_file(path)


def test_formatting_detection_bom_crlf_explicit_start() -> None:
    raw = b"\xef\xbb\xbf---\r\nschema: 1\r\ntitle: x\r\n"
    formatting = formatting_from_bytes(raw)
    assert formatting == YamlFormatting(
        newline="\r\n",
        has_bom=True,
        explicit_start=True,
        keep_document_end=False,
        seq_indent=2,
        map_indent=2,
        indentless_seq=False,
    )
    node, _ = load_bytes(raw)
    assert dump_bytes(node, formatting) == raw


def test_formatting_detection_indentless_style() -> None:
    raw = b"hosts:\n- a\n- b\nschema: 1\n"
    formatting = formatting_from_bytes(raw)
    assert formatting.indentless_seq is True
    node, _ = load_bytes(raw)
    assert dump_bytes(node, formatting) == raw


def test_formatting_detection_indent_4() -> None:
    raw = b"agent:\n    kind: opencode\nnetwork:\n    groups:\n        - opencode\n"
    formatting = formatting_from_bytes(raw)
    assert formatting.map_indent == 4
    assert formatting.seq_indent == 4
    node, _ = load_bytes(raw)
    assert dump_bytes(node, formatting) == raw


def test_mixed_newlines_detected() -> None:
    assert has_mixed_newlines(b"a: 1\r\nb: 2\n")
    assert has_mixed_newlines(b"a: 1\nb: 2\r")
    assert not has_mixed_newlines(b"a: 1\r\nb: 2\r\n")
    assert not has_mixed_newlines(b"a: 1\nb: 2\n")


def test_document_end_marker_is_stripped_unless_in_source() -> None:
    node = new_map({"schema": 1})
    # keep chomping заставляет эмиттер добавить маркер конца документа.
    seq = load_bytes(b"list:\n  - |+\n    x\n\n")[0]
    node["list"] = seq["list"]
    data = dump_bytes(node, YamlFormatting())
    assert data.endswith(b"\n")
    assert b"..." not in data


def test_new_map_drops_none_and_quotes_numeric_strings() -> None:
    node = new_map({"schema": 1, "title": "1.0", "env": {"A": "1", "B": "текст"}, "skip": None})
    data = dump_bytes(node, YamlFormatting())
    assert b"skip" not in data
    assert b"title: '1.0'" in data
    assert b"A: '1'" in data
    assert "B: текст".encode() in data


def test_merge_map_updates_nested_and_removes_keys() -> None:
    node, _ = load_bytes(BASE_DOC)
    merge_map(
        node,
        {
            "title": "Новый",
            "schema": 1,
            "hosts": ["alpha.example.com", "beta.example.com"],
            "probe": None,
        },
    )
    assert to_plain(node) == {
        "schema": 1,
        "title": "Новый",
        "hosts": ["alpha.example.com", "beta.example.com"],
    }


def test_merge_map_keeps_list_comments() -> None:
    raw = "# группа\nschema: 1\nhosts:\n  # первый\n  - alpha.example.com\n".encode()
    node, formatting = load_bytes(raw)
    merge_map(node, {"schema": 1, "hosts": ["alpha.example.com"]})
    assert dump_bytes(node, formatting) == raw


def test_merge_map_preserves_quote_style_of_changed_string() -> None:
    raw = 'schema: 1\ntitle: "Старое"\n'.encode()
    node, formatting = load_bytes(raw)
    merge_map(node, {"schema": 1, "title": "Новое"})
    assert dump_bytes(node, formatting) == 'schema: 1\ntitle: "Новое"\n'.encode()


def test_merge_map_rebuilds_list_of_different_length() -> None:
    raw = b"schema: 1\nhosts:\n  - a\n  - b\n"
    node, formatting = load_bytes(raw)
    merge_map(node, {"schema": 1, "hosts": ["a", "b", "c"]})
    assert dump_bytes(node, formatting) == b"schema: 1\nhosts:\n  - a\n  - b\n  - c\n"


# --- Файл вне UTF-8: одна ошибка чтения, а не падение (10.7.3) ---


def test_load_bytes_rejects_non_utf8() -> None:
    raw = "schema: 1\ntitle: Образ\n".encode("cp1251")
    with pytest.raises(YamlDecodeError) as caught:
        load_bytes(raw)
    assert isinstance(caught.value, YamlReadError)  # потребители ловят один вид ошибки
    assert "UTF-8" in caught.value.message


def test_load_file_rejects_non_utf8(tmp_path: Path) -> None:
    path = tmp_path / "doc.yaml"
    path.write_bytes("title: Образ\n".encode("cp1251"))
    with pytest.raises(YamlDecodeError):
        load_file(path)


def test_save_document_writes_history_only_after_successful_write(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "groups").mkdir()
    path = tmp_path / "groups" / "opencode.yaml"
    path.write_bytes(BASE_DOC)
    relative = PurePosixPath("groups/opencode.yaml")
    node, formatting = load_file(path)
    data = to_plain(node)
    assert isinstance(data, dict)
    data["title"] = "Другой"
    merge_map(node, data)
    history = tmp_path / ".studio" / "history" / "groups" / "opencode.yaml.1"

    def failing_write(path: Path, data: bytes) -> None:
        raise PermissionError(13, "Access is denied")

    monkeypatch.setattr("sbx_studio.library.yaml_io.atomic_write_bytes", failing_write)
    with pytest.raises(PermissionError):
        save_document(tmp_path, relative, node, formatting)
    assert not history.exists()  # падение записи не оставило «предыдущую» версию
    monkeypatch.undo()
    assert save_document(tmp_path, relative, node, formatting) is True
    assert path.read_bytes() == BASE_DOC.replace("Тест".encode(), "Другой".encode())
    assert history.read_bytes() == BASE_DOC  # прежняя версия попала в историю после записи


def test_save_document_history_failure_is_logged_and_document_saved(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    (tmp_path / "groups").mkdir()
    path = tmp_path / "groups" / "opencode.yaml"
    path.write_bytes(BASE_DOC)
    relative = PurePosixPath("groups/opencode.yaml")
    node, formatting = load_file(path)
    data = to_plain(node)
    assert isinstance(data, dict)
    data["title"] = "Другой"
    merge_map(node, data)

    def failing_history(*args: object, **kwargs: object) -> None:
        raise PermissionError(13, "Access is denied")

    monkeypatch.setattr("sbx_studio.library.yaml_io.save_history", failing_history)
    with caplog.at_level(logging.WARNING, logger="sbx_studio.library.yaml_io"):
        assert save_document(tmp_path, relative, node, formatting) is True

    assert path.read_bytes() == BASE_DOC.replace("Тест".encode(), "Другой".encode())
    assert any(
        "history write failed for groups/opencode.yaml" in record.getMessage()
        for record in caplog.records
    )
