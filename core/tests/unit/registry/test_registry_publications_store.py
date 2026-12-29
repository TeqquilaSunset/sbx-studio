"""Состояние публикаций `registry/publications.json`: запись, чтение, фильтры, устаревание."""

from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path

import pytest

from sbx_studio.library.models import Image
from sbx_studio.registry.publications import (
    PUBLICATIONS_FILE_NAME,
    Publication,
    PublicationStore,
    publication_is_stale,
    source_hash_for_image,
)
from sbx_studio.render.sources import hash_model
from sbx_studio.shared.problems import CodeError

FIXED = datetime(2026, 12, 18, 10, 0, 0, tzinfo=UTC)


def _publication(**overrides: object) -> Publication:
    data: dict[str, object] = {
        "library": "lib-aaaaaaaa",
        "store": "corp-nexus",
        "image": "dotnet10",
        "version": "1.0.0",
        "title": "Dotnet 10",
        "reference": "nexus.corp.local:8443/sbx/dotnet10:1.0.0",
        "digest": "sha256:" + "a" * 64,
        "size": 1462979072,
        "published_at": FIXED,
        "source_hash": "b" * 64,
    }
    data.update(overrides)
    return Publication.model_validate(data)


def test_missing_file_reads_empty(tmp_path: Path) -> None:
    data_dir = tmp_path / "data"
    store = PublicationStore(data_dir)

    assert store.directory == data_dir / "registry"
    assert store.path == data_dir / "registry" / PUBLICATIONS_FILE_NAME
    assert store.list_records() == []
    assert store.count_by_store() == {}
    assert store.remove_store("corp-nexus") == 0
    assert store.remove("dotnet10") == 0
    assert not store.path.exists()


def test_record_roundtrip_camelcase_and_iso(tmp_path: Path) -> None:
    data_dir = tmp_path / "data"
    store = PublicationStore(data_dir)
    publication = _publication()

    store.record(publication)

    raw = json.loads(store.path.read_text(encoding="utf-8"))
    assert raw == {
        "schema": 1,
        "publications": [
            {
                "library": "lib-aaaaaaaa",
                "store": "corp-nexus",
                "image": "dotnet10",
                "version": "1.0.0",
                "title": "Dotnet 10",
                "reference": "nexus.corp.local:8443/sbx/dotnet10:1.0.0",
                "digest": "sha256:" + "a" * 64,
                "size": 1462979072,
                "publishedAt": "2026-12-18T10:00:00.000Z",
                "sourceHash": "b" * 64,
            }
        ],
    }
    assert store.path.read_text(encoding="utf-8").endswith("\n")
    assert "source_hash" not in store.path.read_text(encoding="utf-8")
    assert "published_at" not in store.path.read_text(encoding="utf-8")
    assert publication.model_dump(mode="json", by_alias=True)["publishedAt"] == (
        "2026-12-18T10:00:00.000Z"
    )

    loaded = PublicationStore(data_dir).list_records()
    assert loaded == [publication]
    assert loaded[0].published_at == FIXED


def test_record_replaces_by_library_store_image_version(tmp_path: Path) -> None:
    store = PublicationStore(tmp_path)
    first = _publication()
    store.record(first)

    replacement = _publication(
        title="Dotnet 10 (переиздан)",
        reference="nexus.corp.local:8443/sbx/dotnet10:1.0.0-new",
        size=99,
        published_at=datetime(2026, 12, 18, 11, 0, 0, tzinfo=UTC),
    )
    store.record(replacement)
    assert store.list_records() == [replacement]

    other_store = _publication(store="backup-files")
    store.record(other_store)
    other_library = _publication(library="lib-bbbbbbbb")
    store.record(other_library)
    records = store.list_records()
    assert len(records) == 3
    assert {(item.library, item.store, item.image, item.version) for item in records} == {
        ("lib-aaaaaaaa", "corp-nexus", "dotnet10", "1.0.0"),
        ("lib-aaaaaaaa", "backup-files", "dotnet10", "1.0.0"),
        ("lib-bbbbbbbb", "corp-nexus", "dotnet10", "1.0.0"),
    }


def test_list_sorting_filters_and_count_by_store(tmp_path: Path) -> None:
    store = PublicationStore(tmp_path)
    later = _publication(
        image="zeta",
        version="1.0.0",
        store="files",
        published_at=datetime(2026, 12, 18, 12, 0, 0, tzinfo=UTC),
    )
    earlier_b = _publication(
        image="alpha",
        version="2.0.0",
        store="nexus",
        published_at=datetime(2026, 12, 18, 9, 0, 0, tzinfo=UTC),
    )
    earlier_a = _publication(
        image="alpha",
        version="1.0.0",
        store="nexus",
        published_at=datetime(2026, 12, 18, 9, 0, 0, tzinfo=UTC),
    )
    foreign = _publication(
        library="lib-bbbbbbbb",
        image="alpha",
        version="1.0.0",
        store="nexus",
        published_at=datetime(2026, 12, 18, 8, 0, 0, tzinfo=UTC),
    )
    for item in (later, earlier_b, earlier_a, foreign):
        store.record(item)

    ordered = store.list_records()
    assert [item.image for item in ordered] == ["alpha", "alpha", "alpha", "zeta"]
    assert ordered[0].library == "lib-bbbbbbbb"
    assert [item.version for item in ordered[1:3]] == ["1.0.0", "2.0.0"]
    assert store.list_records(image="alpha") == ordered[:3]
    assert store.list_records(store="files") == [later]
    assert store.list_records(image="alpha", store="nexus") == ordered[:3]
    assert store.list_records(library_id="lib-aaaaaaaa") == ordered[1:]
    assert store.count_by_store() == {"files": 1, "nexus": 3}
    assert store.count_by_store(library_id="lib-aaaaaaaa") == {"files": 1, "nexus": 2}


def test_default_library_scope_and_remove_store(tmp_path: Path) -> None:
    data_dir = tmp_path / "data"
    first = _publication(library="lib-aaaaaaaa", store="s1", image="one")
    second = _publication(library="lib-aaaaaaaa", store="s2", image="two")
    other = _publication(library="lib-bbbbbbbb", store="s1", image="three")
    base = PublicationStore(data_dir)
    for item in (first, second, other):
        base.record(item)

    scoped = PublicationStore(data_dir, library_id="lib-aaaaaaaa")
    assert scoped.list_records() == sorted([first, second], key=lambda item: item.image)
    assert scoped.count_by_store() == {"s1": 1, "s2": 1}
    assert scoped.list_records(library_id="lib-bbbbbbbb") == [other]
    assert scoped.remove_store("s1") == 1
    assert base.list_records(store="s1") == [other]
    assert base.list_records(library_id="lib-aaaaaaaa", store="s1") == []
    assert base.list_records(library_id="lib-bbbbbbbb") == [other]
    assert base.remove_store("s1", library_id="lib-bbbbbbbb") == 1
    assert base.list_records() == [second]


def test_remove_by_image_version_and_store(tmp_path: Path) -> None:
    data_dir = tmp_path / "data"
    store = PublicationStore(data_dir)
    records = [
        _publication(image="app", version="1.0.0", store="s1"),
        _publication(image="app", version="2.0.0", store="s1"),
        _publication(image="app", version="1.0.0", store="s2"),
        _publication(image="other", version="1.0.0", store="s1"),
    ]
    for item in records:
        store.record(item)

    assert store.remove("app", version="1.0.0") == 2
    remaining = PublicationStore(data_dir).list_records()
    assert {(item.image, item.version, item.store) for item in remaining} == {
        ("app", "2.0.0", "s1"),
        ("other", "1.0.0", "s1"),
    }
    assert store.remove("app", store="s1") == 1
    assert store.remove("missing") == 0
    assert store.remove("other", version="1.0.0", store="s1", library_id="lib-bbbbbbbb") == 0
    assert store.remove("other", library_id="lib-aaaaaaaa") == 1
    assert store.list_records() == []


def test_source_hash_and_staleness(tmp_path: Path) -> None:
    image = Image.model_validate(
        {
            "schema": 1,
            "title": "Dotnet 10",
            "version": "1.0.0",
            "agent": {"kind": "shell"},
        }
    )
    current_hash = source_hash_for_image(image)
    assert current_hash == hash_model(image)
    publication = _publication(source_hash=current_hash)
    store = PublicationStore(tmp_path)

    assert publication_is_stale(publication, current_hash) is False
    assert store.is_stale(publication, current_hash) is False
    assert publication.is_stale(current_hash) is False

    changed = image.model_copy(update={"title": "Dotnet 11"})
    new_hash = source_hash_for_image(changed)
    assert new_hash != current_hash
    assert publication_is_stale(publication, new_hash) is True
    assert store.is_stale(publication, new_hash) is True
    assert publication.is_stale(new_hash) is True


@pytest.mark.parametrize(
    "payload",
    [
        "{ not json",
        "[1, 2]\n",
        json.dumps({"schema": 2, "publications": []}),
        json.dumps({"schema": 1, "publications": [{"image": "only"}]}),
    ],
)
def test_corrupt_file_raises_coded_error_and_keeps_copy(tmp_path: Path, payload: str) -> None:
    store = PublicationStore(tmp_path)
    store.path.parent.mkdir(parents=True)
    store.path.write_text(payload, encoding="utf-8")

    with pytest.raises(CodeError) as caught:
        store.list_records()

    body = caught.value.body
    assert body.code == "store.storage_corrupt"
    assert body.params == {"file": PUBLICATIONS_FILE_NAME, "kind": "publications"}
    assert body.hints == ["store.hint.storage_corrupt"]
    backups = list(store.path.parent.glob(f"{PUBLICATIONS_FILE_NAME}.corrupt-*"))
    assert len(backups) == 1
    assert backups[0].read_text(encoding="utf-8") == payload
    assert store.path.exists()

    publication = _publication()
    store.path.write_text(
        json.dumps(
            {"schema": 1, "publications": [publication.model_dump(mode="json", by_alias=True)]}
        ),
        encoding="utf-8",
    )
    assert store.list_records() == [publication]


def test_reads_bare_list_as_tolerant_input(tmp_path: Path) -> None:
    store = PublicationStore(tmp_path)
    publication = _publication()
    store.path.parent.mkdir(parents=True)
    store.path.write_text(
        json.dumps([publication.model_dump(mode="json", by_alias=True)]),
        encoding="utf-8",
    )
    assert store.list_records() == [publication]


def test_concurrent_record_keeps_all_and_valid_file(tmp_path: Path) -> None:
    data_dir = tmp_path / "data"
    store = PublicationStore(data_dir)
    publications = [
        _publication(
            library="lib-aaaaaaaa",
            store=f"store-{index % 3}",
            image=f"image-{index}",
            version="1.0.0",
            published_at=datetime(2026, 12, 18, 10, index % 60, 0, tzinfo=UTC),
        )
        for index in range(40)
    ]

    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(store.record, publications))

    loaded = PublicationStore(data_dir).list_records()
    assert len(loaded) == len(publications)
    assert {item.image for item in loaded} == {item.image for item in publications}
    raw = json.loads(store.path.read_text(encoding="utf-8"))
    assert raw["schema"] == 1
    assert len(raw["publications"]) == len(publications)
    assert store.count_by_store() == {"store-0": 14, "store-1": 13, "store-2": 13}


def test_publication_schema_has_no_secret_fields(tmp_path: Path) -> None:
    names = {name.lower() for name in Publication.model_fields}
    assert not ({"secret", "key", "password", "token", "value"} & names)
    marker = "secret-value-MARKER-1234567890abcdef"
    store = PublicationStore(tmp_path)
    store.record(_publication(reference="nexus.corp.local:8443/sbx/dotnet10:1.0.0"))
    assert marker not in store.path.read_text(encoding="utf-8")
