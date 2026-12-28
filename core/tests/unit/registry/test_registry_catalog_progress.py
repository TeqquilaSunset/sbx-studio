"""Ход чтения каталога хранилища: событие не чаще 4 раз в секунду (T-3.13.19)."""

from __future__ import annotations

from typing import Any

from sbx_studio.registry.operations import (
    CATALOG_PROGRESS_INTERVAL_S,
    TOPIC_CATALOG_PROGRESS,
    _CatalogProgress,
)


def test_catalog_progress_publishes_at_most_four_events_per_second() -> None:
    events: list[tuple[str, dict[str, Any]]] = []
    clock = {"now": 0.0}
    progress = _CatalogProgress(
        lambda topic, data: events.append((topic, dict(data))),
        "corp",
        clock=lambda: clock["now"],
    )
    for step in range(1, 21):
        clock["now"] = step * 0.05
        progress(step, 20)

    assert len(events) == 4
    assert [data["repositories"] for _, data in events] == [1, 6, 11, 16]
    assert all(topic == TOPIC_CATALOG_PROGRESS for topic, _ in events)
    assert all(data["store"] == "corp" and data["total"] == 20 for _, data in events)
    assert CATALOG_PROGRESS_INTERVAL_S == 0.25


def test_catalog_progress_publishes_unknown_total_as_none() -> None:
    events: list[tuple[str, dict[str, Any]]] = []
    progress = _CatalogProgress(
        lambda topic, data: events.append((topic, dict(data))),
        "corp",
    )

    progress(2, None)

    assert events == [
        (
            TOPIC_CATALOG_PROGRESS,
            {"store": "corp", "repositories": 2, "total": None},
        )
    ]


def test_catalog_progress_without_publish_does_nothing() -> None:
    progress = _CatalogProgress(None, "corp")
    progress(1, 2)
