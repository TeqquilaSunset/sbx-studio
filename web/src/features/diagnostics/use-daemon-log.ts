// Журнал демона (FR-DIA-03): хвост при монтировании, новые строки по теме
// `daemon.log`, защита от дублей по сквозному номеру, пауза с буфером,
// очистка показа и автопрокрутка. В показе держим не более 200 тысяч строк:
// события продолжают хвост только с номером больше последней строки.

import { useCallback, useEffect, useRef, useState } from 'react'

import { api } from '@/shared/api'
import { useBridge } from '@/shared/api/bridge-context'
import type { DaemonLogLine } from '@/shared/api/contracts'

/** Предел хвоста, запрашиваемого при открытии экрана (контракт API) */
export const DAEMON_LOG_TAIL_LINES = 100_000
/** Предел строк в показе: самые старые отбрасываются */
export const DAEMON_LOG_MAX_LINES = 200_000
/** Такт добавления новых строк: поток событий идёт пачками, а каждая вставка
 * перестраивает показ и фильтр — на ста тысячах строк это заметно */
export const DAEMON_LOG_FLUSH_MS = 200

export interface DaemonLog {
  lines: DaemonLogLine[]
  loading: boolean
  error: unknown
  /** Повторное чтение хвоста после ошибки */
  retry: () => void
  paused: boolean
  pause: () => void
  resume: () => void
  /** Сколько строк накопилось в буфере за паузу */
  pending: number
  /** Очистить показ; следующие события продолжают приходить */
  clear: () => void
  /** Автопрокрутка к концу журнала */
  autoScroll: boolean
  setAutoScroll: (enabled: boolean) => void
}

function validLine(line: unknown): line is DaemonLogLine {
  if (!line || typeof line !== 'object') return false
  const candidate = line as Partial<DaemonLogLine>
  return (
    typeof candidate.n === 'number' &&
    Number.isFinite(candidate.n) &&
    typeof candidate.text === 'string'
  )
}

function capLines(lines: DaemonLogLine[]): DaemonLogLine[] {
  if (lines.length <= DAEMON_LOG_MAX_LINES) return lines
  return lines.slice(lines.length - DAEMON_LOG_MAX_LINES)
}

export function useDaemonLog(): DaemonLog {
  const { daemonLogBus } = useBridge()

  const [lines, setLines] = useState<DaemonLogLine[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [paused, setPausedState] = useState(false)
  const [pending, setPending] = useState(0)
  const [autoScroll, setAutoScroll] = useState(true)
  const [reloadToken, setReloadToken] = useState(0)

  const mountedRef = useRef(true)
  const pausedRef = useRef(false)
  const readyRef = useRef(false)
  /** Сквозной номер последней обработанной строки (показанной или буфера) */
  const lastNumberRef = useRef(0)
  const bufferRef = useRef<DaemonLogLine[]>([])
  /** События, пришедшие до ответа хвоста */
  const earlyRef = useRef<DaemonLogLine[]>([])
  /** Строки, ждущие такта добавления в показ */
  const flushRef = useRef<DaemonLogLine[]>([])
  const flushTimer = useRef<number | null>(null)

  const cancelFlush = useCallback(() => {
    if (flushTimer.current !== null) {
      window.clearTimeout(flushTimer.current)
      flushTimer.current = null
    }
  }, [])

  /** Добавляет накопленные строки одним обновлением состояния */
  const scheduleFlush = useCallback(() => {
    if (flushTimer.current !== null) return
    flushTimer.current = window.setTimeout(() => {
      flushTimer.current = null
      if (!mountedRef.current) return
      const batch = flushRef.current
      flushRef.current = []
      if (batch.length > 0) {
        setLines((previous) => capLines([...previous, ...batch]))
      }
    }, DAEMON_LOG_FLUSH_MS)
  }, [])

  /** Добавляет только строки с новым номером; буфер паузы обновляет счётчик */
  const acceptLines = useCallback(
    (incoming: unknown[]) => {
      const fresh: DaemonLogLine[] = []
      for (const item of incoming) {
        if (!validLine(item)) continue
        if (item.n > lastNumberRef.current) {
          lastNumberRef.current = item.n
          fresh.push({ n: item.n, text: item.text })
        }
      }
      if (fresh.length === 0) return
      if (pausedRef.current) {
        bufferRef.current = capLines([...bufferRef.current, ...fresh])
        setPending(bufferRef.current.length)
        return
      }
      // По одному: spread в push падает на ста тысячах аргументов
      for (const line of fresh) flushRef.current.push(line)
      scheduleFlush()
    },
    [scheduleFlush],
  )

  useEffect(() => {
    let cancelled = false
    mountedRef.current = true
    readyRef.current = false
    earlyRef.current = []
    pausedRef.current = false
    bufferRef.current = []
    lastNumberRef.current = 0
    cancelFlush()
    flushRef.current = []

    const resetAndLoad = async () => {
      // Загрузка начинается с асинхронного шага: состояние не меняется
      // синхронно в теле эффекта
      await Promise.resolve()
      if (cancelled) return
      setPausedState(false)
      setPending(0)
      setLines([])
      setLoading(true)
      setError(null)
      try {
        const tail = await api.getDaemonLogTail(DAEMON_LOG_TAIL_LINES)
        if (cancelled || !mountedRef.current) return
        const tailLines = tail.lines.filter(validLine)
        const last = tailLines.at(-1)?.n ?? Math.max(0, tail.firstLine - 1)
        lastNumberRef.current = last
        readyRef.current = true
        setLines(capLines(tailLines))
        setLoading(false)
        const early = earlyRef.current
        earlyRef.current = []
        if (early.length > 0) acceptLines(early)
      } catch (cause) {
        if (cancelled || !mountedRef.current) return
        readyRef.current = false
        setError(cause)
        setLoading(false)
      }
    }
    void resetAndLoad()
    return () => {
      cancelled = true
      mountedRef.current = false
      cancelFlush()
      flushRef.current = []
    }
  }, [reloadToken, acceptLines, cancelFlush])

  // Подписка на тему daemon.log; отписка при размонтировании
  useEffect(() => {
    return daemonLogBus.subscribe((event) => {
      if (!event || !Array.isArray(event.lines)) return
      if (!readyRef.current) {
        for (const item of event.lines) {
          if (!validLine(item)) continue
          if (item.n > lastNumberRef.current) {
            lastNumberRef.current = item.n
            earlyRef.current = capLines([
              ...earlyRef.current,
              { n: item.n, text: item.text },
            ])
          }
        }
        return
      }
      acceptLines(event.lines)
    })
  }, [daemonLogBus, acceptLines])

  const pause = useCallback(() => {
    pausedRef.current = true
    setPausedState(true)
  }, [])

  const resume = useCallback(() => {
    pausedRef.current = false
    setPausedState(false)
    const buffered = bufferRef.current
    bufferRef.current = []
    setPending(0)
    if (buffered.length > 0) {
      setLines((previous) => capLines([...previous, ...buffered]))
    }
  }, [])

  const clear = useCallback(() => {
    bufferRef.current = []
    earlyRef.current = []
    cancelFlush()
    flushRef.current = []
    setPending(0)
    setLines([])
  }, [cancelFlush])

  const retry = useCallback(() => {
    setReloadToken((value) => value + 1)
  }, [])

  return {
    lines,
    loading,
    error,
    retry,
    paused,
    pause,
    resume,
    pending,
    clear,
    autoScroll,
    setAutoScroll,
  }
}
