"""Служба оповещений обзора (FR-DASH-04, T-3.6.13): источники и сборка отчёта.

Каждый источник — метод без аргументов: ``list[Alert]`` или ``None``, когда
источник недоступен (вид попадает в ``unchecked``). Сбой источника не рушит
отчёт: исключение записывается в журнал, виды источника уходят в
``unchecked``, остальные строки остаются. Зависимости (библиотека, клиент
``sbx``, профили, расхождение состава, провайдеры, каталог сертификатов,
признак идущей сборки, часы) передаются через конструктор; глобального
состояния и импорта ``app``/``api`` здесь нет.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from typing import Literal, cast

from sbx_studio.diagnostics.certs_check import inspect_certificates
from sbx_studio.diagnostics.health import BUILD_SANDBOX_PREFIX, BUILDER_SANDBOX_NAME
from sbx_studio.launch.operations import image_tar_path, template_for_image_present
from sbx_studio.library.models import Image
from sbx_studio.library.service import Library, LibraryService
from sbx_studio.pipeline.service import CHECK_SANDBOX_PREFIX, SANDBOX_PREFIX
from sbx_studio.profiles.models import Profile
from sbx_studio.providers.models import ProviderView
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import TemplateImage
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import CamelModel, UtcDateTime, utcnow
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.text import Localized, Params

_logger = logging.getLogger("sbx_studio.alerts.service")

type AlertKind = Literal[
    "profile_without_artifact",
    "image_outdated",
    "provider_key_missing",
    "certificate_expiring",
    "certificate_expired",
    "build_sandbox_left",
]
type AlertSeverity = Literal["warn", "fail"]


class AlertAction(CamelModel):
    """Куда ведёт оповещение: стабильный код и параметры; маршрут знает интерфейс."""

    code: str
    params: Params


class Alert(CamelModel):
    """Одно оповещение обзора (FR-DASH-04): вид, важность, текст кодом и действие."""

    kind: AlertKind
    severity: AlertSeverity
    message: Localized
    action: AlertAction


type AlertSource = Callable[[], list[Alert] | None]


class AlertsView(CamelModel):
    """Оповещения обзора: строки, непроверенные виды и момент расчёта."""

    items: list[Alert]
    unchecked: list[AlertKind]
    checked_at: UtcDateTime


def _is_build_sandbox(name: str) -> bool:
    """Сборочная песочница: ``sbx-kit-*`` (кроме строителя) или песочница приложения."""
    if name.startswith(BUILD_SANDBOX_PREFIX):
        return name != BUILDER_SANDBOX_NAME
    return name.startswith(SANDBOX_PREFIX) or name.startswith(CHECK_SANDBOX_PREFIX)


class AlertsService:
    """Оповещения обзора; источники и их зависимость от CLI инъецируются."""

    def __init__(
        self,
        *,
        library: LibraryService,
        client: SbxApi | None,
        profiles: Callable[[], list[Profile]],
        divergence: Callable[[str], tuple[bool, list[str]]],
        provider_views: Callable[[], list[ProviderView]],
        certificates_dir: Callable[[], Path | None],
        building: Callable[[], bool],
        clock: Callable[[], datetime] = utcnow,
    ) -> None:
        self._library = library
        self._client = client
        self._profiles = profiles
        self._divergence = divergence
        self._provider_views = provider_views
        self._certificates_dir = certificates_dir
        self._building = building
        self._clock = clock

    # --- отчёт ---------------------------------------------------------------

    def alerts(self) -> AlertsView:
        """Сводка оповещений: строки по источникам, непроверенные виды, момент расчёта."""
        sources: tuple[tuple[tuple[AlertKind, ...], AlertSource], ...] = (
            (("profile_without_artifact",), self._profile_alerts),
            (("image_outdated",), self._image_alerts),
            (("provider_key_missing",), self._provider_alerts),
            (("certificate_expiring", "certificate_expired"), self._certificate_alerts),
            (("build_sandbox_left",), self._sandbox_alerts),
        )
        items: list[Alert] = []
        unchecked: list[AlertKind] = []
        for kinds, source in sources:
            try:
                result = source()
            except Exception as error:
                _logger.warning("alerts source %s failed: %s", kinds[0], type(error).__name__)
                result = None
            if result is None:
                for kind in kinds:
                    if kind not in unchecked:
                        unchecked.append(kind)
                continue
            items.extend(result)
        return AlertsView(items=items, unchecked=unchecked, checked_at=self._clock())

    # --- источники -----------------------------------------------------------

    def _profile_alerts(self) -> list[Alert] | None:
        """Профили, чьему образу нет ни шаблона в хранилище, ни тара в раздаче."""
        client = self._client
        if client is None:
            return []
        try:
            templates: list[TemplateImage] = client.list_all_templates()
        except (SbxError, OSError):
            return None
        try:
            current = self._library.current()
        except CodeError:
            return []
        alerts: list[Alert] = []
        for profile in sorted(self._profiles(), key=lambda item: item.id):
            if not profile.image:
                continue
            bound = self._profile_library(profile, current)
            try:
                document = bound.read_document("image", profile.image)
            except (CodeError, FileNotFoundError, OSError):
                continue
            image = cast(Image, document.model)
            version = profile.image_version or image.version
            template_present = template_for_image_present(templates, profile.image, version)
            tar_present = image_tar_path(bound.root, profile.image, version).is_file()
            if template_present or tar_present:
                continue
            alerts.append(
                Alert(
                    kind="profile_without_artifact",
                    severity="warn",
                    message=Localized(
                        code="alert.profile_without_artifact",
                        params={
                            "profile": profile.id,
                            "image": profile.image,
                            "version": version,
                        },
                    ),
                    action=AlertAction(
                        code="alert.action.build_image",
                        params={"image": profile.image},
                    ),
                )
            )
        return alerts

    def _image_alerts(self) -> list[Alert] | None:
        """Образы текущей библиотеки, разошедшиеся с отчётом сборки."""
        try:
            bound = self._library.current()
        except CodeError:
            return []
        alerts: list[Alert] = []
        for summary in bound.list_documents("image"):
            outdated, _changed = self._divergence(summary.id)
            if not outdated:
                continue
            alerts.append(
                Alert(
                    kind="image_outdated",
                    severity="warn",
                    message=Localized(
                        code="alert.image_outdated",
                        params={"image": summary.id},
                    ),
                    action=AlertAction(
                        code="alert.action.build_image",
                        params={"image": summary.id},
                    ),
                )
            )
        return alerts

    def _provider_alerts(self) -> list[Alert] | None:
        """Провайдеры с переменной ключа, которого нет в ``sbx secret ls``.

        Ключ не нужен провайдеру с ``secret_env is None`` (локальный). Если
        список секретов не прочитан (все ``key_present is None``), источник
        недоступен — ``None``; при частично известных — известные оповещения.
        """
        try:
            views = self._provider_views()
        except CodeError:
            return []
        alerts: list[Alert] = []
        with_env = 0
        unknown = 0
        for view in views:
            if view.secret_env is None:
                continue
            with_env += 1
            if view.key_present is None:
                unknown += 1
                continue
            if view.key_present is not False:
                continue
            alerts.append(
                Alert(
                    kind="provider_key_missing",
                    severity="warn",
                    message=Localized(
                        code="alert.provider_key_missing",
                        params={"provider": view.name, "env": view.secret_env},
                    ),
                    action=AlertAction(
                        code="alert.action.add_key",
                        params={"env": view.secret_env},
                    ),
                )
            )
        if with_env > 0 and unknown == with_env:
            return None
        return alerts

    def _certificate_alerts(self) -> list[Alert] | None:
        """Истекающие и истёкшие сертификаты каталога ``certs/`` текущей библиотеки."""
        directory = self._certificates_dir()
        if directory is None:
            return []
        findings = inspect_certificates(directory, now=self._clock())
        alerts: list[Alert] = []
        for finding in findings:
            if finding.status == "warn":
                alerts.append(
                    Alert(
                        kind="certificate_expiring",
                        severity="warn",
                        message=Localized(
                            code="alert.certificate_expiring",
                            params={"file": finding.file, "count": finding.days_left or 0},
                        ),
                        action=AlertAction(code="alert.action.open_certificates", params={}),
                    )
                )
            elif finding.status == "fail" and finding.code == "cert.expired":
                alerts.append(
                    Alert(
                        kind="certificate_expired",
                        severity="fail",
                        message=Localized(
                            code="alert.certificate_expired",
                            params={"file": finding.file},
                        ),
                        action=AlertAction(code="alert.action.open_certificates", params={}),
                    )
                )
        return alerts

    def _sandbox_alerts(self) -> list[Alert] | None:
        """Оставшиеся сборочные песочницы ``sbx-kit-*`` и песочницы приложения.

        Кроме ``sbx-kit-*`` (без строителя) учитываются песочницы сборки и
        повтора проверок самого приложения; пока идёт сборка или проверка,
        их остатки не считаются.
        """
        client = self._client
        if client is None:
            return []
        if self._building():
            return []
        try:
            sandboxes = client.list_sandboxes()
        except (SbxError, OSError):
            return None
        leftovers = sorted(sandbox.name for sandbox in sandboxes if _is_build_sandbox(sandbox.name))
        if not leftovers:
            return []
        return [
            Alert(
                kind="build_sandbox_left",
                severity="warn",
                message=Localized(
                    code="alert.build_sandbox_left",
                    params={"names": ", ".join(leftovers), "count": len(leftovers)},
                ),
                action=AlertAction(code="alert.action.open_sandboxes", params={}),
            )
        ]

    # --- внутреннее ----------------------------------------------------------

    def _profile_library(self, profile: Profile, current: Library) -> Library:
        """Библиотека профиля: без ссылки или со снятой библиотекой — текущая."""
        if not profile.library:
            return current
        try:
            return self._library.get(profile.library)
        except CodeError as error:
            if error.body.code != "library.not_found":
                raise
            return current


__all__ = [
    "Alert",
    "AlertAction",
    "AlertKind",
    "AlertSeverity",
    "AlertsService",
    "AlertsView",
]
