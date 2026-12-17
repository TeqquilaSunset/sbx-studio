"""Выявление возможностей установленной версии CLI (10.5.4, T-1.3.3).

При старте выполняется ``sbx version --json`` (CH-19: работает и при несовпадении
версий клиента и демона). Возможности берутся сначала из таблицы 7.6 по версии;
записи нет — пробы справки, результат кешируется в данных приложения по
``client.version``; при следующем старте запись таблицы по-прежнему первична.
Предупреждения: ``sbx.version_unverified`` (версия вне проверенного диапазона,
FR-GEN-12) и ``sbx.version_mismatch`` (клиент и демон разных версий — операции
с демоном не выполнять до обновления, CH-19).
"""

from __future__ import annotations

import json
import logging
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path

from sbx_studio.platform.processes import ProcessResult, ProcessRunner
from sbx_studio.sbx.capability_table import (
    PROBES,
    VERIFIED_MAX,
    VERIFIED_MIN,
    CapabilityProbe,
    has_flag,
    is_verified,
    table_capabilities,
)
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import VersionInfo
from sbx_studio.shared.models import format_utc, utcnow
from sbx_studio.shared.text import Localized
from sbx_studio.store.atomic import atomic_write_bytes, to_json_bytes

logger = logging.getLogger("sbx_studio.sbx.capabilities")

#: Проба справки: аргументы команды -> исход процесса (инъекция для тестов).
HelpProbe = Callable[[Sequence[str]], ProcessResult]

#: Таймаут одной пробы справки: пробы идут серией, каждая должна быть короткой.
PROBE_TIMEOUT_S = 3.0
#: Общий бюджет серии проб: после его исчерпания остальные возможности недоступны.
PROBE_BUDGET_S = 20.0


def _verified_range() -> str:
    """Диапазон строкой — из границ таблицы, чтобы предупреждение не расходилось с ней."""
    low, high = VERIFIED_MIN, VERIFIED_MAX
    return f"{low[0]}.{low[1]}.{low[2]}-{high[0]}.{high[1]}.{high[2]}"


def make_help_probe(runner: ProcessRunner, executable: Sequence[str]) -> HelpProbe:
    """Стандартная проба: запуск ``<префикс> <аргументы>`` настоящим ProcessRunner."""

    def probe(args: Sequence[str]) -> ProcessResult:
        return runner.run([*executable, *args], stdin=b"", timeout=PROBE_TIMEOUT_S)

    return probe


@dataclass(frozen=True)
class CapabilitySnapshot:
    """Итог выявления: версии, возможности, источник данных и предупреждения."""

    version: VersionInfo
    capabilities: dict[str, bool]
    checked_via: str  # "table" | "help" | "cache"
    warnings: list[Localized] = field(default_factory=list)
    cached_from: Path | None = None

    @property
    def client_version(self) -> str:
        return self.version.client.version

    @property
    def daemon_ready(self) -> bool:
        """Демон готов на момент выявления; свежее состояние даёт ``Capabilities.daemon_ready``."""
        return (
            self.version.server.state == "running"
            and self.version.server.version == self.version.client.version
        )

    def has(self, key: str) -> bool:
        return self.capabilities.get(key, False)


class Capabilities:
    """Определяет возможности установленного sbx; результат кешируется по версии."""

    def __init__(
        self,
        *,
        client: SbxApi,
        probe: HelpProbe | None = None,
        cache_dir: Path | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._client = client
        self._probe = probe
        self._cache_dir = cache_dir
        self._clock = clock
        self._snapshot: CapabilitySnapshot | None = None

    def discover(self, *, force: bool = False) -> CapabilitySnapshot:
        """Выполняет ``version --json``, определяет возможности и предупреждения.

        Порядок источников (10.5.4): таблица по версии; записи нет — кеш; кеша
        нет — пробы справки. Повторный вызов возвращает снимок из памяти,
        если версия не менялась.
        """
        if self._snapshot is not None and not force:
            return self._snapshot

        version = self._client.version()
        warnings: list[Localized] = []
        client_version = version.client.version
        server_version = version.server.version

        if server_version and client_version and server_version != client_version:
            warnings.append(
                Localized(
                    code="sbx.version_mismatch",
                    params={"client": client_version, "server": server_version},
                )
            )
            logger.warning(
                "client %s and daemon %s versions differ", client_version, server_version
            )
        if not is_verified(client_version):
            warnings.append(
                Localized(
                    code="sbx.version_unverified",
                    params={"version": client_version or "unknown", "verified": _verified_range()},
                )
            )
            logger.warning("client version %s is outside the verified range", client_version)

        table = table_capabilities(client_version)
        if table is not None:
            # Запись таблицы первична: кеш нужен только версиям без записи,
            # и сама запись таблицы в кеш не попадает.
            snapshot = CapabilitySnapshot(
                version=version,
                capabilities=table,
                checked_via="table",
                warnings=warnings,
            )
        else:
            cached = self._load_cache(client_version)
            if cached is not None:
                snapshot = CapabilitySnapshot(
                    version=version,
                    capabilities=cached.capabilities,
                    checked_via="cache",
                    warnings=warnings,
                    cached_from=cached.path,
                )
            else:
                snapshot = CapabilitySnapshot(
                    version=version,
                    capabilities=self._probe_help(),
                    checked_via="help",
                    warnings=warnings,
                )
                self._save_cache(client_version, snapshot)

        self._snapshot = snapshot
        logger.info(
            "capabilities: client=%s via=%s daemon_ready=%s warnings=%d",
            client_version,
            snapshot.checked_via,
            snapshot.daemon_ready,
            len(warnings),
        )
        return snapshot

    def daemon_ready(self) -> bool:
        """Демон работает и версии клиента и демона совпадают — по свежему ``version()``.

        Состояние демона меняется со временем, поэтому при явном запросе
        пересчитывается новым вызовом CLI, а не берётся из снимка выявления (CH-19).
        """
        version = self._client.version()
        return (
            version.server.state == "running" and version.server.version == version.client.version
        )

    # --- пробы справки ------------------------------------------------------

    def _probe_help(self) -> dict[str, bool]:
        if self._probe is None:
            logger.warning("no help probe configured; assuming capabilities of v0.56.0")
            return dict(table_capabilities("0.56.0") or {})
        # Серия проб идёт под общим бюджетом: исчерпан — оставшиеся недоступны.
        results: dict[str, bool] = {}
        deadline = self._clock() + PROBE_BUDGET_S
        for probe in PROBES:
            if self._clock() >= deadline:
                logger.warning(
                    "capability probe budget of %.0fs exhausted; %s assumed absent",
                    PROBE_BUDGET_S,
                    probe.key,
                )
                results[probe.key] = False
                continue
            results[probe.key] = self._run_probe(probe)
        return results

    def _run_probe(self, probe: CapabilityProbe) -> bool:
        if self._probe is None:  # pragma: no cover — проверяется в _probe_help
            return False
        try:
            result = self._probe(probe.args)
        except Exception:
            logger.warning("capability probe %s failed", probe.key, exc_info=True)
            return False
        if result.timed_out or result.exit_code != 0:
            return False
        if probe.requires_flag is not None:
            return has_flag(result.stdout, probe.requires_flag)
        return True

    # --- кеш в данных приложения (10.5.4) -----------------------------------

    def _cache_path(self, client_version: str) -> Path | None:
        if self._cache_dir is None or not client_version:
            return None
        # client.version — ключ кеша (CH-19); api_version демона ключом не годится.
        safe = "".join(ch if ch.isalnum() or ch in ".-_" else "_" for ch in client_version)
        return self._cache_dir / "capabilities" / f"{safe}.json"

    def _load_cache(self, client_version: str) -> _CachedCapabilities | None:
        path = self._cache_path(client_version)
        if path is None or not path.is_file():
            return None
        try:
            document = json.loads(path.read_text(encoding="utf-8"))
            capabilities = document.get("capabilities")
            if isinstance(capabilities, dict) and all(
                isinstance(value, bool) for value in capabilities.values()
            ):
                return _CachedCapabilities(path, dict(capabilities))
        except (OSError, ValueError):
            logger.warning("capability cache for %s is unreadable; rediscovering", client_version)
        return None

    def _save_cache(self, client_version: str, snapshot: CapabilitySnapshot) -> None:
        path = self._cache_path(client_version)
        if path is None:
            return
        document = {
            "version": client_version,
            "recordedAt": format_utc(utcnow()),
            "checkedVia": snapshot.checked_via,
            "capabilities": snapshot.capabilities,
        }
        path.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_bytes(path, to_json_bytes(document))


class _CachedCapabilities:
    """Запись кеша: путь и разобранные возможности."""

    def __init__(self, path: Path, capabilities: dict[str, bool]) -> None:
        self.path = path
        self.capabilities = capabilities
