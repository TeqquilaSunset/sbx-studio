import createClient from 'openapi-fetch'

import { createHttpAlertsApi, type AlertsApi } from './domains/alerts'
import {
  createHttpCertificatesApi,
  type CertificatesApi,
} from './domains/certificates'
import { createCatalogHttp, type CatalogDomain } from './domains/catalog'
import {
  createHttpDiagnosticsApi,
  createHttpDiskApi,
  type DiagnosticsApi,
  type DiskApi,
} from './domains/diagnostics'
import { createHttpLoginApi } from './domains/login'
import type { LoginApi } from './domains/login'
import { createHttpMaintenanceApi } from './domains/maintenance'
import type { MaintenanceApi } from './domains/maintenance'
import { createHttpOnboardingApi } from './domains/onboarding'
import type { OnboardingApi } from './domains/onboarding'
import { createHttpBuildsApi } from './domains/builds'
import type { BuildsApi } from './domains/builds'
import { createHttpDistributionApi } from './domains/distribution'
import type { DistributionApi } from './domains/distribution'
import { createHttpEnvironmentApi } from './domains/environment'
import type { EnvironmentApi } from './domains/environment'
import { createHttpPipelineApi } from './domains/pipeline'
import type { PipelineApi } from './domains/pipeline'
import { createHttpProfilesApi } from './domains/profiles'
import type { ProfilesApi } from './domains/profiles'
import { createHttpProvidersApi } from './domains/providers'
import type { ProvidersApi } from './domains/providers'
import { createHttpSystemApi } from './domains/system'
import type { SystemApi } from './domains/system'
import { createHttpSecretsApi } from './domains/secrets'
import type { SecretsApi } from './domains/secrets'
// --- пакет 3.6: настройки sbx ---
import {
  createHttpSbxSettingsApi,
  type SbxSettingsApi,
} from './domains/sbx-settings'
import { createHttpSkillsApi } from './domains/skills'
import type { SkillsApi } from './domains/skills'
import { createHttpMcpApi } from './domains/mcp'
import type { McpApi } from './domains/mcp'
// --- пакет 3.3: встроенный терминал ---
import { createHttpPtyApi } from './domains/pty'
import type { PtyApi } from './domains/pty'
import { createHttpStoresApi } from './domains/stores'
import type { StoresApi } from './domains/stores'
import { createHttpVolumesApi } from './domains/volumes'
import type { VolumesApi } from './domains/volumes'
import {
  createHttpNetworkRulesApi,
  type NetworkRulesApi,
} from './domains/network-rules'
import {
  createHttpNetworkInspectApi,
  type NetworkInspectApi,
} from './domains/network-inspect'
import {
  createHttpNetworkPolicyApi,
  type NetworkPolicyApi,
} from './domains/network-policy'
// --- пакет 3.2: входящие разрешения ---
import {
  createHttpNetworkApprovalsApi,
  type NetworkApprovalsApi,
} from './domains/network-approvals'
import { createHttpSandboxesApi, type SandboxesApi } from './domains/sandboxes'
import { ApiError, asErrorBody } from './errors'
import type { components, paths } from './schema'
import type {
  BrowseResult,
  CurrentLibraryOut,
  DocumentEnvelope,
  DocumentSummary,
  FileNode,
  ImageDeleteOptions,
  ImageDuplicateBody,
  ImageRenameBody,
  ImageState,
  LibraryCreateRequest,
  LibraryOut,
  LogPage,
  Operation,
  OperationList,
  RenderFile,
  RenderManifest,
  RenderRevision,
  SbxEvent,
  Settings,
  SettingsPatch,
  SourceFile,
  SourcePutRequest,
  SystemStatus,
  ValidateOut,
  WsClientMessage,
  WsServerMessage,
} from './contracts'

export { ApiError } from './errors'

/** Состояние соединения потока событий */
export type EventConnectionState = 'connecting' | 'open' | 'closed'

export interface EventsHandlers {
  onEvent: (event: SbxEvent) => void
  /** Сервер сообщил, что буфер не покрывает разрыв: перечитать состояние и журналы */
  onReset: (fromSeq: number) => void
  onStateChange: (state: EventConnectionState) => void
}

export interface EventsConnection {
  connect(): void
  /** Темы подписки; применяется и к переподключениям */
  setTopics(topics: string[]): void
  ping(): void
  close(): void
  getLastSeq(): number | null
  setHandlers(handlers: EventsHandlers): void
}

/** Поверхность API: одна реализация для HTTP, другая — для режима-заглушки.
 * Домены расширяют её своими методами (каталог — domains/catalog, диагностика —
 * domains/diagnostics, вход — domains/login, песочницы — domains/sandboxes,
 * мастер первого запуска — domains/onboarding). */
export interface SbxApi
  extends
    CatalogDomain,
    DiagnosticsApi,
    // --- пакет 3.6: место, скорость, журнал, архив ---
    DiskApi,
    LoginApi,
    MaintenanceApi,
    SandboxesApi,
    OnboardingApi,
    NetworkRulesApi,
    NetworkInspectApi,
    NetworkPolicyApi,
    // --- пакет 3.2: входящие разрешения ---
    NetworkApprovalsApi,
    PipelineApi,
    BuildsApi,
    DistributionApi,
    ProfilesApi,
    ProvidersApi,
    SystemApi,
    CertificatesApi,
    EnvironmentApi,
    SecretsApi,
    SkillsApi,
    // --- пакет 3.7: MCP-серверы ---
    McpApi,
    // --- пакет 3.3: встроенный терминал ---
    PtyApi,
    // --- пакет 3.6: настройки sbx ---
    SbxSettingsApi,
    StoresApi,
    VolumesApi,
    AlertsApi {
  readonly mode: 'http' | 'mock'
  /** Обмен билета на сессию (10.4.1); бросает ApiError при отказе */
  exchangeTicket(ticket: string): Promise<void>
  /** Проверка входа: true — сессия есть; false — нет (401) */
  checkSession(): Promise<boolean>
  systemStatus(): Promise<SystemStatus>
  /** Настройки приложения (FR-APP-02, 5.4) */
  getSettings(): Promise<Settings>
  /** Частичное обновление настроек; возвращает сохранённые целиком */
  patchSettings(patch: SettingsPatch): Promise<Settings>
  listOperations(limit?: number): Promise<Operation[]>
  /** Список операций с метаданными: новые сверху и число нечитаемых записей истории */
  listOperationsWithMeta(limit?: number): Promise<OperationList>
  getOperation(id: string): Promise<Operation>
  cancelOperation(id: string): Promise<Operation>
  /** Повтор операции с теми же параметрами; имя — подтверждение для удаления (FR-OPS-05) */
  repeatOperation(id: string, confirmName?: string | null): Promise<Operation>
  logPage(id: string, from: number, limit?: number): Promise<LogPage>
  /** Журнал как текст — для скачивания файла (FR-OPS-02) */
  logText(id: string): Promise<string>
  /** Подключение потока событий */
  connectEvents(): EventsConnection

  // ——— Библиотеки образов (FR-LIB-01) ————————————————————————————————

  /** Список подключённых библиотек: `isCurrent` отмечает текущую */
  listLibraries(): Promise<LibraryOut[]>
  /** Создать библиотеку (`create: true`) или подключить существующую */
  createOrAttachLibrary(request: LibraryCreateRequest): Promise<LibraryOut>
  /** Переименовать запись; последнюю из списка убрать нельзя (409) */
  renameLibrary(id: string, name: string): Promise<LibraryOut>
  /** Убрать библиотеку из списка; файлы на диске не трогаются */
  removeLibrary(id: string): Promise<void>
  /** Текущая библиотека: свойства, манифест и счётчики сущностей */
  currentLibrary(): Promise<CurrentLibraryOut>
  /** Дерево файлов текущей библиотеки (GET /library/files) */
  libraryFiles(): Promise<FileNode>
  /** Исходник файла библиотеки: groups/<имя>.yaml, images/<имя>.yaml */
  libraryFileSource(path: string): Promise<SourceFile>
  /** Сохранить исходник файла (FR-LIB-07): разбор, проверка, запись с baseHash */
  saveFileSource(body: SourcePutRequest): Promise<SourceFile>
  /** Синхронная проверка всех файлов библиотеки (FR-LIB-05) */
  validateLibrary(): Promise<ValidateOut>
  /** Браузер каталогов для выбора папки библиотеки */
  browseDirectories(path?: string): Promise<BrowseResult>

  // ——— Сетевые группы (FR-LIB-03/04) ——————————————————————————————————

  /** Список групп текущей библиотеки */
  listNetworkGroups(): Promise<DocumentSummary[]>
  /** Документ группы с хешем (для сохранения с проверкой baseHash) */
  readNetworkGroup(id: string): Promise<DocumentEnvelope>
  /** Сохранить группу; новое имя файла создаёт документ */
  saveNetworkGroup(
    id: string,
    document: object,
    baseHash?: string,
  ): Promise<DocumentEnvelope>
  /** Удалить группу; при ссылках — 409 network.group_in_use */
  deleteNetworkGroup(id: string): Promise<void>

  // ——— Образы (FR-IMG-…) ——————————————————————————————————————————————

  /** Список образов текущей библиотеки */
  listImages(): Promise<DocumentSummary[]>
  /** Документ образа с хешем (для сохранения с проверкой baseHash) */
  readImage(id: string): Promise<DocumentEnvelope>
  /** Сохранить образ */
  saveImage(
    id: string,
    document: object,
    baseHash?: string,
  ): Promise<DocumentEnvelope>
  /**
   * Запустить проверку образа: 202 и операция `image.validate`.
   * Список проблем — в `error.details` завершённой операции.
   */
  submitImageValidate(id: string): Promise<Operation>
  /**
   * Запустить предпросмотр рендера: 202 и операция `image.render`.
   * Результат читается после завершения — readImageRenderManifest.
   */
  submitImageRender(id: string): Promise<Operation>
  /**
   * render.json рендера: текущего или предыдущего (GET .../render/manifest).
   * Рендера не было — 404 render.not_rendered, предыдущего нет — render.previous_missing
   */
  readImageRenderManifest(
    id: string,
    revision?: RenderRevision,
  ): Promise<RenderManifest>
  /** Файл кита из рендера: содержание, обрезка, двоичность (GET .../render/file) */
  readImageRenderFile(
    id: string,
    path: string,
    revision?: RenderRevision,
  ): Promise<RenderFile>
  /** Состояния образов: собран ли, расходится ли состав, ссылки и отчёт */
  listImageStates(): Promise<ImageState[]>
  /** Состояние образа; неизвестный — 404 render.image_not_found */
  readImageState(id: string): Promise<ImageState>
  /** Дублировать образ: копия документа без отчётов и кеша */
  duplicateImage(
    id: string,
    body: ImageDuplicateBody,
  ): Promise<DocumentEnvelope>
  /** Переименовать образ: новый идентификатор файла и документа */
  renameImage(id: string, body: ImageRenameBody): Promise<DocumentEnvelope>
  /** Удалить образ; при ссылках — 409 image.in_use, с confirmReferences — удалить */
  deleteImage(id: string, options?: ImageDeleteOptions): Promise<void>
}

// Cookie сессии отправляется с каждым запросом того же источника; для
// методов, меняющих состояние, ядро требует заголовок `X-Sbx-Studio: 1`
// (10.4.2, защита от межсайтовых запросов) — он идёт со всеми запросами.
const REQUEST_INIT = { credentials: 'same-origin' } as const

// Маршруты этапа 3 до регенерации схемы (10.38): вызов без типов схемы ядра.
// После появления маршрутов в schemas/openapi.json (gen:api) обёртка уходит.
interface RawCallResult {
  data?: unknown
  error?: unknown
  response: Response
}

interface RawClient {
  GET(path: string, init?: Record<string, unknown>): Promise<RawCallResult>
  POST(path: string, init?: Record<string, unknown>): Promise<RawCallResult>
  PUT(path: string, init?: Record<string, unknown>): Promise<RawCallResult>
  DELETE(path: string, init?: Record<string, unknown>): Promise<RawCallResult>
}

// Документ формы: типы полей знает экран; схема ядра ждёт карту JsonValue
type JsonMap = components['schemas']['DocumentPutRequest']['document']

// ---------------------------------------------------------------------------
// Поток событий: WebSocket с переподключением и догоном по `since` (10.6.5)
// ---------------------------------------------------------------------------

const RECONNECT_BASE_MS = 500
const RECONNECT_MAX_MS = 15_000
const KEEPALIVE_MS = 25_000

export function createEventsConnection(
  openSocket: (url: string) => WebSocket,
): EventsConnection {
  let ws: WebSocket | null = null
  let lastSeq: number | null = null
  let attempts = 0
  // Каркас подписывается на все события: пустой набор тем у ядра означает
  // «не доставлять ничего» (events/bus.py interested), «*» — все виды (10.6.5)
  let topics: string[] = ['*']
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let keepaliveTimer: ReturnType<typeof setInterval> | null = null
  let closedByUser = false
  const handlers: EventsHandlers = {
    onEvent: () => {},
    onReset: () => {},
    onStateChange: () => {},
  }

  const notify = (state: EventConnectionState) => {
    handlers.onStateChange(state)
  }

  const clearTimers = () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    if (keepaliveTimer) {
      clearInterval(keepaliveTimer)
      keepaliveTimer = null
    }
  }

  const send = (message: WsClientMessage) => {
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message))
    }
  }

  const connect = () => {
    if (closedByUser || ws) return
    clearTimers()
    notify('connecting')
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const since = lastSeq === null ? '' : String(lastSeq)
    ws = openSocket(
      `${proto}//${window.location.host}/api/v1/events?since=${since}`,
    )

    ws.onopen = () => {
      attempts = 0
      notify('open')
      send({ type: 'subscribe', topics })
      keepaliveTimer = setInterval(() => send({ type: 'ping' }), KEEPALIVE_MS)
    }

    ws.onmessage = (messageEvent) => {
      let parsed: WsServerMessage
      try {
        parsed = JSON.parse(String(messageEvent.data)) as WsServerMessage
      } catch {
        return
      }
      if ('type' in parsed) {
        if (parsed.type === 'reset') {
          const from = parsed.data.from
          if (typeof from === 'number') {
            lastSeq = from
            handlers.onReset(from)
          }
        }
        // pong игнорируется: связь подтверждена самим получением
        return
      }
      if ('kind' in parsed && typeof parsed.seq === 'number') {
        // События применяются по порядку; повтор с тем же seq игнорируем
        if (lastSeq !== null && parsed.seq <= lastSeq) return
        lastSeq = parsed.seq
        handlers.onEvent(parsed)
      }
    }

    ws.onclose = (closeEvent) => {
      ws = null
      clearTimers()
      notify('connecting')
      // Медленному клиенту сервер закрывает сокет кодом 1013 — переподключаемся
      // с последним seq почти сразу; остальные разрывы — экспоненциальная пауза
      const delay =
        closeEvent.code === 1013
          ? RECONNECT_BASE_MS
          : Math.min(RECONNECT_BASE_MS * 2 ** attempts, RECONNECT_MAX_MS)
      attempts += 1
      if (!closedByUser) {
        reconnectTimer = setTimeout(connect, delay)
      }
    }
  }

  return {
    connect,
    setTopics(next: string[]) {
      const previous = topics
      topics = [...next]
      if (ws?.readyState === WebSocket.OPEN) {
        send({ type: 'unsubscribe', topics: previous })
        send({ type: 'subscribe', topics })
      }
    },
    ping() {
      send({ type: 'ping' })
    },
    close() {
      closedByUser = true
      clearTimers()
      ws?.close()
      ws = null
      notify('closed')
    },
    getLastSeq: () => lastSeq,
    setHandlers(next: EventsHandlers) {
      handlers.onEvent = next.onEvent
      handlers.onReset = next.onReset
      handlers.onStateChange = next.onStateChange
    },
  }
}

// ---------------------------------------------------------------------------
// Клиент HTTP на openapi-fetch
// ---------------------------------------------------------------------------

/** Клиент HTTP: openapi-fetch с типами из схемы ядра (gen:api) */
export function createHttpApi(): SbxApi {
  const client = createClient<paths>({
    credentials: 'same-origin',
    headers: { 'X-Sbx-Studio': '1' },
  })

  // Типы ответов уже зафиксированы схемой; unwrap проверяет конверт ошибки
  const unwrap = async <T>(
    call: () => Promise<{
      data?: unknown
      error?: unknown
      response: Response
    }>,
  ): Promise<T> => {
    const { data, error, response } = await call()
    if (error !== undefined || !response.ok) {
      throw new ApiError(response.status, asErrorBody(error))
    }
    return data as T
  }

  const raw = client as unknown as RawClient

  const login = createHttpLoginApi({ client, unwrap })

  const catalogHttp = createCatalogHttp(
    () => client.GET('/api/v1/catalog', REQUEST_INIT),
    unwrap,
  )

  return {
    ...login,
    mode: 'http',

    // Домен «Доктор»: разворачивание ответов — общий unwrap этого клиента
    ...createHttpDiagnosticsApi(client, unwrap),
    // Домен обслуживания sbx: выход, обновление, сброс (пакет 3.6)
    ...createHttpMaintenanceApi({ client, unwrap }),

    // --- пакет 3.6: место, скорость, журнал, архив ---
    ...createHttpDiskApi(client, unwrap),

    // Домен песочниц: список, карточка и порты — только чтение
    ...createHttpSandboxesApi({ client, unwrap }),
    // Домен «Мастер первого запуска»
    ...createHttpOnboardingApi({ client, unwrap }),
    // Домен конвейера сборки образа
    ...createHttpPipelineApi({ client, unwrap }),
    // Домен истории сборок китов
    ...createHttpBuildsApi({ client, unwrap }),
    // Домен шаблонов и таров
    ...createHttpDistributionApi({ client, unwrap }),
    // Домен профилей запуска
    ...createHttpProfilesApi({ client, unwrap }),
    // Домен провайдеров: список, активный провайдер песочницы, переключение
    ...createHttpProvidersApi({ client, unwrap }),
    // Домен ресурсов машины и занятости песочниц (T-3.14.13)
    ...createHttpSystemApi({ client, unwrap }),
    // Домен сертификатов библиотеки и песочницы
    ...createHttpCertificatesApi({ client, unwrap }),
    // Домен переменных окружения: переменные образа и песочницы
    ...createHttpEnvironmentApi({ client, unwrap }),
    // Домен ключей: список, запись и удаление
    ...createHttpSecretsApi({ client, unwrap }),
    // Домен навыков агентов: список, импорт с предпросмотром, операции
    ...createHttpSkillsApi({ client, unwrap }),
    // Домен MCP-серверов: список, карточка, регистрация, подключение и OAuth
    ...createHttpMcpApi({ client, unwrap }),
    // Домен встроенного терминала: сеансы песочницы и подключение по WebSocket
    ...createHttpPtyApi({ client, unwrap }),
    // Домен хранилищ образов: список, документ, удаление и проверка соединения
    ...createHttpStoresApi({ client, unwrap }),
    // Домен томов: список, карточка и удаление
    ...createHttpVolumesApi({ client, unwrap }),
    // Домен оповещений обзора: блок «Требует внимания»
    ...createHttpAlertsApi({ client, unwrap }),

    // --- пакет 3.6: настройки sbx (таблица, изменение, сброс, путь к реестру)
    ...createHttpSbxSettingsApi(client, unwrap),

    // Домен сети: хосты образа, правила песочницы, журнал, политика
    ...createHttpNetworkRulesApi({ client, unwrap }),
    // Домен проверки сети: «что если», подробности правила, профили (пакет 3.2)
    ...createHttpNetworkInspectApi({ client, unwrap }),
    // Домен глобальной политики: смена режима и применение (пакет 3.2)
    ...createHttpNetworkPolicyApi({ client, unwrap }),

    // --- пакет 3.2: входящие разрешения (список, карточка, ответ) ---
    ...createHttpNetworkApprovalsApi({ client, unwrap }),

    getCatalog: catalogHttp.getCatalog,

    async exchangeTicket(ticket: string) {
      await unwrap(() =>
        client.POST('/api/v1/auth/session', {
          ...REQUEST_INIT,
          body: { ticket },
        }),
      )
    },

    async checkSession() {
      const { response } = await client.GET(
        '/api/v1/auth/session',
        REQUEST_INIT,
      )
      if (response.status === 401) return false
      if (!response.ok) {
        throw new ApiError(
          response.status,
          asErrorBody(await response.json().catch(() => null)),
        )
      }
      return true
    },

    async systemStatus() {
      return unwrap<SystemStatus>(() =>
        client.GET('/api/v1/system/status', REQUEST_INIT),
      )
    },

    async getSettings() {
      return unwrap<Settings>(() =>
        client.GET('/api/v1/settings', REQUEST_INIT),
      )
    },

    async patchSettings(patch: SettingsPatch) {
      return unwrap<Settings>(() =>
        client.PATCH('/api/v1/settings', {
          ...REQUEST_INIT,
          body: patch,
        }),
      )
    },

    async listOperations(limit = 50) {
      const data = await unwrap<OperationList>(() =>
        client.GET('/api/v1/operations', {
          ...REQUEST_INIT,
          params: { query: { limit } },
        }),
      )
      return data.items
    },

    async listOperationsWithMeta(limit = 50) {
      return unwrap<OperationList>(() =>
        client.GET('/api/v1/operations', {
          ...REQUEST_INIT,
          params: { query: { limit } },
        }),
      )
    },

    async getOperation(id) {
      return unwrap<Operation>(() =>
        client.GET('/api/v1/operations/{op_id}', {
          ...REQUEST_INIT,
          params: { path: { op_id: id } },
        }),
      )
    },

    async cancelOperation(id) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/operations/{op_id}/cancel', {
          ...REQUEST_INIT,
          params: { path: { op_id: id } },
        }),
      )
    },

    async repeatOperation(id, confirmName) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/operations/{op_id}/repeat', {
          ...REQUEST_INIT,
          params: { path: { op_id: id } },
          body: { confirmName: confirmName ?? null },
        }),
      )
    },

    async logPage(id, from, limit = 1000) {
      // Ответ без format=text — всегда JSON LogPage; вариант text/plain
      // используется только logText; схемой ядро его не описывает
      return unwrap<LogPage>(() =>
        client.GET('/api/v1/operations/{op_id}/log', {
          ...REQUEST_INIT,
          params: { path: { op_id: id }, query: { from, limit } },
        }),
      )
    },

    async logText(id) {
      const url = `/api/v1/operations/${encodeURIComponent(id)}/log?format=text`
      const response = await fetch(url, { credentials: 'same-origin' })
      if (!response.ok) {
        const body = asErrorBody(await response.json().catch(() => null))
        throw new ApiError(response.status, body)
      }
      return response.text()
    },

    connectEvents() {
      return createEventsConnection((url) => new WebSocket(url))
    },

    async listLibraries() {
      return unwrap<LibraryOut[]>(() =>
        client.GET('/api/v1/libraries', REQUEST_INIT),
      )
    },

    async createOrAttachLibrary(request: LibraryCreateRequest) {
      return unwrap<LibraryOut>(() =>
        client.POST('/api/v1/libraries', {
          ...REQUEST_INIT,
          body: request,
        }),
      )
    },

    async renameLibrary(id: string, name: string) {
      return unwrap<LibraryOut>(() =>
        client.PATCH('/api/v1/libraries/{library_id}', {
          ...REQUEST_INIT,
          params: { path: { library_id: id } },
          body: { name },
        }),
      )
    },

    async removeLibrary(id: string) {
      await unwrap<null>(() =>
        client.DELETE('/api/v1/libraries/{library_id}', {
          ...REQUEST_INIT,
          params: { path: { library_id: id } },
        }),
      )
    },

    async currentLibrary() {
      return unwrap<CurrentLibraryOut>(() =>
        client.GET('/api/v1/library', REQUEST_INIT),
      )
    },

    async libraryFiles() {
      return unwrap<FileNode>(() =>
        client.GET('/api/v1/library/files', REQUEST_INIT),
      )
    },

    async libraryFileSource(path: string) {
      return unwrap<SourceFile>(() =>
        client.GET('/api/v1/library/files/source', {
          ...REQUEST_INIT,
          params: { query: { path } },
        }),
      )
    },

    async saveFileSource(body: SourcePutRequest) {
      return unwrap<SourceFile>(() =>
        raw.PUT('/api/v1/library/files/source', {
          ...REQUEST_INIT,
          body,
        }),
      )
    },

    async validateLibrary() {
      return unwrap<ValidateOut>(() =>
        client.POST('/api/v1/library/validate', REQUEST_INIT),
      )
    },

    async browseDirectories(path?: string) {
      return unwrap<BrowseResult>(() =>
        client.GET('/api/v1/browse', {
          ...REQUEST_INIT,
          ...(path === undefined ? {} : { params: { query: { path } } }),
        }),
      )
    },

    async listNetworkGroups() {
      return unwrap<DocumentSummary[]>(() =>
        client.GET('/api/v1/network/groups', REQUEST_INIT),
      )
    },

    async readNetworkGroup(id: string) {
      return unwrap<DocumentEnvelope>(() =>
        client.GET('/api/v1/network/groups/{group_id}', {
          ...REQUEST_INIT,
          params: { path: { group_id: id } },
        }),
      )
    },

    async saveNetworkGroup(id: string, document: object, baseHash?: string) {
      return unwrap<DocumentEnvelope>(() =>
        client.PUT('/api/v1/network/groups/{group_id}', {
          ...REQUEST_INIT,
          params: { path: { group_id: id } },
          body: {
            document: document as JsonMap,
            ...(baseHash === undefined ? {} : { baseHash }),
          },
        }),
      )
    },

    async deleteNetworkGroup(id: string) {
      await unwrap<null>(() =>
        client.DELETE('/api/v1/network/groups/{group_id}', {
          ...REQUEST_INIT,
          params: { path: { group_id: id } },
        }),
      )
    },

    async listImages() {
      return unwrap<DocumentSummary[]>(() =>
        client.GET('/api/v1/images', REQUEST_INIT),
      )
    },

    async readImage(id: string) {
      return unwrap<DocumentEnvelope>(() =>
        client.GET('/api/v1/images/{image_id}', {
          ...REQUEST_INIT,
          params: { path: { image_id: id } },
        }),
      )
    },

    async saveImage(id: string, document: object, baseHash?: string) {
      return unwrap<DocumentEnvelope>(() =>
        client.PUT('/api/v1/images/{image_id}', {
          ...REQUEST_INIT,
          params: { path: { image_id: id } },
          body: {
            document: document as JsonMap,
            ...(baseHash === undefined ? {} : { baseHash }),
          },
        }),
      )
    },

    async submitImageValidate(id: string) {
      // 202 и объект операции; проблемы — в error.details завершённой операции
      return unwrap<Operation>(() =>
        client.POST('/api/v1/images/{image_id}/validate', {
          ...REQUEST_INIT,
          params: { path: { image_id: id } },
        }),
      )
    },

    async submitImageRender(id: string) {
      // 202 и объект операции; результат — после завершения, readImageRenderManifest
      return unwrap<Operation>(() =>
        client.POST('/api/v1/images/{image_id}/render', {
          ...REQUEST_INIT,
          params: { path: { image_id: id } },
        }),
      )
    },

    async readImageRenderManifest(id: string, revision = 'current') {
      return unwrap<RenderManifest>(() =>
        client.GET('/api/v1/images/{image_id}/render/manifest', {
          ...REQUEST_INIT,
          params: { path: { image_id: id }, query: { revision } },
        }),
      )
    },

    async readImageRenderFile(id: string, path: string, revision = 'current') {
      return unwrap<RenderFile>(() =>
        client.GET('/api/v1/images/{image_id}/render/file', {
          ...REQUEST_INIT,
          params: { path: { image_id: id }, query: { path, revision } },
        }),
      )
    },

    async listImageStates() {
      return unwrap<ImageState[]>(() =>
        raw.GET('/api/v1/images/states', REQUEST_INIT),
      )
    },

    async readImageState(id: string) {
      return unwrap<ImageState>(() =>
        raw.GET('/api/v1/images/{image_id}/state', {
          ...REQUEST_INIT,
          params: { path: { image_id: id } },
        }),
      )
    },

    async duplicateImage(id: string, body: ImageDuplicateBody) {
      return unwrap<DocumentEnvelope>(() =>
        raw.POST('/api/v1/images/{image_id}/duplicate', {
          ...REQUEST_INIT,
          params: { path: { image_id: id } },
          body,
        }),
      )
    },

    async renameImage(id: string, body: ImageRenameBody) {
      return unwrap<DocumentEnvelope>(() =>
        raw.POST('/api/v1/images/{image_id}/rename', {
          ...REQUEST_INIT,
          params: { path: { image_id: id } },
          body,
        }),
      )
    },

    async deleteImage(id: string, options?: ImageDeleteOptions) {
      await unwrap<null>(() =>
        raw.DELETE('/api/v1/images/{image_id}', {
          ...REQUEST_INIT,
          params: {
            path: { image_id: id },
            ...(options?.confirmReferences === true
              ? { query: { confirmReferences: true } }
              : {}),
          },
        }),
      )
    },
  }
}
