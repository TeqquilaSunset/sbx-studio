"""Реестр типов операций: имена из 4.5.8, классы параллельности по типу (10.6.3).

На этапе 1 реализованы `image.render`, `image.validate`, `library.check`; остальные
типы внесены в реестр заранее — обработчики появятся вместе со своими пакетами.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class OperationTypeSpec:
    """Описание типа операции: класс очереди, отменяемость, готовность на этапе 1.

    `queue_class` — постоянный класс (одна операция на всё ядро, например `build`);
    `queue_prefix` — класс строится из объекта операции: `<prefix>:<object>`;
    `exclusive_prefix` — ключ взаимного исключения по объекту: `<prefix>:<object>`.
    """

    name: str
    queue_class: str | None = None
    queue_prefix: str | None = None
    exclusive_prefix: str | None = None
    implemented: bool = False
    cancellable: bool = True

    def queue_for(self, object: str | None) -> str | None:  # noqa: A002 — контракт модели
        """Класс параллельности для операции с данным объектом; без объекта — без класса."""
        if self.queue_class is not None:
            return self.queue_class
        if self.queue_prefix is not None and object:
            return f"{self.queue_prefix}:{object}"
        return None

    def exclusive_for(self, object: str | None) -> str | None:  # noqa: A002 — контракт модели
        """Ключ взаимного исключения по объекту; без объекта — без ключа."""
        if self.exclusive_prefix is not None and object:
            return f"{self.exclusive_prefix}:{object}"
        return None


class OperationTypeRegistry:
    """Реестр типов операций; пополняется пакетами, реализующими новые типы."""

    def __init__(self) -> None:
        self._types: dict[str, OperationTypeSpec] = {}

    def register(self, spec: OperationTypeSpec) -> None:
        """Вносит или обновляет тип; повторная регистрация того же имени допустима."""
        self._types[spec.name] = spec

    def get(self, name: str) -> OperationTypeSpec | None:
        return self._types.get(name)

    def require(self, name: str) -> OperationTypeSpec:
        """Тип без регистрации — ошибка программирования вызывающей стороны."""
        spec = self._types.get(name)
        if spec is None:
            raise KeyError(f"unknown operation type: {name}")
        return spec

    def names(self) -> list[str]:
        return sorted(self._types)

    def implemented(self) -> list[OperationTypeSpec]:
        return sorted(
            (spec for spec in self._types.values() if spec.implemented),
            key=lambda spec: spec.name,
        )


def default_registry() -> OperationTypeRegistry:
    """Реестр с полным перечнем типов из 4.5.8; реализованные на этапе 1 помечены."""
    registry = OperationTypeRegistry()

    def add(
        name: str,
        *,
        queue_class: str | None = None,
        queue_prefix: str | None = None,
        exclusive_prefix: str | None = None,
        implemented: bool = False,
        cancellable: bool = True,
    ) -> None:
        registry.register(
            OperationTypeSpec(
                name=name,
                queue_class=queue_class,
                queue_prefix=queue_prefix,
                exclusive_prefix=exclusive_prefix,
                implemented=implemented,
                cancellable=cancellable,
            )
        )

    # Образы: одна сборка и один рендер одновременно (классы `build` и `render`);
    # операции одного образа — по очереди: рендер, сборка и проверка пишут один кит
    # (исключающая блокировка `image:<образ>`).
    add("image.render", queue_class="render", exclusive_prefix="image", implemented=True)
    add("image.validate", implemented=True)
    add("image.build", queue_class="build", exclusive_prefix="image", implemented=True)
    add("image.check", queue_class="build", exclusive_prefix="image", implemented=True)
    add("image.export", implemented=True)
    # Шаблоны: одна операция с шаблонами одновременно.
    add("template.load", queue_class="template", implemented=True)
    add("template.remove", queue_class="template", implemented=True)
    # Песочницы и состояние: по одной операции на песочницу.
    add("sandbox.create", queue_prefix="sandbox", implemented=True)
    add("sandbox.start", queue_prefix="sandbox", implemented=True)
    add("sandbox.stop", queue_prefix="sandbox", implemented=True)
    add("sandbox.remove", queue_prefix="sandbox", implemented=True)
    add("sandbox.cleanup", queue_prefix="sandbox", implemented=True)
    add("profile.launch", queue_prefix="sandbox", implemented=True)
    # Переключение профиля на новую версию выпуска (T-3.14.10, FR-REG-17):
    # меняет профиль и пересоздаёт его песочницу — тот же слот `sandbox:<имя>`.
    add("profile.switch_release", queue_prefix="sandbox", implemented=True)
    add("state.backup", queue_prefix="sandbox")
    add("state.restore", queue_prefix="sandbox")
    # Сеть и ключи: быстрые операции, без ограничений.
    add("policy.apply", queue_class="policy", implemented=True)
    # Правила одной песочницы: по порядку для одной песочницы.
    add("policy.rule", queue_prefix="sandbox", implemented=True)
    add("policy.rule.remove", queue_prefix="sandbox", implemented=True)
    # Пакет 3.2 (T-3.2.1, T-3.2.4): смена режима, ответ на входящее разрешение и
    # немедленное применение правил — в одном слоте с `policy.apply`: сброс
    # политики перезапускает демона, ответы и применение не идут параллельно с ним.
    add("policy.init", queue_class="policy", implemented=True)
    add("policy.approval", queue_class="policy", implemented=True)
    add("policy.refresh", queue_class="policy", implemented=True)
    add("settings.apply", queue_class="settings", implemented=True)
    add("settings.unset", queue_class="settings", implemented=True)
    # Профиль компании (T-3.14.16): настройки sbx, приложения, сертификаты и
    # провайдеры — одним слотом с настройками и управлением демоном.
    add("company.apply", queue_class="settings", implemented=True)
    # Пакет 3.6, остаток (T-3.6.2…T-3.6.11): действия обслуживания `sbx` идут по
    # одному — в одном слоте `settings` с настройками и управлением демоном.
    # Место и очистка, уровень журнала демона, диагностический архив (T-3.6.2…4, T-3.6.7).
    add("system.disk_cleanup", queue_class="settings", implemented=True)
    add("system.log_level", queue_class="settings", implemented=True)
    add("system.diagnostics_export", implemented=True)
    add("secret.set", implemented=True)
    add("secret.remove", implemented=True)
    # Пакет 3.8 (T-3.8.1…T-3.8.5): проверка ключа запросом из песочницы, импорт
    # (из окружения хоста и из файла) и OAuth — быстрые операции, без ограничений.
    add("secret.check", implemented=True)
    add("secret.import", implemented=True)
    add("secret.oauth", implemented=True)
    add("provider.switch", queue_prefix="sandbox", implemented=True)
    add("cert.install", implemented=True)
    add("cert.uninstall", implemented=True)
    add("cert.tls_check", implemented=True)
    add("cert.check")
    # Раздача и хранилища: одна передача на хранилище (11.10).
    add("dist.publish", implemented=True)
    add("dist.copy", implemented=True)
    add("dist.push", queue_prefix="store", implemented=True)
    add("store.check", queue_prefix="store", implemented=True)
    add("store.publish", queue_prefix="store", implemented=True)
    add("store.fetch", queue_prefix="store", implemented=True)
    # Служебные и интеграции.
    add("system.login")
    # Управление демоном (T-3.6.1, FR-DIA-07): один слот с настройками —
    # старт, перезапуск и остановка демона не идут параллельно.
    add("system.daemon.start", queue_class="settings", implemented=True)
    add("system.daemon.restart", queue_class="settings", implemented=True)
    add("system.daemon.stop", queue_class="settings", implemented=True)
    # Сброс `sbx` (FR-DIA-08): один слот с настройками, не отменяется на середине.
    add("system.reset", queue_class="settings", implemented=True, cancellable=False)
    # Выход из Docker и обновление `sbx` (FR-DIA-12, FR-DIA-10): останавливают
    # песочницы — тот же слот.
    add("system.logout", queue_class="settings", implemented=True)
    add("system.update", queue_class="settings", implemented=True)
    # SSH-доступ к песочницам (FR-ONB-10): меняет файлы пользователя — один слот с настройками.
    add("system.ssh_setup", queue_class="settings", implemented=True)
    add("system.ssh_remove", queue_class="settings", implemented=True)
    # Тома (T-3.13.101): одна операция на том.
    add("system.volume_remove", queue_prefix="volume", implemented=True)
    # MCP-серверы (T-3.7.6, T-3.7.7): регистрация, удаление, авторизация — по одному;
    # подключение и отключение — по порядку для одной песочницы.
    add("mcp.auth", queue_class="mcp", implemented=True)
    add("mcp.auth_remove", queue_class="mcp", implemented=True)
    add("mcp.add", queue_class="mcp", implemented=True)
    add("mcp.remove", queue_class="mcp", implemented=True)
    add("mcp.load", queue_prefix="sandbox", implemented=True)
    add("mcp.unload", queue_prefix="sandbox", implemented=True)
    # Навыки меняют общее хранилище на хосте — один слот на все команды:
    # отмена операции не задевает CLI другой параллельной операции.
    add("skills.add", queue_class="skills", implemented=True)
    add("skills.import", queue_class="skills", implemented=True)
    add("skills.update", queue_class="skills", implemented=True)
    add("skills.remove", queue_class="skills", implemented=True)
    # Библиотека: проверка — одна на библиотеку.
    add("library.check", queue_prefix="library", implemented=True)
    return registry
