"""Разобранные ответы CLI: терпимые модели (NFR-REL-05).

Неизвестные поля CLI пропускаются (``extra="ignore"``), отсутствующим полям
даются значения по умолчанию. Поля названы как в JSON самого CLI (snake_case):
это модели адаптера, а не API ядра.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class TolerantModel(BaseModel):
    """База моделей разбора: лишние поля игнорируются, назначение — по именам CLI."""

    model_config = ConfigDict(extra="ignore", populate_by_name=True)


# --- version ---------------------------------------------------------------


class ClientVersion(TolerantModel):
    version: str = ""
    revision: str = ""
    build_id: str = ""


class ServerVersion(TolerantModel):
    state: str = "unknown"
    version: str = ""
    revision: str = ""
    build_id: str = ""
    api_version: str = ""


class VersionInfo(TolerantModel):
    """Ответ ``sbx version --json`` (CH-19: набор ключей стабилен между версиями)."""

    client: ClientVersion = Field(default_factory=ClientVersion)
    server: ServerVersion = Field(default_factory=ServerVersion)


# --- ls и inspect ----------------------------------------------------------


class SandboxSummary(TolerantModel):
    """Строка ``sbx ls --format json``."""

    name: str = ""
    id: str = ""
    agent: str = ""
    status: str = ""
    last_used_at: str = ""
    mounts: list[str] = Field(default_factory=list)
    workspaces: list[str] = Field(default_factory=list)
    created_at: str = ""
    detached: bool = False
    cpus: int | None = None
    memory: str | None = None
    memory_mib: int | None = None


class WorkspaceMount(TolerantModel):
    """Дополнительная папка из ``sbx inspect``."""

    dir: str = ""
    target: str = ""
    read_only: bool = False


class HostMount(TolerantModel):
    """Хостовая папка из ``sbx inspect``."""

    container_target: str = ""
    host_path: str = ""
    read_only: bool = False


class SandboxInfo(TolerantModel):
    """Ответ ``sbx inspect ИМЯ --format json``."""

    id: str = ""
    created_at: str = ""
    name: str = ""
    agent: str = ""
    kits: list[str] = Field(default_factory=list)
    state: str = ""
    created_version: str = ""
    uptime: str | None = None
    image: str = ""
    image_digest: str = ""
    cpus: int | None = None
    memory: str | None = None
    workspace: str = ""
    additional_workspaces: list[WorkspaceMount] = Field(default_factory=list)
    network: str = ""
    network_policy: dict[str, Any] = Field(default_factory=dict)
    proxy: dict[str, Any] = Field(default_factory=dict)
    detached: bool = False
    mcp_gateway: str | None = None
    mcp_mode: str | None = None
    mcp_servers: list[str] = Field(default_factory=list)
    runtime_mounts: list[str] = Field(default_factory=list)
    sessions: int | None = None
    daemon_version: str = ""
    daemon_uptime: str | None = None
    host_mounts: list[HostMount] = Field(default_factory=list)
    working_dir: str = ""
    effective_working_dir: str = ""


# --- template ls -----------------------------------------------------------


class TemplateImage(TolerantModel):
    """Строка ``sbx template ls --json``; служебные образы сборщика фильтрует клиент."""

    id: str = ""
    repository: str = ""
    tag: str = ""
    digest: str = ""
    flavor: str | None = None
    created_at: str = ""
    size: int | None = None


# --- policy ----------------------------------------------------------------


class PolicyRule(TolerantModel):
    """Правило сети из ``sbx policy ls --json``.

    Расширенные правила (``resource_type: http``) несут метод, путь и параметры
    запроса; имена полей живьём не записаны — парсер читает варианты
    (``http_method``/``method`` и подобные). ``remove_command`` приходит только
    в ``policy inspect``.
    """

    id: str = ""
    name: str = ""
    policy_id: str = ""
    scope: str = ""
    applies_to: str = ""
    resource_type: str = ""
    decision: str = ""
    resources: list[str] = Field(default_factory=list)
    origin: str = ""
    layer: str = ""
    status: str = ""
    editable: bool = False
    sandbox_id: str | None = None
    provenance: dict[str, Any] = Field(default_factory=dict)
    actions: list[str] = Field(default_factory=list)
    remove_command: str | None = None
    http_method: str | None = None
    http_path: str | None = None
    http_query: list[str] = Field(default_factory=list)


class PolicyRules(TolerantModel):
    """Ответ ``sbx policy ls --json`` — объект с одним полем ``rules``."""

    rules: list[PolicyRule] = Field(default_factory=list)


class PolicyCheckAnswer(TolerantModel):
    """Ответ ``sbx policy check --json``; код выхода 1 — законный отказ, не сбой."""

    allowed: bool = False
    action: str = ""
    context: str = ""
    deny_kind: str | None = None
    governance_active: bool | None = None
    method: str | None = None
    reason: str = ""
    resource_type: str = ""
    resource_value: str = ""
    rule: str | None = None
    target: str = ""
    type: str = ""


class PolicyInspectAnswer(TolerantModel):
    """Ответ ``sbx policy inspect --json``: что выбрано, политика и её правила."""

    selected: str = ""
    policy_name: str = ""
    policy_id: str = ""
    rules: list[PolicyRule] = Field(default_factory=list)


class ProfilePolicyRecord(TolerantModel):
    """Политика в составе профиля управления; форма элемента живьём не записана."""

    name: str = ""
    origin: str = ""
    layer: str = ""
    decision: str = ""
    resource_type: str = ""


class PolicyProfileRecord(TolerantModel):
    """Профиль управления из ``sbx policy profile ls --json``; разбор толерантный."""

    name: str = ""
    selected: bool = False
    editable: bool = False
    policies: list[ProfilePolicyRecord] = Field(default_factory=list)


class PolicyProfiles(TolerantModel):
    """Ответ ``sbx policy profile ls --json``; без удалённого управления список пуст."""

    profiles: list[PolicyProfileRecord] = Field(default_factory=list)
    rules_unavailable: bool = False


class PolicyLogEntry(TolerantModel):
    """Запись журнала отсечённых обращений (агрегирована по хосту)."""

    sandbox_id: str = ""
    host: str = ""
    proxy_type: str = ""
    rule: str = ""
    reason: str = ""
    count: int = 0
    first_seen: str = ""
    last_seen: str = ""


class PolicyLog(TolerantModel):
    """Ответ ``sbx policy log --json``."""

    allowed: list[PolicyLogEntry] = Field(default_factory=list)
    blocked: list[PolicyLogEntry] = Field(default_factory=list)


# --- secret ls -------------------------------------------------------------


class SecretInfo(TolerantModel):
    """Служебный ключ из ``sbx secret ls --json``; значение всегда замаскировано CLI."""

    scope: str = ""
    type: str = ""
    name: str = ""
    secret: str = ""


class CustomSecretInfo(TolerantModel):
    """Пользовательский ключ: имя переменной, цели, маска значения."""

    scope: str = ""
    targets: list[str] = Field(default_factory=list)
    env: str = ""
    placeholder: str = ""
    value: str = ""
    header_binding: str | None = None


class SecretsList(TolerantModel):
    """Ответ ``sbx secret ls --json``."""

    secrets: list[SecretInfo] = Field(default_factory=list)
    custom_secrets: list[CustomSecretInfo] = Field(default_factory=list)
    shadowed_services: list[str] = Field(default_factory=list)
    env_only_count: int = 0


# --- diagnose --------------------------------------------------------------


class DiagnoseCheck(TolerantModel):
    """Одна проверка отчёта ``sbx diagnose --json``."""

    id: str = ""
    name: str = ""
    status: str = ""
    message: str = ""
    detail: str = ""
    hint: str = ""


class DiagnoseSummary(TolerantModel):
    """Сводка отчёта диагностики; ключ CLI — ``pass`` (зарезервированное слово)."""

    passed: int = Field(default=0, alias="pass")
    warn: int = 0
    fail: int = 0
    skip: int = 0


class DiagnoseReport(TolerantModel):
    """Ответ ``sbx diagnose --json``."""

    version: str = ""
    checks: list[DiagnoseCheck] = Field(default_factory=list)
    summary: DiagnoseSummary = Field(default_factory=DiagnoseSummary)


# --- port ls ---------------------------------------------------------------


class PortMapping(TolerantModel):
    """Строка ``sbx port ls ИМЯ --format json``."""

    host_ip: str = ""
    host_port: int = 0
    sandbox_port: int = 0
    protocol: str = ""
    inactive: bool = False


# --- volume ls -------------------------------------------------------------


class VolumeInfo(TolerantModel):
    """Строка ``sbx volume ls --format json`` (поля по справке 7.x).

    Запись синтетическая — составлена по справке и перечню полей: сверить с
    настоящим выводом после входа в Docker. ``size`` и ``mode`` бывают числом
    или строкой, поэтому оба вида сохраняются как есть. ``in_use`` по умолчанию
    ``True``: отсутствие признака не должно открывать удаление используемого тома.
    """

    name: str = ""
    sandbox_name: str = ""
    path: str = ""
    size: int | float | str | None = None
    mode: int | float | str | None = None
    mounted: bool = False
    in_use: bool = True


# --- kit builder status и kit validate -------------------------------------


class KitBuilderStatus(TolerantModel):
    """Разобранный текст ``sbx kit builder status`` (машинного флага нет, камень 13).

    ``raw`` — исходный текст: при сбое разбора показывается он.
    """

    raw: str = ""
    builder_name: str | None = None
    state: str | None = None
    created_age: str | None = None
    build_cache: str | None = None
    builder_kit: str | None = None
    kit_registry: str | None = None
    registry_reachable: bool | None = None


class KitValidateResult(TolerantModel):
    """Итог ``sbx kit validate``: вывод целиком и вердикт по коду выхода.

    ``cancelled=True`` — вызов был прерван потребителем; вердикта нет,
    ``passed=False`` только как значение по умолчанию.
    """

    raw: str = ""
    passed: bool = False
    cancelled: bool = False
