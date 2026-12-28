// Журнал операции: начальная дочитка страницами, подписка на строки по
// событиям, пауза с накоплением и счётчиком, догон по `from` после
// перечитывания (reset соединения) и после завершения операции.
// Приложенные строки дедуплицируются по номеру строки.

import { useCallback, useEffect, useRef, useState } from 'react'

import { api } from '@/shared/api'
import type { LogLine, OperationStatus } from '@/shared/api/contracts'
import { useBridge } from '@/shared/api/bridge-context'
import { useOperation } from '@/shared/api/queries'

const PAGE_SIZE = 1000

export const isTerminalStatus = (status: OperationStatus) =>
  status === 'succeeded' || status === 'failed' || status === 'interrupted'

export interface OperationLog {
  lines: LogLine[]
  loading: boolean
  error: unknown
  /** Журнал дочитан до конца (для завершённой операции) */
  endReached: boolean
  /** Пауза: строки копятся в буфере, счётчик растёт */
  paused: boolean
  setPaused: (paused: boolean) => void
  /** Сколько строк накопилось за паузу */
  pending: number
  /** Дочитать строки с последней известной позиции */
  refill: () => Promise<void>
}

export function useOperationLog(operationId: string): OperationLog {
  const logBus = useBridge().logBus
  const operation = useOperation(operationId)

  const [lines, setLines] = useState<LogLine[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [endReached, setEndReached] = useState(false)
  const [pausedState, setPausedState] = useState(false)
  const [pending, setPending] = useState(0)
  const [reloadToken, setReloadToken] = useState(0)

  const loadedRef = useRef(false)
  const loadFailedRef = useRef(false)
  const lastLineRef = useRef(0)
  const pausedRef = useRef(false)
  const bufferRef = useRef<LogLine[]>([])

  const append = useCallback((incoming: LogLine[]) => {
    setLines((previous) => {
      const last = previous.at(-1)?.line ?? 0
      const fresh = incoming.filter((item) => item.line > last)
      if (fresh.length === 0) return previous
      return [...previous, ...fresh]
    })
    const last = incoming.at(-1)?.line
    if (last !== undefined) {
      lastLineRef.current = Math.max(lastLineRef.current, last)
    }
  }, [])

  const setPaused = useCallback(
    (paused: boolean) => {
      pausedRef.current = paused
      setPausedState(paused)
      if (!paused) {
        const buffered = bufferRef.current
        bufferRef.current = []
        setPending(0)
        if (buffered.length > 0) append(buffered)
      }
    },
    [append],
  )

  // Дочитка страницами; `from` — строка, с которой читать (включительно);
  // true — дочитано до конца
  const readFrom = useCallback(
    async (id: string, from: number): Promise<boolean> => {
      let cursor = from
      for (;;) {
        const page = await api.logPage(id, cursor, PAGE_SIZE)
        append(page.lines)
        if (page.next === 0) return true
        if (page.lines.length === 0) return false
        cursor = page.next
      }
    },
    [append],
  )

  // Начальная загрузка: сброс и чтение страницами — до конца журнала
  useEffect(() => {
    let cancelled = false
    const resetAndLoad = async () => {
      loadedRef.current = false
      loadFailedRef.current = false
      pausedRef.current = false
      bufferRef.current = []
      lastLineRef.current = 0
      setLines([])
      setLoading(true)
      setError(null)
      setEndReached(false)
      setPausedState(false)
      setPending(0)
      try {
        const end = await readFrom(operationId, 0)
        if (cancelled) return
        loadedRef.current = true
        setEndReached(end)
        setLoading(false)
        if (!end) {
          // Дочитать строки, пришедшие во время начальной загрузки
          const caughtUp = await readFrom(operationId, lastLineRef.current + 1)
          if (!cancelled) setEndReached(caughtUp)
        }
      } catch (cause) {
        if (!cancelled) {
          loadFailedRef.current = true
          setError(cause)
          setLoading(false)
        }
      }
    }
    void resetAndLoad()
    return () => {
      cancelled = true
    }
  }, [operationId, readFrom, reloadToken])

  // Дочитка с последней известной строки — после reset соединения или
  // завершения операции. После сбоя первой загрузки повтор запускает её заново.
  const refill = useCallback(async () => {
    if (!loadedRef.current) {
      // Первая загрузка ещё идёт — догонять нечего; после её сбоя
      // «Повторить» запускает чтение заново
      if (loadFailedRef.current) {
        setReloadToken((value) => value + 1)
      }
      return
    }
    try {
      const end = await readFrom(operationId, lastLineRef.current + 1)
      setError(null)
      setEndReached(end)
    } catch (cause) {
      setError(cause)
    }
  }, [operationId, readFrom])

  useEffect(() => {
    const unsubscribeLog = logBus.subscribeLog(operationId, (line) => {
      if (!loadedRef.current) return
      if (pausedRef.current) {
        bufferRef.current.push(line)
        setPending(bufferRef.current.length)
        return
      }
      append([line])
    })
    const unsubscribeResync = logBus.subscribeResync(() => {
      void refill()
    })
    return () => {
      unsubscribeLog()
      unsubscribeResync()
    }
  }, [operationId, logBus, append, refill])

  // Операция завершилась — дочитать журнал до конца
  const status = operation.data?.status
  useEffect(() => {
    if (status !== undefined && isTerminalStatus(status)) {
      void refill()
    }
  }, [status, refill])

  return {
    lines,
    loading,
    error,
    endReached,
    paused: pausedState,
    setPaused,
    pending,
    refill,
  }
}
