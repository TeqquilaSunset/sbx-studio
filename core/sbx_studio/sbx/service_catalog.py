"""Каталог встроенных сервисов ``sbx secret`` (FR-SEC-05, FR-SEC-07, FR-SEC-08).

Перечень сервисов — из справки ``sbx secret set`` 0.57.0. Имена переменных
окружения хоста — по строкам бинарника 0.57.0 (у ``devin`` и ``droid`` констант
имён нет). Адреса проверки — из открытых описаний API сервисов; живьём не
сверялись: на машине разработки команды с ключами запрещены, сверка — на стенде
(``docs/09-implementation-plan.md``, 9.7.11). Для сервисов без адреса проверка
ключа отвечает ``secret.service_uncheckable``.

Прокси ``sbx`` сам подставляет сервисный ключ в запросы к хостам сервиса,
поэтому проверка — запрос из песочницы без заголовка ключа: статус 200 говорит,
что ключ принят, 401 — что отвергнут.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class ServiceSpec:
    """Встроенный сервис: хосты, адрес проверки и имена переменных окружения хоста."""

    name: str
    hosts: tuple[str, ...]
    probe_url: str | None
    env_names: tuple[str, ...] = ()
    oauth: bool = False


#: Сервисы в порядке справки ``sbx secret set``.
SERVICES: tuple[ServiceSpec, ...] = (
    ServiceSpec(
        "anthropic",
        ("api.anthropic.com",),
        "https://api.anthropic.com/v1/models",
        ("ANTHROPIC_API_KEY",),
    ),
    ServiceSpec(
        "copilot",
        ("api.githubcopilot.com",),
        "https://api.githubcopilot.com/models",
        ("COPILOT_GITHUB_TOKEN",),
    ),
    ServiceSpec(
        "cursor",
        ("api2.cursor.sh",),
        "https://api2.cursor.sh/v1/models",
        ("CURSOR_API_KEY", "CURSOR_AUTH_TOKEN"),
    ),
    ServiceSpec("devin", (), None),
    ServiceSpec("droid", (), None),
    ServiceSpec(
        "github",
        ("api.github.com",),
        "https://api.github.com/user",
        ("GH_TOKEN", "GITHUB_TOKEN"),
    ),
    ServiceSpec(
        "google",
        ("generativelanguage.googleapis.com",),
        "https://generativelanguage.googleapis.com/v1beta/models",
        ("GEMINI_API_KEY",),
    ),
    ServiceSpec(
        "groq",
        ("api.groq.com",),
        "https://api.groq.com/openai/v1/models",
        ("GROQ_API_KEY",),
    ),
    ServiceSpec(
        "mistral",
        ("api.mistral.ai",),
        "https://api.mistral.ai/v1/models",
        ("MISTRAL_API_KEY",),
    ),
    ServiceSpec(
        "nebius",
        ("api.studio.nebius.com",),
        "https://api.studio.nebius.com/v1/models",
        ("NEBIUS_API_KEY",),
    ),
    # OAuth по справке — только openai и только в глобальной области.
    ServiceSpec(
        "openai",
        ("api.openai.com",),
        "https://api.openai.com/v1/models",
        ("OPENAI_API_KEY", "OPENAI_KEY"),
        oauth=True,
    ),
    # Список моделей OpenRouter открытый — статус от ключа не зависит,
    # поэтому проверка идёт по адресу сведений о ключе.
    ServiceSpec(
        "openrouter",
        ("openrouter.ai",),
        "https://openrouter.ai/api/v1/auth/key",
        ("OPENROUTER_API_KEY",),
    ),
    ServiceSpec(
        "xai",
        ("api.x.ai",),
        "https://api.x.ai/v1/models",
        ("XAI_API_KEY",),
    ),
)

#: Имена сервисов в порядке справки.
SERVICE_NAMES: tuple[str, ...] = tuple(spec.name for spec in SERVICES)

#: Каждое известное имя переменной окружения → сервис (имя уникально).
ENV_NAMES: dict[str, str] = {
    env_name: spec.name for spec in SERVICES for env_name in spec.env_names
}

_BY_NAME: dict[str, ServiceSpec] = {spec.name: spec for spec in SERVICES}
_BY_HOST: dict[str, ServiceSpec] = {host: spec for spec in SERVICES for host in spec.hosts}


def find_service(name: str) -> ServiceSpec | None:
    """Сервис по имени или ``None``."""
    return _BY_NAME.get(name)


def find_service_by_host(host: str) -> ServiceSpec | None:
    """Сервис, чей хост совпадает с ``host`` (имя без порта и пути), или ``None``."""
    return _BY_HOST.get(host.lower().rstrip("."))


__all__ = [
    "ENV_NAMES",
    "SERVICES",
    "SERVICE_NAMES",
    "ServiceSpec",
    "find_service",
    "find_service_by_host",
]
