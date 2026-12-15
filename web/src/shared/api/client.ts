import createClient from 'openapi-fetch'

import type { paths } from './schema'
import type {
  ErrorBody,
  LogPage,
  Operation,
  OperationList,
  SbxEvent,
  Settings,
  SettingsPatch,
  SystemStatus,
  WsClientMessage,
  WsServerMessage,
} from './contracts'

/** Ошибка API: тело `{ error: ErrorBody }` (10.9) */
export class ApiError extends Error {
  readonly status: number
  readonly body: ErrorBody

  constructor(status: number, body: ErrorBody) {
    super(body.technical || body.code)
    this.name = 'ApiError'
    this.status = status
    this.body = body
  }
}

const asErrorBody = (value: unknown): ErrorBody => {
  const envelope = value as { error?: ErrorBody } | null
  return (
    envelope?.error ?? {
      code: 'api.unknown',
      technical: JSON.stringify(value ?? null),
      details: [],
      hints: [],
    }
  )
}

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

/** Поверхность API: одна реализация для HTTP, другая — для режима-заглушки */
export interface SbxApi {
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
  getOperation(id: string): Promise<Operation>
  cancelOperation(id: string): Promise<Operation>
  logPage(id: string, from: number, limit?: number): Promise<LogPage>
  /** Журнал как текст — для скачивания файла (FR-OPS-02) */
  logText(id: string): Promise<string>
  /** Подключение потока событий */
  connectEvents(): EventsConnection
}

// Cookie сессии отправляется с каждым запросом того же источника
const REQUEST_INIT = { credentials: 'same-origin' } as const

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
  let topics: string[] = []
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
      topics = [...next]
      if (ws?.readyState === WebSocket.OPEN) {
        send({ type: 'unsubscribe', topics })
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
  const client = createClient<paths>({ credentials: 'same-origin' })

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

  return {
    mode: 'http',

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
  }
}
