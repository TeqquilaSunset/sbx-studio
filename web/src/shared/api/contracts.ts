// Контракты: модели API — из схемы OpenAPI ядра (schema.d.ts, gen:api),
// типы потока событий и журнала — здесь, потому что WebSocket и формат=text
// в схеме не описаны (10.6.5). Имена полей — контракт: не переименовывать.

import type { components } from './schema'

// ——— Модели ядра: алиасы над сгенерированными типами ————————————————

/** Сообщение из ядра: код и параметры для словаря интерфейса (10.9) */
export type MessageCode = components['schemas']['Localized']

/** Параметры сообщения: значения подставляются в перевод словарём */
export type Params = components['schemas']['Params']

export type OperationStatus = components['schemas']['OperationStatus']

export type StepStatus = components['schemas']['StepStatus']

export type OperationStep = components['schemas']['OperationStep']

/** Числа прогресса; `rate` — единиц в секунду */
export type OperationProgress = components['schemas']['Progress']

/** Одна подробность ошибки: где и что не так */
export type ErrorDetail = components['schemas']['Issue']

export type ErrorBody = components['schemas']['ErrorBody']

export type Operation = components['schemas']['Operation']

/** Список операций: новые сверху и число нечитаемых записей истории */
export interface OperationList {
  items: Operation[]
  unreadable: number
}

export type SbxInfo = components['schemas']['SbxInfo']

export type SystemStatus = components['schemas']['SystemStatus']

/** Возможности машины: процессоры и физическая память в байтах (GET /system/resources) */
export type MachineResources = components['schemas']['MachineResources']

/** Занятость работающими песочницами: сумма ресурсов и их число */
export type UsedResources = components['schemas']['UsedResources']

/** Ответ GET /api/v1/system/resources: машина и занятость (`used: null` — неизвестна) */
export type SystemResources = components['schemas']['SystemResources']

// ——— Песочницы: список, карточка, порты (FR-DASH-03) —————————————————

/** Строка списка песочниц (GET /sandboxes) */
export type SandboxSummary = components['schemas']['SandboxSummary']

/** Подробности песочницы (GET /sandboxes/{name}) */
export type SandboxInfo = components['schemas']['SandboxInfo']

/** Публикация порта песочницы (GET /sandboxes/{name}/ports) */
export type PortMapping = components['schemas']['PortMapping']

/** Итог проверки доступности порта на хосте (GET .../ports/{hostPort}/check) */
export type PortCheck = components['schemas']['PortCheck']

/** Сеанс внешнего терминала песочницы: агент, оболочка или OpenCode */
export type TerminalSession = components['schemas']['TerminalSession']

/** Итог открытия внешнего окна терминала (POST /sandboxes/{name}/terminal) */
export type TerminalOpened = components['schemas']['TerminalOpened']

/** Запись папки песочницы (GET /sandboxes/{name}/files) */
export type SandboxDirEntry = components['schemas']['SandboxDirEntry']

/** Содержимое папки песочницы (GET /sandboxes/{name}/files) */
export type SandboxDirListing = components['schemas']['SandboxDirListing']

/** Хвост журнала сервера агента OpenCode (GET /sandboxes/{name}/agent-log) */
export type AgentLog = components['schemas']['AgentLog']

/** Тело POST /sandboxes: источник, имя, папки, ресурсы, переменные, порты */
export type SandboxCreateRequest = components['schemas']['SandboxCreateRequest']

/** Тело POST /sandboxes/{name}/remove: подтверждение имени и признак силы */
export type SandboxRemoveRequest = components['schemas']['SandboxRemoveRequest']

/** Тело POST /sandboxes/{name}/ports: порт песочницы, порт хоста, протокол */
export type SandboxPortRequest = components['schemas']['SandboxPortRequest']

/** Дополнительная папка песочницы */
export type WorkspaceMount = components['schemas']['WorkspaceMount']

/** Хостовая папка песочницы */
export type HostMount = components['schemas']['HostMount']

// ——— Навыки агентов (T-3.7.1/2, FR-SKL-01…05) ——————————————————————

/** Строка списка навыков: только имя */
export type SkillView = components['schemas']['SkillView']

/** Список установленных навыков и хранилище на хосте (GET /skills) */
export type SkillsView = components['schemas']['SkillsView']

/** Каталог агента хоста в предпросмотре импорта: путь и признак наличия */
export type ImportDirectory = components['schemas']['ImportDirectory']

/** Навык для импорта и каталог-источник */
export type ImportItem = components['schemas']['ImportItem']

/** Предпросмотр импорта навыков (POST /skills/import/preview) */
export type SkillsImportPreview = components['schemas']['SkillsImportPreview']

/** Тело POST /skills/import: заменять ли существующие навыки */
export type SkillsImportBody = components['schemas']['SkillsImportBody']

/** Тело POST /skills/add: репозиторий, выбранные навыки и признак замены */
export type SkillsAddBody = components['schemas']['SkillsAddBody']

/** Тело POST /skills/update: имена навыков; пусто — все */
export type SkillsUpdateBody = components['schemas']['SkillsUpdateBody']

// ——— MCP-серверы (T-3.7.8, FR-MCP-01…06) ————————————————————————————

/** MCP-сервер в списке (GET /mcp/servers) */
export type McpServerView = components['schemas']['McpServerView']

/** Карточка MCP-сервера (GET /mcp/servers/{name}) */
export type McpServerDetailView = components['schemas']['McpServerDetailView']

/** Тело POST /mcp/servers: регистрация по адресу или команде */
export type McpServerBody = components['schemas']['McpServerBody']

/** Тело POST /mcp/servers/{name}/load и /unload: к какой песочнице */
export type McpSandboxBody = components['schemas']['McpSandboxBody']

/** Состояние авторизации OAuth MCP-сервера (GET /mcp/servers/{name}/auth) */
export type McpAuthStatusView = components['schemas']['McpAuthStatusView']

/** Тело POST /mcp/servers/{name}/auth: области доступа и отказ от них */
export type McpAuthBody = components['schemas']['McpAuthBody']

/** Заголовок удалённого сервера: имя и шаблон значения — без значения секрета */
export type McpHeaderView = components['schemas']['McpHeaderView']

// ——— Псевдотерминал: сеансы терминала песочницы (FR-SBX-08, 10.60) ——

/** Сеанс терминала: идентификатор, песочница, вид, состояние и размер */
export type PtySessionView = components['schemas']['PtySessionView']

/** Тело открытия сеанса: вид сеанса и начальный размер терминала */
export type PtyOpenBody = components['schemas']['PtyOpenBody']

/** Вид сеанса: агент, OpenCode или оболочка — как у внешнего окна терминала */
export type PtySessionKind = NonNullable<PtyOpenBody['session']>

/** Состояние сеанса: процесс работает или завершился (код — в `exitCode`) */
export type PtyState = PtySessionView['state']

/** Состояние соединения с сеансом */
export type PtyConnectionState = 'connecting' | 'open' | 'closed'

/** Наблюдатели соединения: готовность, вывод, завершение, состояние */
export interface PtyAttachmentHandlers {
  onReady: (view: PtySessionView) => void
  onOutput: (data: string) => void
  onExit: (code: number | null) => void
  onStateChange: (state: PtyConnectionState) => void
  onError?: (error: unknown) => void
}

/** Подключение к сеансу: ввод, размер терминала, закрытие */
export interface PtyAttachment {
  sendInput(data: string): void
  resize(rows: number, cols: number): void
  close(): void
}

// ——— Сеть: хосты образа, правила песочницы, журнал, политика (FR-NET) ——

/** Хост разрешённой сети образа и его источник (GET /images/{id}/hosts) */
export type HostEntry = components['schemas']['HostEntry']

export type HostSource = HostEntry['source']

/** Правило сети песочницы с источником и признаком изменяемости */
export type RuleView = components['schemas']['RuleView']

export type RuleSource = RuleView['source']

/** Запись журнала отсечённых обращений (агрегирована по хосту) */
export type LogEntry = components['schemas']['LogEntry']

/** Журнал отсечённых: разрешённые, отсечённые и число скрытых обращений */
export type PolicyLogView = components['schemas']['PolicyLogView']

/** Режим глобальной политики по отчёту diagnose */
export type GlobalPolicyView = components['schemas']['GlobalPolicyView']

/** Тело POST правил песочницы: решение и список ресурсов */
export type RuleCreateRequest = components['schemas']['RuleCreateRequest']

// ——— Входящие разрешения (FR-NET-08, T-3.2.1) ———————————————————————

/** Вариант ответа на запрос доступа: идентификатор для `--option` и подпись CLI */
export type ApprovalOption = components['schemas']['ApprovalOption']

/** Запрос доступа в списке ожидающих (GET /network/approvals) */
export type ApprovalView = components['schemas']['ApprovalView']

/** Карточка запроса (GET /network/approvals/{id}): список плюс подробности */
export type ApprovalDetailView = components['schemas']['ApprovalDetailView']

/** Событие темы `approval.updated`: весь список ожидающих на каждой выборке */
export interface ApprovalUpdatedData {
  approvals: ApprovalView[]
}

/** Событие темы `sandbox.updated`: полный список в форме ответа GET /sandboxes */
export interface SandboxUpdatedData {
  sandboxes: SandboxSummary[]
}

// ——— Диагностика: «Доктор» и журнал демона (FR-DIA-01..03) ——————————————

/** Строка проверки «Доктора» */
export type HealthCheck = components['schemas']['HealthCheck']

/** Действие исправления: стабильный код; маршрут знает интерфейс */
export type HealthAction = components['schemas']['HealthAction']

/** Сводка проверки по статусам */
export type HealthSummary = components['schemas']['HealthSummary']

/** Сведения об установленном sbx */
export type SbxHealth = components['schemas']['SbxHealth']

/** Отчёт «Доктора»: снимок sbx, строки проверок и сводка */
export type EnvironmentHealth = components['schemas']['EnvironmentHealth']

/** Проверка отчёта sbx diagnose: тексты CLI без изменений */
export type DiagnoseCheck = components['schemas']['DiagnoseCheckOut']

/** Сводка отчёта диагностики; ключ CLI — pass */
export type DiagnoseSummary = components['schemas']['DiagnoseSummaryOut']

/** Отчёт sbx diagnose без потерь плюс момент проверки */
export type DiagnoseReport = components['schemas']['DiagnoseReportOut']

/** Строка журнала демона: номер в окне ответа и текст */
export type DaemonLogLine = components['schemas']['DaemonLogLine']

/** Хвост журнала демона */
export type DaemonLogTail = components['schemas']['DaemonLogTail']

/** Сессия входа в Docker (FR-ONB-04); поля camelCase, время — UTC ISO с мс */
export type LoginSessionInfo = components['schemas']['LoginSessionInfo']

/** Состояние сессии входа */
export type LoginStatus = LoginSessionInfo['status']

/** Тело ввода терминала (`\u0003` — Ctrl+C) */
export type LoginInputBody = components['schemas']['LoginInputBody']

/** Тело изменения размера терминала в символах */
export type LoginResizeBody = components['schemas']['LoginResizeBody']

/** Событие темы `login`: вывод терминала и/или смена состояния сессии */
export interface LoginEventData {
  session: LoginSessionInfo
  text?: string
}

/** Событие темы `daemon.log`: новые строки журнала демона */
export interface DaemonLogEventData {
  lines: DaemonLogLine[]
}

/** Ход чтения каталога хранилища: прочитано репозиториев и их общее число (null — неизвестно) */
export interface StoreCatalogProgressData {
  store: string
  repositories: number
  total: number | null
}

/** Настройки приложения (5.4); имена полей — camelCase. */
export type Settings = components['schemas']['Settings']

/** Частичное обновление настроек: заданные поля применяются, прочие остаются. */
export type SettingsPatch = components['schemas']['SettingsPatch']

/** Библиотека образов в списке настроек */
export type LibraryRef = components['schemas']['LibraryRef']

/** Библиотека в списке ядра: `isCurrent` отмечает текущую (GET /libraries) */
export type LibraryOut = components['schemas']['LibraryOut']

/** Тело POST /libraries: путь и признак «создать со стартовым набором» */
export type LibraryCreateRequest = components['schemas']['LibraryCreateRequest']

/** Текущая библиотека: свойства, манифест, счётчики и число битых файлов */
export type CurrentLibraryOut = components['schemas']['CurrentLibraryOut'] & {
  /** Файлы документов, не прошедшие чтение (T-3.13.40); поле аддитивное */
  brokenCount?: number
}

/** Краткое описание документа для списков библиотеки */
export type DocumentSummary = components['schemas']['DocumentSummary']

/** Документ с хешем и временем изменения — общий вид чтения и записи */
export type DocumentEnvelope = components['schemas']['DocumentEnvelope']

/** Тело PUT документа: форма и хеш файла, на котором основана правка */
export type DocumentPutRequest = components['schemas']['DocumentPutRequest']

/** Исходник файла библиотеки: только чтение */
export type SourceFile = components['schemas']['SourceFile']

/** Результат синхронной проверки: ошибки делают проверку неудачной */
export type ValidateOut = components['schemas']['ValidateOut']

// ——— Переменные окружения и ключи (FR-ENV-03/05, FR-SEC-01/02/04) ————

/** Строка переменных: имя, значение, источник и признак секретоподобности */
export type EnvEntry = components['schemas']['EnvEntry']

/** Фактические переменные песочницы (GET /sandboxes/{name}/env) */
export type SandboxEnv = components['schemas']['SandboxEnv']

/** Настоящее значение одной переменной песочницы (POST /sandboxes/{name}/env/reveal) */
export interface SandboxEnvValue {
  name: string
  value: string
}

/** Сервисный или реестровый ключ в списке ключей */
export type ServiceSecretView = components['schemas']['ServiceSecretView']

/** Пользовательский ключ в списке ключей */
export type CustomSecretView = components['schemas']['CustomSecretView']

/** Список ключей: сервисные, пользовательские, перекрытые службы, счётчик env-only */
export type SecretsView = components['schemas']['SecretsView']

/** Тело POST /secrets: параметры ключа и отдельное значение */
export type SecretSetRequest = components['schemas']['SecretSetRequest']

/** Параметры ключа без значения (значение передаётся отдельно аргументом) */
// `source` необязателен и в HTTP-контракте (умолчание — `value`), хотя схема
// перечисляет его среди обязательных полей: без источника — как в версии 0.1.
export type SecretSetInput = Omit<SecretSetRequest, 'value' | 'source'> & {
  source?: SecretSetRequest['source']
}

/** Тело POST /secrets/remove: чем найти удаляемый ключ */
export type SecretRemoveRequest = components['schemas']['SecretRemoveRequest']

// ——— Ключи 0.2: источники, сервисные ключи, импорт (FR-SEC-06…08) ————

/** Вид источника значения ключа (FR-SEC-07): значение, переменная, команда, ссылка */
export type SecretSource = SecretSetRequest['source']

/** Тело POST /secrets/service: сервисный ключ с областью, источником и заменой */
export type ServiceSecretBody = components['schemas']['ServiceSecretBody']

/** Параметры сервисного ключа без значения: значение — при source=value отдельным аргументом */
export type ServiceSecretInput = Omit<ServiceSecretBody, 'value' | 'source'> & {
  source?: SecretSource
}

/** Тело POST /secrets/service/oauth: вход OAuth встроенного сервиса (только openai) */
export type ServiceOauthBody = components['schemas']['ServiceOauthBody']

/** Переменная окружения хоста, похожая на ключ: без значения */
export type EnvKeyCandidate = components['schemas']['EnvKeyCandidate']

/** Найденные переменные-ключи окружения хоста (FR-SEC-08) */
export type EnvKeyCandidates = components['schemas']['EnvKeyCandidates']

/** Встроенный сервис каталога: OAuth, проверка ключа, записан ли ключ */
export type BuiltInServiceView = components['schemas']['BuiltInServiceView']

/** Каталог встроенных сервисов (FR-SEC-05, FR-SEC-07) */
export type BuiltInServicesView = components['schemas']['BuiltInServicesView']

/** Запись предпросмотра импорта: переменная, хосты и статус без значения */
export type SecretImportEntry = components['schemas']['SecretImportEntry']

/** Предпросмотр пакетной настройки из файла (FR-SEC-06) */
export type SecretImportPreview = components['schemas']['SecretImportPreview']

/** Тело POST /secrets/import: текст файла и подтверждённые номера записей */
export type SecretImportBody = components['schemas']['SecretImportBody']

/** Одна переменная окружения к импорту: сервис и имя переменной */
export type SecretImportEnvItem = components['schemas']['SecretImportEnvItem']

/** Тело POST /secrets/import/env: выбранные переменные окружения хоста */
export type SecretImportEnvBody = components['schemas']['SecretImportEnvBody']

// ——— Тома (FR-VOL-01…03) ————————————————————————————————————————

/** Постоянный том песочницы (GET /volumes, GET /volumes/{name}) */
export type VolumeView = components['schemas']['VolumeView']

/** Одна подробность ошибки: где и что не так (алиас по смыслу раздела 10.9) */
export type Issue = ErrorDetail

/** Узел дерева файлов библиотеки */
export type FileNode = components['schemas']['FileNode']

/** Ответ браузера каталогов: текущая папка, родительская и записи */
export type BrowseResult = components['schemas']['BrowseResult']

/** Запись браузера каталогов: папка или диск */
export type BrowseEntry = components['schemas']['BrowseEntry']

/** Вид версии агента или инструмента: none, fixed, release-table, metadata */
export type VersionKind = components['schemas']['VersionKind']

/** Выпуск каталога для выбора версии */
export type ReleaseEntry = components['schemas']['ReleaseEntry']

/** Агент каталога движка (GET /catalog) */
export type AgentEntry = components['schemas']['AgentEntry']

/** Инструмент каталога движка: схема параметров и выпуски */
export type ToolEntry = components['schemas']['ToolEntry']

/** Каталог агентов и инструментов движка */
export type Catalog = components['schemas']['Catalog']

// ——— Мастер первого запуска (SC-23, FR-ONB-01..08) ——————————————————

/** Статус шага мастера */
export type OnboardingStepStatus =
  components['schemas']['OnboardingStepView']['status']

/** Состояние шага в настройках */
export type OnboardingStepState = components['schemas']['StepState']

/** Состояние мастера (settings.onboarding) */
export type OnboardingState = components['schemas']['OnboardingState']

/** Шаг мастера с живыми фактами из кеша «Доктора» */
export type OnboardingStepView = components['schemas']['OnboardingStepView']

/** Ответ GET /onboarding */
export type OnboardingView = components['schemas']['OnboardingView']

// ——— Конвейер сборки образа (T-2.3.2/3/5) ——————————————————————————

/** Строка проверки образа из сценария `check-result` */
export type CheckResult = components['schemas']['CheckResult']

/** Ассет кита в предпроверке: цель, хеш, размер и наличие в кэше хоста */
export type BuildAsset = components['schemas']['BuildAsset']

/** Отчёт о последней сборке образа (`report.json`) */
export type BuildReport = components['schemas']['BuildReport']

/** Предпроверка перед сборкой */
export type PreflightReport = components['schemas']['PreflightReport']

// ——— Шаблоны и тары (T-2.3.6..10) ——————————————————————————————————

/** Шаблон хранилища sbx с образами библиотеки и песочницами */
export type TemplateView = components['schemas']['TemplateView']

/** Паспорт выпуска тара (5.9.1); значений ключей в нём нет */
export type TarPassport = components['schemas']['TarPassport']

/** Тар шаблона в каталоге `.studio/dist/` текущей библиотеки */
export type TarView = components['schemas']['TarView']

/** Итог удаления тара раздачи: имя файла, признак удаления и ошибка (T-3.12.14) */
export type TarRemoveResult = components['schemas']['TarRemoveResult']

/** Тело POST удаления шаблона: ссылка на шаблон */
export type TemplateRemoveBody = components['schemas']['TemplateRemoveBody']

/** Тело POST импорта тара: абсолютный путь к файлу */
export type TemplateImportBody = components['schemas']['TemplateImportBody']

// Этап 3, первая волна: до регенерации схемы (10.39, 10.40)

/** Тело POST копирования тара в папку (T-3.5.1): папка и подтверждение синхронизируемой папки */
export type TarCopyBody = components['schemas']['TarCopyBody']

/** Тело POST публикации таров в GitHub Release (T-3.5.2) */
export type TarPublishBody = components['schemas']['TarPublishBody']

/** Состояние GitHub CLI для публикации релиза (GET /release/status) */
export type ReleaseStatus = components['schemas']['ReleaseStatus']

/** Архив кита текущего рендера в папке раздачи (POST /images/{id}/kit/zip, T-3.5.3) */
export type KitZipView = components['schemas']['KitZipView']

/** Тело POST публикации кита v3 в OCI-хранилище (POST /images/{id}/kit/publish, T-3.1.10) */
export type KitPublishBody = components['schemas']['KitPublishBody']

/** Строка истории сборок китов (GET /builds, T-3.5.4/3.5.5) */
export type BuildRecord = components['schemas']['BuildRecord']

/** Материал сборки: источник и его digest */
export type BuildMaterial = components['schemas']['BuildMaterial']

/** Вложение записи сборки: digest и тип содержимого */
export type BuildAttachment = components['schemas']['BuildAttachment']

/** Подробности записи истории сборок (GET /builds/{ref}) */
export type BuildRecordDetail = components['schemas']['BuildRecordDetail']

/** Тело POST экспорта записи сборки в папку */
export type BuildExportBody = components['schemas']['BuildExportBody']

/** Итог экспорта записи сборки: путь сохранённого файла */
export type BuildExportResult = components['schemas']['BuildExportOut']

// ——— Профили запуска (T-2.4, FR-PRF-01, FR-PRF-06) ——————————————————

/** Профиль запуска `profiles/<id>.yaml` (5.3); значения по умолчанию из таблицы */
export type Profile = components['schemas']['Profile']

/** Тело POST/PUT: поля профиля без служебных createdAt и updatedAt */
export type ProfileRequest = components['schemas']['ProfileRequest-Input']

/** Тело POST /profiles/{id}/duplicate: новый идентификатор и заголовок */
export type ProfileDuplicateBody = components['schemas']['ProfileDuplicateBody']

/** Ссылка на библиотеку в файле экспорта профиля */
export type ProfileLibraryRef = components['schemas']['ProfileLibraryRef']

/** Файл экспорта профиля (FR-PRF-12): без пароля сервера */
export type ProfileExport = components['schemas']['ProfileExport-Output']

/** Тело POST /profiles/import: документ файла и необязательный новый id */
export type ProfileImportBody = components['schemas']['ProfileImportBody']

/** Итог импорта профиля: профиль с живыми фактами и предупреждения */
export type ProfileImportResult = components['schemas']['ProfileImportResult']

/** Итог экспорта в sbxenv.yaml: текст файла и перечень ограничений */
export type SbxenvExport = components['schemas']['SbxenvExport']

/** Тело POST /profiles/{id}/switch-release: новая версия образа (FR-REG-17) */
export type ProfileSwitchReleaseBody =
  components['schemas']['ProfileSwitchReleaseBody']

/** Живое состояние песочницы профиля из `sbx ls` */
export type SandboxState = components['schemas']['SandboxState']

/** Профиль и живые факты: состояние песочницы и адрес сервера агента */
export type ProfileView = components['schemas']['ProfileView']

/** Нечитаемый файл профиля: имя файла и код ошибки (T-3.13.31) */
export type UnreadableProfileFile =
  components['schemas']['UnreadableProfileFile']

/** Список профилей с живыми фактами и перечнем нечитаемых файлов */
export type ProfileList = components['schemas']['ProfileList']

/** Публикация порта профиля на 127.0.0.1: порт песочницы и порт хоста */
export type ProfilePort = components['schemas']['ProfilePort']

/** Итог генерации или замены пароля сервера (без значения) */
export type PasswordInfo = components['schemas']['PasswordInfo']

/** Значение пароля сервера для показа и копирования */
export type PasswordValue = components['schemas']['PasswordValue']

/** Место хранения пароля: хранилище ОС, память службы или файл профиля */
export type PasswordSource = components['schemas']['PasswordSource']

/** Режим хранения пароля в профиле */
export type CredentialRef = components['schemas']['CredentialRef']

/** Режим песочницы профиля: сервер, терминал или только запустить */
export type SandboxMode = components['schemas']['SandboxMode']

/** Доступ к хранилищу навыков */
export type SkillsMode = components['schemas']['SkillsMode']

/** Клиент, открываемый после запуска */
export type OpenClient = components['schemas']['OpenClient']

/** Место ярлыка профиля: рабочий стол или меню «Пуск» */
export type ShortcutLocation = components['schemas']['ShortcutLocation']

/** Ярлык профиля: место и путь файла */
export type ShortcutInfo = components['schemas']['ShortcutInfo']

/** Тело создания ярлыка профиля: место */
export type ShortcutCreateBody = components['schemas']['ShortcutCreateBody']

// ——— Сертификаты библиотеки и песочницы (T-2.7.14/15/17) ———————————————

/** Данные одного сертификата цепочки: субъект, издатель, сроки, отпечаток, вид */
export type CertInfo = components['schemas']['CertInfo']

/** Где используется сертификат: образы и провайдеры библиотеки */
export type CertificateUsage = components['schemas']['CertificateUsage']

/** Сертификат библиотеки в списке: цепочка, сроки, использование, проблема */
export type CertificateView = components['schemas']['CertificateView']

/** Сертификат с содержимым в каноническом PEM */
export type CertificateDetail = components['schemas']['CertificateDetail']

/** Тело импорта сертификата: имя файла и содержимое (PEM, DER или base64-DER) */
export type CertificateImportRequest =
  components['schemas']['CertificateImportRequest']

/** Сертификат песочницы: из образа или установленный вручную */
export type SandboxCertificate = components['schemas']['SandboxCertificate']

/** Тело установки сертификата в песочницу: имя сертификата библиотеки */
export type SandboxCertificateRequest =
  components['schemas']['SandboxCertificateRequest']

/** Сертификаты песочницы: добавленные образом и вручную */
export type SandboxCertificates = components['schemas']['SandboxCertificates']

/** Тело POST /sandboxes/{name}/tls-check: имя провайдера библиотеки */
export type TlsCheckRequest = components['schemas']['TlsCheckRequest']

// ——— Провайдеры библиотеки и песочницы (FR-PRV-01/04) ————————————————

/** Модель провайдера в списке */
export type ProviderModelView = components['schemas']['ProviderModelView']

/** Провайдер библиотеки: описание, ключ, модели, образы и сертификаты */
export type ProviderView = components['schemas']['ProviderView']

/** Активный провайдер песочницы и кандидаты из библиотеки */
export type SandboxProvider = components['schemas']['SandboxProvider']

/** Тело POST /sandboxes/{name}/provider: имя провайдера или null (образ) */
export type ProviderSwitchRequest =
  components['schemas']['ProviderSwitchRequest']

// ——— Пакет 3.8: проверка ключа и модели с сервера (FR-SEC-05, FR-PRV-03) ———

/** Тело POST /sandboxes/{name}/key-check: что проверять — ровно одно поле */
export type KeyCheckBody = components['schemas']['KeyCheckBody']

/** Модель из списка, прочитанного с сервера провайдера */
export type FetchedProviderModel = components['schemas']['FetchedProviderModel']

/** Список моделей с сервера: предложенные и уже записанные у провайдера */
export type ProviderModelsFetched =
  components['schemas']['ProviderModelsFetched']

// ——— render.json: в схеме это dict[str, object], структура — из ядра ———
// (core/sbx_studio/render/manifest.py build_manifest)

/** Хеши входов рендера: образ, группы, провайдер, сертификаты, каталог */
export interface RenderManifestInputs {
  image: string
  groups: Record<string, string>
  provider: { name: string; sha256: string } | null
  certificates: Record<string, string>
  catalog: string
  arch: string
}

/** Ассет кита: цель, адрес, хеш и размер (когда известны) */
export interface RenderManifestAsset {
  target: string
  url: string
  digest: string
  algorithm: string
  size: number | null
}

/** render.json последнего рендера: хеши входов и выходов (10.8) */
export interface RenderManifest {
  schemaVersion: number
  image: { name: string }
  inputs: RenderManifestInputs
  /** Относительный путь файла кита → sha256 содержания */
  outputs: Record<string, string>
  assets: RenderManifestAsset[]
  /**
   * Тексты файлов кита для предпросмотра (аддитивное поле T-3.13.88;
   * ядро может не присылать — тогда доступны только хеши и список изменений)
   */
  contents?: Record<string, string>
}

/** Ревизия рендера для манифеста и файла кита: текущая или предыдущая */
export type RenderRevision = 'current' | 'previous'

/** Файл кита в предпросмотре рендера: содержание, обрезка и двоичность */
export type RenderFile = components['schemas']['RenderFile']

// ——— Этап 3, первая волна: до регенерации схемы (10.38) ——————————————————
// Типы контракта пакета 3.9: правка исходника, состояния образа, действия
// с образом, параметры сборки и очистка песочниц. Поля — camelCase; имена
// совпадают с контрактом ядра и не переименовываются.

/** Тело PUT /library/files/source: текст файла и хеш версии, на которой основана правка */
export type SourcePutRequest = components['schemas']['SourcePutRequest']

/** Входы рендера образа в отчёте сборки: документ, группы, провайдер, сертификаты */
export type SourceInputs = components['schemas']['SourceInputs']

/** Ссылки на образ из библиотеки и песочниц: профили, песочницы, тары, шаблоны */
export type ImageReferences = components['schemas']['ImageReferences']

/** Состояние образа: собран ли, изменён ли после сборки, ссылки и отчёт */
export type ImageState = components['schemas']['ImageState']

/** Тело POST /images/{id}/duplicate: новый идентификатор и необязательный заголовок */
export type ImageDuplicateBody = components['schemas']['ImageDuplicateBody']

/** Тело POST /images/{id}/rename: новый идентификатор */
export type ImageRenameBody = components['schemas']['ImageRenameBody']

/** Признаки действия DELETE /images/{id}: подтверждённое удаление при ссылках */
export interface ImageDeleteOptions {
  confirmReferences?: boolean
}

/** Тело POST /images/{id}/build: создавать ли шаблон и временные подмены версий */
export type BuildRequest = components['schemas']['BuildRequest']

/** Отчёт о сборке с полями этапа 3: подмены, пропуск шаблона и время проверок */
// Отчёт сборки с полями этапа 3: после регенерации схемы совпадает с сгенерированным
// типом; псевдоним оставлен местам, которые использовали его до регенерации.
export type BuildReport3 = BuildReport

/** Строка предпросмотра очистки остановленных песочниц */
export type CleanupItem = components['schemas']['CleanupItem']

/** Предпросмотр очистки остановленных песочниц */
export type CleanupPreview = components['schemas']['CleanupPreview']

/** Тело POST /sandboxes/cleanup: имена выбранных песочниц */
export type SandboxCleanupBody = components['schemas']['SandboxCleanupBody']

// ——— Оповещения обзора (FR-DASH-04, T-3.6.13) ————————————————————————

/** Вид оповещения обзора */
export type AlertKind = components['schemas']['AlertKind']

/** Важность оповещения: предупреждение или сбой */
export type AlertSeverity = components['schemas']['AlertSeverity']

/** Действие оповещения: стабильный код и параметры; маршрут знает интерфейс */
export type AlertAction = components['schemas']['AlertAction']

/** Одно оповещение обзора: вид, важность, текст кодом и действие */
export type Alert = components['schemas']['Alert']

/** Оповещения обзора: строки, непроверенные виды и момент расчёта */
export type AlertsView = components['schemas']['AlertsView']

// ——— Хранилища образов (FR-REG-01…04, 11.5.1) ————————————————————————

/** Хранилище в списке: поля документа, хеш основы и состояние подключения */
export type StoreSummary = components['schemas']['StoreSummary']

/** Способ входа в хранилище; значение ключа не хранится */
export type StoreAuth = components['schemas']['StoreAuth']

/** Блок файлового хранилища: тип и репозиторий */
export type StoreFile = components['schemas']['StoreFile']

/** Вид хранилища: реестр OCI или файловое хранилище */
export type StoreKind = StoreSummary['kind']

/** Способ входа: по учётным данным или анонимно */
export type StoreAuthMethod = StoreAuth['method']

/** Тип файлового хранилища */
export type StoreFileType = StoreFile['type']

/** Тело PUT /stores/{id}: документ формы, хеш основы и необязательный ключ */
export type StorePutRequest = components['schemas']['StorePutRequest']

/** Документ хранилища `stores/<id>.yaml` (11.5.1) */
export interface StoreDocument {
  schema: 1
  title: string
  kind: StoreKind
  endpoint: string
  namespace: string
  pathPrefix?: string
  auth: StoreAuth
  ca?: string
  file?: StoreFile
}

/** Выпуск в каталоге хранилища (GET /stores/{id}/catalog, FR-REG-05) */
export interface CatalogItem {
  image: string
  version: string
  title: string | null
  size: number | null
  createdAt: string | null
  digest: string | null
  reference: string
  /** Шаблон этого выпуска уже есть на этой машине */
  present: boolean
  /** Есть локальная запись о публикации выпуска */
  published: boolean
}

/** Каталог хранилища: выпуски и момент проверки */
export interface StoreCatalog {
  store: string
  checkedAt: string
  items: CatalogItem[]
}

/** Тело POST /stores/{id}/fetch: импорт выпуска (FR-REG-07) */
export interface StoreFetchBody {
  image: string
  version: string
}

/** Тело POST /stores/{id}/publish: публикация выпуска (FR-REG-06) */
export interface StorePublishBody {
  image: string
  version?: string
  replace?: boolean
  confirmedTag?: string
}

/** Паспорт выпуска в реестре или файловом хранилище (11.5.2) */
export interface ReleasePassport {
  schema: number
  image: string
  version: string
  title: string
  agentKind: string
  agentRelease: string | null
  serverPort: number | null
  networkAllow: string[]
  env: string[]
  provider: string | null
  certificates: string[]
  sbxVersion: string | null
  librarySchema: number | null
  createdAt: string | null
  size: number | null
  sha256: string | null
}

/** Предпросмотр публикации: что уйдёт в выпуск (FR-REG-12) */
export interface StorePublishPreview {
  store: string
  storeTitle: string | null
  image: string
  version: string
  title: string
  anonymous: boolean
  passport: ReleasePassport
}

/** Паспорт выпуска хранилища до импорта и источник выпуска (T-3.13.89) */
export interface StoreReleasePassport {
  store: string
  storeTitle: string | null
  reference: string
  digest: string | null
  passport: ReleasePassport
}

/** Тело POST /stores/{id}/use: образ, версия и замена образа (T-3.13.89) */
export interface StoreUseBody {
  image: string
  version: string
  replace?: boolean
}

/** Тело POST /catalog/launch: запуск выпуска из каталога одной операцией (FR-REG-15) */
export interface CatalogLaunchBody {
  storeId: string
  image: string
  version: string
}

/** Итог создания или обновления образа библиотеки по выпуску реестра */
export interface StoreUseResult {
  store: string
  image: string
  version: string
  reference: string
  digest: string | null
  created: boolean
  updated: boolean
  /** Предупреждения после основной записи (например, запись о запуске не сохранена) */
  warnings?: Issue[]
}

/** Состояние публикации выпуска (GET /publications, FR-REG-09) */
export interface PublicationView {
  store: string
  storeTitle: string | null
  image: string
  version: string
  title: string | null
  reference: string
  digest: string | null
  size: number | null
  publishedAt: string
  /** Образ изменён после публикации */
  stale: boolean
}

// ——— Профиль компании в хранилище (FR-REG-14, SC-35, T-3.14.16) ——————

/** Сведения о профиле компании в хранилище (GET .../company-profile) */
export type CompanyProfileSummary =
  components['schemas']['CompanyProfileSummary']

/** Одно изменение предпросмотра профиля компании: сейчас → станет */
export type CompanyChange = components['schemas']['CompanyChange']

/** Предпросмотр применения профиля компании (GET .../company-profile/preview) */
export type CompanyApplyPreview = components['schemas']['CompanyApplyPreview']

/** Ресурсы песочниц по умолчанию (Settings.companyProfile, 5.4) */
export type DefaultResources = components['schemas']['DefaultResources']

// ——— Журнал и события: в схеме OpenAPI их нет ————————————————————————

export type LogStream = 'stdout' | 'stderr' | 'core'

export type LogLevel = 'debug' | 'info' | 'warning' | 'error'

export interface LogLine {
  line: number
  ts: string
  stream: LogStream
  level: LogLevel
  text: string
}

/** `next` — с какой строки читать дальше; 0 — журнал кончился */
export interface LogPage {
  lines: LogLine[]
  next: number
}

/** Виды событий шины (10.6.5); `notify` и `system.status` ядро не шлёт */
export type EventKind =
  | 'op.updated'
  | 'op.log'
  | 'library.changed'
  | 'sandbox.updated'
  | 'sandboxes.changed'
  | 'templates.changed'
  | 'secrets.changed'
  | 'approval.updated'
  | 'login'
  | 'daemon.log'
  | 'pty.changed'
  | 'store.catalog_progress'

/**
 * Событие шины (10.6.5); `op` — идентификатор операции для событий операции.
 * В ядре — EventEnvelope; `data` приходит как объект-параметры, получатель
 * сужает тип по `kind`.
 */
export interface SbxEvent {
  seq: number
  ts: string
  kind: EventKind
  op?: string
  data: unknown
}

/** Сообщения управления протокола WebSocket */
export type WsServerMessage =
  { type: 'pong' } | { type: 'reset'; data: { from: number } } | SbxEvent

export interface WsClientMessage {
  type: 'subscribe' | 'unsubscribe' | 'ping'
  topics?: string[]
}
