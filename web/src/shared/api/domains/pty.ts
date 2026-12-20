// Домен псевдотерминала (T-3.3.3, FR-SBX-08): сеансы терминала песочницы —
// открыть или подключиться, список, закрыть и само подключение к выводу по
// WebSocket `/api/v1/pty/sessions/{id}` (10.60). Один интерфейс — две
// реализации: HTTP поверх типизированного клиента ядра и режим-заглушка
// (эхо-оболочка в памяти страницы с теми же строками, что демо-источник ядра).

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type {
  PtyAttachment,
  PtyAttachmentHandlers,
  PtyOpenBody,
  PtySessionKind,
  PtySessionView,
} from '../contracts'
import type { paths } from '../schema'

export type {
  PtyAttachment,
  PtyAttachmentHandlers,
  PtyConnectionState,
  PtyOpenBody,
  PtySessionKind,
  PtySessionView,
  PtyState,
} from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface PtyApi {
  /** Открыть сеанс (201) или подключиться к существующему того же вида (200) */
  openSession(sandbox: string, input?: PtyOpenBody): Promise<PtySessionView>
  /** Сеансы песочницы — открытые и завершённые, не закрытые вручную */
  listSessions(sandbox: string): Promise<PtySessionView[]>
  /** Состояние сеанса */
  getSession(sessionId: string): Promise<PtySessionView>
  /** Закрыть сеанс: Ctrl+C и закрытие без сирот; ответ — последнее состояние */
  closeSession(sessionId: string): Promise<PtySessionView>
  /** Подключение к выводу сеанса: единственное место с `new WebSocket(` после `client.ts` */
  attach(sessionId: string, handlers: PtyAttachmentHandlers): PtyAttachment
}

const DEFAULT_SESSION: PtySessionKind = 'agent'
const DEFAULT_ROWS = 30
const DEFAULT_COLS = 100
const PTY_MAX_SESSIONS = 16
const PTY_REPLAY_CHARS = 65_536

function openBodyWithDefaults(input?: PtyOpenBody): PtyOpenBody {
  return {
    session: input?.session ?? DEFAULT_SESSION,
    rows: input?.rows ?? DEFAULT_ROWS,
    cols: input?.cols ?? DEFAULT_COLS,
  }
}

/** Команда сеанса строками показа — как у внешнего окна терминала */
function commandText(sandbox: string, session: PtySessionKind): string {
  if (session === 'agent') return `sbx run --name ${sandbox}`
  if (session === 'shell') return `sbx exec -it ${sandbox} bash`
  return `sbx exec -it ${sandbox} -- opencode`
}

// ---------------------------------------------------------------------------
// Подключение к сеансу по WebSocket: один сокет без переподключения (его
// решает компонент терминала). Сообщения сервера — ready / output / exit /
// error / pong; клиент шлёт input, resize и ping.
// ---------------------------------------------------------------------------

type PtyServerMessage =
  | { type: 'ready'; session: PtySessionView }
  | { type: 'output'; data: string }
  | { type: 'exit'; code: number | null }
  | { type: 'error'; code: string; params?: Record<string, string> }
  | { type: 'pong' }

/** Адрес сокета сеанса: тот же источник, что у страницы (10.60) */
function ptySocketUrl(sessionId: string): string {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${location.host}/api/v1/pty/sessions/${encodeURIComponent(sessionId)}`
}

/** Подключение к сеансу по WebSocket без переподключений */
export function attachPtySocket(
  sessionId: string,
  handlers: PtyAttachmentHandlers,
): PtyAttachment {
  const socket = new WebSocket(ptySocketUrl(sessionId))
  let closed = false

  const send = (message: unknown) => {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message))
    }
  }

  const notifyClosed = () => {
    if (closed) return
    closed = true
    handlers.onStateChange('closed')
  }

  socket.onmessage = (event) => {
    let message: PtyServerMessage
    try {
      message = JSON.parse(String(event.data)) as PtyServerMessage
    } catch {
      return
    }
    if (message === null || typeof message !== 'object') return
    switch (message.type) {
      case 'ready':
        handlers.onStateChange('open')
        handlers.onReady(message.session)
        break
      case 'output':
        if (typeof message.data === 'string') handlers.onOutput(message.data)
        break
      case 'exit':
        handlers.onExit(typeof message.code === 'number' ? message.code : null)
        break
      case 'error':
        handlers.onError?.(message)
        break
      case 'pong':
        // Ответ на ping: связь подтверждена самим получением
        break
    }
  }

  socket.onclose = () => {
    notifyClosed()
  }

  return {
    sendInput(data: string) {
      send({ type: 'input', data })
    },
    resize(rows: number, cols: number) {
      send({ type: 'resize', rows, cols })
    },
    close() {
      if (closed) return
      closed = true
      socket.close()
      handlers.onStateChange('closed')
    },
  }
}

// ---------------------------------------------------------------------------
// HTTP-реализация домена поверх типизированного клиента ядра
// ---------------------------------------------------------------------------

export interface PtyHttpDeps {
  client: Client<paths>
  unwrap: <T>(
    call: () => Promise<{
      data?: unknown
      error?: unknown
      response: Response
    }>,
  ) => Promise<T>
}

/** HTTP-реализация домена: адреса и разбор ошибок — общие из client.ts */
export function createHttpPtyApi({ client, unwrap }: PtyHttpDeps): PtyApi {
  return {
    openSession(sandbox, input) {
      return unwrap<PtySessionView>(() =>
        client.POST('/api/v1/sandboxes/{name}/pty', {
          params: { path: { name: sandbox } },
          body: openBodyWithDefaults(input),
        }),
      )
    },

    listSessions(sandbox) {
      return unwrap<PtySessionView[]>(() =>
        client.GET('/api/v1/sandboxes/{name}/pty', {
          params: { path: { name: sandbox } },
        }),
      )
    },

    getSession(sessionId) {
      return unwrap<PtySessionView>(() =>
        client.GET('/api/v1/pty/sessions/{session_id}', {
          params: { path: { session_id: sessionId } },
        }),
      )
    },

    closeSession(sessionId) {
      return unwrap<PtySessionView>(() =>
        client.DELETE('/api/v1/pty/sessions/{session_id}', {
          params: { path: { session_id: sessionId } },
        }),
      )
    },

    attach(sessionId, handlers) {
      return attachPtySocket(sessionId, handlers)
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка без ядра: эхо-оболочка в памяти страницы — те же строки,
// что у `DemoTerminalSource` (`pty/source.py`), чтобы демо-режим заглушки и
// ядра и сквозные сценарии показывали одно и то же. `openSession` отдаёт вид
// с `demo: false`; переподключение отдаёт повтор вывода.
// ---------------------------------------------------------------------------

interface MockPtySession {
  view: PtySessionView
  /** Текущая строка ввода до Enter */
  line: string
  /** Накопленный вывод для повтора при подключении (хвост ≤ 65 536) */
  replay: string
  subscribers: Set<PtyAttachmentHandlers>
}

function ptyNotFoundError(sessionId: string): ApiError {
  return new ApiError(404, {
    code: 'pty.session_not_found',
    params: { id: sessionId },
    technical: `mock: terminal session ${sessionId} not found`,
    details: [],
    hints: [],
    output: '',
  })
}

function ptyLimitError(): ApiError {
  return new ApiError(409, {
    code: 'pty.session_limit',
    params: { limit: String(PTY_MAX_SESSIONS) },
    technical: `mock: at most ${PTY_MAX_SESSIONS} terminal sessions are allowed`,
    details: [],
    hints: [],
    output: '',
  })
}

function newPtyId(): string {
  let hex = ''
  for (let index = 0; index < 12; index += 1) {
    hex += Math.floor(Math.random() * 16).toString(16)
  }
  return `pty-${hex}`
}

function initialOutput(sandbox: string, session: PtySessionKind): string {
  if (session === 'shell') return 'sbx-studio demo shell\r\nbash-5.2$ '
  if (session === 'agent') {
    return `✓ sandbox ${sandbox} — started\r\n○ shell — starting in sandbox ${sandbox}\r\nworkspace none\r\nbash-5.2$ `
  }
  return 'OpenCode (demo)\r\nbash-5.2$ '
}

interface CommandResult {
  output: string
  exit: boolean
}

/** Команда оболочки по первому слову строки — как в `DemoTerminalSource` */
function runDemoCommand(line: string): CommandResult {
  const trimmed = line.trim()
  if (trimmed === '') return { output: '', exit: false }
  const word = trimmed.split(/\s+/)[0] ?? ''
  switch (word) {
    case 'help':
      return {
        output: 'help\r\nls\r\npwd\r\nwhoami\r\nclear\r\nexit\r\n',
        exit: false,
      }
    case 'ls':
      return { output: 'app  data  README.md\r\n', exit: false }
    case 'pwd':
      return { output: '/workspace\r\n', exit: false }
    case 'whoami':
      return { output: 'dev\r\n', exit: false }
    case 'clear':
      return { output: '\x1b[2J\x1b[H', exit: false }
    case 'exit':
      return { output: 'logout\r\n', exit: true }
    default:
      return { output: `bash: ${word}: command not found\r\n`, exit: false }
  }
}

function emitMockOutput(session: MockPtySession, text: string) {
  if (text === '') return
  session.replay = (session.replay + text).slice(-PTY_REPLAY_CHARS)
  for (const handlers of session.subscribers) {
    handlers.onOutput(text)
  }
}

/** Ввод в эхо-оболочку: эхо, Backspace, Ctrl+C, команды, выход */
function writeMockInput(session: MockPtySession, data: string) {
  if (session.view.state !== 'running') return
  let output = ''
  let exitCode: number | null = null
  for (const char of data) {
    if (char === '\r' || char === '\n') {
      output += '\r\n'
      const result = runDemoCommand(session.line)
      session.line = ''
      output += result.output
      if (result.exit) {
        exitCode = 0
        break
      }
      output += 'bash-5.2$ '
    } else if (char === '\x7f') {
      if (session.line !== '') {
        session.line = session.line.slice(0, -1)
        output += '\b \b'
      }
    } else if (char === '\x03') {
      session.line = ''
      output += '^C\r\nbash-5.2$ '
    } else if (char >= ' ' && char !== '\x7f') {
      session.line += char
      output += char
    }
  }
  emitMockOutput(session, output)
  if (exitCode !== null) {
    session.view.state = 'exited'
    session.view.exitCode = exitCode
    for (const handlers of [...session.subscribers]) {
      handlers.onExit(exitCode)
      handlers.onStateChange('closed')
    }
  }
}

/** Подключение к сеансу заглушки: ready, повтор вывода и живой вывод асинхронно */
function attachMockSession(
  session: MockPtySession,
  handlers: PtyAttachmentHandlers,
): PtyAttachment {
  let closed = false
  queueMicrotask(() => {
    if (closed) return
    session.subscribers.add(handlers)
    handlers.onStateChange('open')
    handlers.onReady({ ...session.view })
    if (session.replay !== '') handlers.onOutput(session.replay)
    if (session.view.state === 'exited') {
      session.subscribers.delete(handlers)
      handlers.onExit(session.view.exitCode ?? null)
      handlers.onStateChange('closed')
    }
  })

  return {
    sendInput(data: string) {
      if (closed) return
      writeMockInput(session, data)
    },
    resize(rows: number, cols: number) {
      if (closed || session.view.state !== 'running') return
      session.view.rows = rows
      session.view.cols = cols
    },
    close() {
      if (closed) return
      closed = true
      session.subscribers.delete(handlers)
      handlers.onStateChange('closed')
    },
  }
}

/** Подключение к недоступному сеансу: ошибка и закрытие следующим тактом */
function attachUnavailableSession(
  createError: () => ApiError,
  handlers: PtyAttachmentHandlers,
): PtyAttachment {
  let closed = false
  queueMicrotask(() => {
    if (closed) return
    handlers.onError?.(createError())
    handlers.onStateChange('closed')
  })
  return {
    sendInput() {},
    resize() {},
    close() {
      if (closed) return
      closed = true
      handlers.onStateChange('closed')
    },
  }
}

export interface MockPtyOptions {
  /** Ограниченный режим e2e: sbx не найден — маршруты отвечают 503 */
  noSbx?: boolean
}

function noSbxError(): ApiError {
  return new ApiError(503, {
    code: 'system.no_sbx',
    params: {},
    technical: 'sbx client is unavailable',
    details: [],
    hints: [],
    output: '',
  })
}

/** Домен псевдотерминала без ядра: сеансы в памяти страницы, эхо-оболочка */
export function createMockPtyApi(options: MockPtyOptions = {}): PtyApi {
  const noSbx = options.noSbx ?? false
  const sessions = new Map<string, MockPtySession>()

  const rejectNoSbx = (): Promise<never> => Promise.reject(noSbxError())

  return {
    async openSession(sandbox, input) {
      if (noSbx) return rejectNoSbx()
      const body = openBodyWithDefaults(input)
      for (const existing of sessions.values()) {
        if (
          existing.view.sandbox === sandbox &&
          existing.view.session === body.session &&
          existing.view.state === 'running'
        ) {
          return { ...existing.view }
        }
      }
      // Прошлый сеанс этого вида после завершения заменяется новым
      for (const [id, existing] of sessions) {
        if (
          existing.view.sandbox === sandbox &&
          existing.view.session === body.session
        ) {
          sessions.delete(id)
        }
      }
      if (sessions.size >= PTY_MAX_SESSIONS) throw ptyLimitError()
      const view: PtySessionView = {
        id: newPtyId(),
        sandbox,
        session: body.session,
        state: 'running',
        exitCode: null,
        rows: body.rows,
        cols: body.cols,
        command: commandText(sandbox, body.session),
        demo: false,
      }
      sessions.set(view.id, {
        view,
        line: '',
        replay: initialOutput(sandbox, body.session),
        subscribers: new Set(),
      })
      return { ...view }
    },

    async listSessions(sandbox) {
      if (noSbx) return rejectNoSbx()
      return [...sessions.values()]
        .filter((session) => session.view.sandbox === sandbox)
        .map((session) => ({ ...session.view }))
    },

    async getSession(sessionId) {
      if (noSbx) return rejectNoSbx()
      const session = sessions.get(sessionId)
      if (!session) throw ptyNotFoundError(sessionId)
      return { ...session.view }
    },

    async closeSession(sessionId) {
      if (noSbx) return rejectNoSbx()
      const session = sessions.get(sessionId)
      if (!session) throw ptyNotFoundError(sessionId)
      sessions.delete(sessionId)
      const wasRunning = session.view.state === 'running'
      session.view.state = 'exited'
      session.view.exitCode = null
      if (wasRunning) {
        for (const handlers of [...session.subscribers]) {
          handlers.onExit(null)
          handlers.onStateChange('closed')
        }
      }
      return { ...session.view }
    },

    attach(sessionId, handlers) {
      if (noSbx) {
        return attachUnavailableSession(noSbxError, handlers)
      }
      const session = sessions.get(sessionId)
      if (!session) {
        return attachUnavailableSession(
          () => ptyNotFoundError(sessionId),
          handlers,
        )
      }
      return attachMockSession(session, handlers)
    },
  }
}
