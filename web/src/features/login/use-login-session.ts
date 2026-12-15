// Сессия входа в Docker (FR-ONB-04): начальное состояние, старт, ввод,
// размер, отмена и поток вывода по событиям темы `login`. Вывод копится
// текстом; строки для показа считаются один раз из сырых кусков.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { ApiError, api } from '@/shared/api'
import { useBridge } from '@/shared/api/bridge-context'
import type {
  ErrorBody,
  LoginSessionInfo,
  LoginStatus,
} from '@/shared/api/contracts'

export type LoginAction = 'idle' | 'starting' | 'cancelling'

export interface LoginSessionController {
  session: LoginSessionInfo | null
  /** Вывод терминала строкой; строки — в `lines` */
  output: string
  lines: string[]
  loading: boolean
  action: LoginAction
  busy: boolean
  error: ErrorBody | null
  start: () => Promise<void>
  sendInput: (text: string) => Promise<void>
  resize: (cols: number, rows: number) => Promise<void>
  cancel: () => Promise<void>
}

const TERMINAL_STATUSES: ReadonlySet<LoginStatus> = new Set([
  'authenticated',
  'failed',
  'expired',
  'cancelled',
])

/** Сессия завершена (не pending): можно показать исход и повтор */
export const isTerminalLoginStatus = (status: LoginStatus): boolean =>
  TERMINAL_STATUSES.has(status)

const tailText = (session: LoginSessionInfo | null): string =>
  (session?.tail ?? []).join('\n')

function toErrorBody(cause: unknown): ErrorBody {
  if (cause instanceof ApiError) return cause.body
  const technical = cause instanceof Error ? cause.message : String(cause)
  return {
    code: 'internal.error',
    params: {},
    technical,
    details: [],
    hints: [],
    output: '',
  }
}

export function useLoginSession(): LoginSessionController {
  const { loginBus } = useBridge()

  const [session, setSessionState] = useState<LoginSessionInfo | null>(null)
  const [output, setOutput] = useState('')
  const [loading, setLoading] = useState(true)
  const [action, setAction] = useState<LoginAction>('idle')
  const [error, setError] = useState<ErrorBody | null>(null)

  const sessionRef = useRef<LoginSessionInfo | null>(null)
  const eventSeenRef = useRef(false)
  const mountedRef = useRef(true)

  const setCurrent = useCallback((info: LoginSessionInfo | null) => {
    sessionRef.current = info
    setSessionState(info)
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Начальное состояние: последняя или активная сессия (переживает перезагрузку).
  useEffect(() => {
    let cancelled = false
    void api
      .getLoginSession()
      .then((info) => {
        if (cancelled || eventSeenRef.current) return
        setCurrent(info)
        setOutput(tailText(info))
        setLoading(false)
      })
      .catch((cause: unknown) => {
        if (cancelled) return
        setError(toErrorBody(cause))
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [setCurrent])

  // Поток вывода и смена состояния по событиям темы login.
  useEffect(() => {
    return loginBus.subscribe((event) => {
      eventSeenRef.current = true
      if (event.session) setCurrent(event.session)
      if (event.text) {
        setOutput((previous) => previous + event.text)
      }
    })
  }, [loginBus, setCurrent])

  const start = useCallback(async () => {
    setError(null)
    setAction('starting')
    try {
      const info = await api.startLogin()
      if (!mountedRef.current) return
      setCurrent(info)
      setOutput(tailText(info))
    } catch (cause) {
      if (!mountedRef.current) return
      const body = toErrorBody(cause)
      setError(body)
      if (body.code === 'login.already_running') {
        // Идёт другая попытка — показываем её сессию
        try {
          const info = await api.getLoginSession()
          if (info && mountedRef.current) {
            setCurrent(info)
            setOutput((previous) => previous || tailText(info))
          }
        } catch {
          // Начальное состояние уже показало ошибку старта
        }
      }
    } finally {
      if (mountedRef.current) setAction('idle')
    }
  }, [setCurrent])

  const sendInput = useCallback(async (text: string) => {
    const current = sessionRef.current
    if (!current || current.status !== 'pending') return
    try {
      await api.sendLoginInput(current.id, text)
    } catch (cause) {
      if (mountedRef.current) setError(toErrorBody(cause))
    }
  }, [])

  const resize = useCallback(async (cols: number, rows: number) => {
    const current = sessionRef.current
    if (!current || current.status !== 'pending') return
    try {
      await api.resizeLogin(current.id, cols, rows)
    } catch (cause) {
      if (mountedRef.current) setError(toErrorBody(cause))
    }
  }, [])

  const cancel = useCallback(async () => {
    const current = sessionRef.current
    if (!current || current.status !== 'pending') return
    setError(null)
    setAction('cancelling')
    try {
      const info = await api.cancelLogin(current.id)
      if (mountedRef.current) setCurrent(info)
    } catch (cause) {
      if (mountedRef.current) setError(toErrorBody(cause))
    } finally {
      if (mountedRef.current) setAction('idle')
    }
  }, [setCurrent])

  const lines = useMemo(() => {
    const normalized = output.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    const result = normalized.split('\n')
    if (result.at(-1) === '') result.pop()
    return result
  }, [output])

  return {
    session,
    output,
    lines,
    loading,
    action,
    busy: action !== 'idle',
    error,
    start,
    sendInput,
    resize,
    cancel,
  }
}
