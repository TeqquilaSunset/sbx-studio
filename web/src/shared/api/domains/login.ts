// Домен входа в Docker (FR-ONB-04): интерфейс, HTTP-реализация и заглушка.
// Псевдотерминал открывается только для `sbx login`; ввод, размер и отмена
// идут в сессию входа ядра. В заглушке проигрывается тот же транскрипт,
// что и в демо-режиме ядра, с событиями темы `login`.

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type {
  LoginEventData,
  LoginSessionInfo,
  LoginStatus,
} from '../contracts'
import type { paths } from '../schema'

export interface LoginApi {
  /** Начать вход (`sbx login` в псевдотерминале); активная сессия — 409 */
  startLogin(): Promise<LoginSessionInfo>
  /** Последняя или активная сессия; входа не было — null */
  getLoginSession(): Promise<LoginSessionInfo | null>
  /** Сессия по идентификатору; неизвестная — 404 login.not_found */
  getLoginSessionById(id: string): Promise<LoginSessionInfo>
  /** Ввод терминала; `\u0003` — Ctrl+C (строку завершает ядро) */
  sendLoginInput(id: string, text: string): Promise<void>
  /** Размер терминала в символах */
  resizeLogin(id: string, cols: number, rows: number): Promise<void>
  /** Отменить вход: Ctrl+C и закрытие сессии; статус cancelled */
  cancelLogin(id: string): Promise<LoginSessionInfo>
}

export interface LoginHttpDeps {
  client: Client<paths>
  unwrap: <T>(
    call: () => Promise<{
      data?: unknown
      error?: unknown
      response: Response
    }>,
  ) => Promise<T>
}

const REQUEST_INIT = { credentials: 'same-origin' } as const

/** HTTP-реализация домена входа поверх типизированного клиента ядра */
export function createHttpLoginApi({
  client,
  unwrap,
}: LoginHttpDeps): LoginApi {
  return {
    startLogin() {
      return unwrap<LoginSessionInfo>(() =>
        client.POST('/api/v1/system/login', REQUEST_INIT),
      )
    },

    getLoginSession() {
      return unwrap<LoginSessionInfo | null>(() =>
        client.GET('/api/v1/system/login', REQUEST_INIT),
      )
    },

    getLoginSessionById(id) {
      return unwrap<LoginSessionInfo>(() =>
        client.GET('/api/v1/system/login/{session_id}', {
          ...REQUEST_INIT,
          params: { path: { session_id: id } },
        }),
      )
    },

    async sendLoginInput(id, text) {
      await unwrap<unknown>(() =>
        client.POST('/api/v1/system/login/{session_id}/input', {
          ...REQUEST_INIT,
          params: { path: { session_id: id } },
          body: { text },
        }),
      )
    },

    async resizeLogin(id, cols, rows) {
      await unwrap<unknown>(() =>
        client.POST('/api/v1/system/login/{session_id}/resize', {
          ...REQUEST_INIT,
          params: { path: { session_id: id } },
          body: { cols, rows },
        }),
      )
    },

    cancelLogin(id) {
      return unwrap<LoginSessionInfo>(() =>
        client.POST('/api/v1/system/login/{session_id}/cancel', {
          ...REQUEST_INIT,
          params: { path: { session_id: id } },
        }),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка (VITE_API_MODE=mock): сессия в памяти и проигрывание записи
// ---------------------------------------------------------------------------

/** Строки демо-транскрипта `sbx login` (как в fixtures/sbx/pty/pty-login.json) */
export const MOCK_LOGIN_LINES = [
  '  Your browser will now be opened to:',
  '  https://login.docker.com/activate?user_code=XXXX-XXXX',
  '  Your one-time device confirmation code is: XXXX-XXXX',
  '  Complete sign-in in your browser, then return to this terminal.',
  '  Waiting for authentication...',
  '',
  '  You are signed in [username: sbx-studio-demo]',
  '    Governance:  Not active; sandboxes use local policies',
] as const

export interface MockLoginOptions {
  /** Доставка события темы `login` в соединение событий заглушки */
  emit?: (data: LoginEventData) => void
  /** Задержка между строками транскрипта, мс */
  lineDelayMs?: number
  /** Часы заглушки (тесты могут подменить) */
  now?: () => Date
}

const LOGIN_TTL_MS = 5 * 60_000
const LOGIN_URL_RE = /https?:\/\/[^\s"']+/

const emptyError = (code: string, technical: string) => ({
  code,
  params: {},
  technical,
  details: [],
  hints: [],
  output: '',
})

function loginError(
  status: number,
  code: string,
  params: Record<string, string>,
  technical: string,
): ApiError {
  return new ApiError(status, {
    code,
    params,
    technical,
    details: [],
    hints: [],
    output: '',
  })
}

function cloneSession(session: LoginSessionInfo): LoginSessionInfo {
  return {
    ...session,
    authUrl: session.authUrl ?? null,
    expiresAt: session.expiresAt ?? null,
    finishedAt: session.finishedAt ?? null,
    error: session.error ? { ...session.error } : null,
    tail: session.tail ? [...session.tail] : [],
  }
}

/** Реализация домена входа для режима-заглушки без ядра */
export function createMockLoginApi(options: MockLoginOptions = {}): LoginApi {
  const delay = options.lineDelayMs ?? 120
  const now = options.now ?? (() => new Date())
  let session: LoginSessionInfo | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let counter = 0

  const emit = (data: LoginEventData) => {
    options.emit?.(data)
  }

  const stopPlayback = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const current = (): LoginSessionInfo | null => {
    if (
      session !== null &&
      session.status === 'pending' &&
      session.expiresAt &&
      now().getTime() >= new Date(session.expiresAt).getTime()
    ) {
      stopPlayback()
      session = {
        ...session,
        status: 'expired',
        finishedAt: now().toISOString(),
        error: emptyError('login.expired', 'mock: login timed out'),
      }
      emit({ session: cloneSession(session) })
    }
    return session
  }

  const require = (id: string): LoginSessionInfo => {
    const found = current()
    if (found === null || found.id !== id) {
      throw loginError(404, 'login.not_found', { id }, 'mock: login not found')
    }
    return found
  }

  const requirePending = (id: string): LoginSessionInfo => {
    const found = require(id)
    if (found.status !== 'pending') {
      throw loginError(
        409,
        'login.not_active',
        { id },
        'mock: login session is not active',
      )
    }
    return found
  }

  const setStatus = (
    id: string,
    status: LoginStatus,
    patch: Partial<LoginSessionInfo> = {},
  ) => {
    if (session === null || session.id !== id) return
    session = { ...session, status, ...patch }
    emit({ session: cloneSession(session) })
  }

  const playLine = (id: string, index: number) => {
    if (session === null || session.id !== id || session.status !== 'pending') {
      return
    }
    const line = MOCK_LOGIN_LINES[index]
    if (line === undefined) {
      stopPlayback()
      setStatus(id, 'authenticated', {
        finishedAt: now().toISOString(),
        error: null,
      })
      return
    }
    const tail = [...(session.tail ?? [])]
    if (line !== '') tail.push(line)
    const authUrl = session.authUrl ?? LOGIN_URL_RE.exec(line)?.[0] ?? null
    session = {
      ...session,
      authUrl,
      tail: tail.slice(-12),
    }
    emit({ session: cloneSession(session), text: `${line}\n` })
    timer = setTimeout(() => playLine(id, index + 1), delay)
  }

  return {
    async startLogin() {
      const active = current()
      if (active !== null && active.status === 'pending') {
        throw loginError(
          409,
          'login.already_running',
          { id: active.id },
          'mock: a login session is already active',
        )
      }
      stopPlayback()
      counter += 1
      const started = now()
      session = {
        id: `login-mock-${counter}`,
        status: 'pending',
        authUrl: null,
        startedAt: started.toISOString(),
        expiresAt: new Date(started.getTime() + LOGIN_TTL_MS).toISOString(),
        finishedAt: null,
        error: null,
        tail: [],
      }
      const id = session.id
      emit({ session: cloneSession(session) })
      timer = setTimeout(() => playLine(id, 0), delay)
      return cloneSession(session)
    },

    async getLoginSession() {
      const found = current()
      return found === null ? null : cloneSession(found)
    },

    async getLoginSessionById(id) {
      return cloneSession(require(id))
    },

    async sendLoginInput(id, text) {
      requirePending(id)
      if (text === '\u0003') {
        stopPlayback()
        setStatus(id, 'cancelled', {
          finishedAt: now().toISOString(),
          error: null,
        })
        return
      }
      // Ввод в `sbx login` почти не нужен; для наглядности строка эхом уходит в вывод.
      if (session !== null) {
        const tail = [...(session.tail ?? []), text].slice(-12)
        session = { ...session, tail }
        emit({ session: cloneSession(session), text: `${text}\r\n` })
      }
    },

    async resizeLogin(id, cols, rows) {
      requirePending(id)
      if (cols < 2 || rows < 2) {
        throw new ApiError(400, {
          code: 'request.invalid',
          params: {},
          technical: 'mock: terminal size is invalid',
          details: [],
          hints: [],
          output: '',
        })
      }
    },

    async cancelLogin(id) {
      const found = require(id)
      if (found.status !== 'pending') return cloneSession(found)
      stopPlayback()
      setStatus(id, 'cancelled', {
        finishedAt: now().toISOString(),
        error: null,
      })
      return cloneSession(require(id))
    },
  }
}
