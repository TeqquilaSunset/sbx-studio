// Запросы песочниц (T-2.1.17, FR-DASH-03, FR-GEN-06): список с живым
// обновлением по событию `sandbox.updated`, карточка и порты — лениво и не
// больше трёх одновременных запросов (остальные клетки ждут скелетом).

import { useContext, useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { UseQueryResult } from '@tanstack/react-query'

import { api, queryKeys } from '@/shared/api'
import { BridgeContext } from '@/shared/api/bridge-context'
import type {
  AgentLog,
  PortMapping,
  SandboxDirListing,
  SandboxInfo,
  SandboxSummary,
} from '@/shared/api/domains/sandboxes'

/** Ограничитель одновременных запросов таблицы: не больше трёх в полёте */
export interface RequestLimiter {
  run<T>(task: () => Promise<T>): Promise<T>
  readonly active: number
  readonly waiting: number
}

export function createRequestLimiter(limit: number): RequestLimiter {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error('limit must be a positive integer')
  }
  let active = 0
  const queue: Array<() => void> = []

  const acquire = () =>
    new Promise<void>((resolve) => {
      if (active < limit) {
        active += 1
        resolve()
        return
      }
      queue.push(() => {
        active += 1
        resolve()
      })
    })

  return {
    async run<T>(task: () => Promise<T>): Promise<T> {
      await acquire()
      try {
        return await task()
      } finally {
        active -= 1
        queue.shift()?.()
      }
    },
    get active() {
      return active
    },
    get waiting() {
      return queue.length
    },
  }
}

/** Общий ограничитель клеток таблицы обзора: три запроса одновременно */
export const sandboxDetailLimiter = createRequestLimiter(3)

/** Список песочниц; событие `sandbox.updated` обновляет кеш, пока подписчик жив */
export function useSandboxes(): UseQueryResult<SandboxSummary[]> {
  const queryClient = useQueryClient()
  const bridge = useContext(BridgeContext)

  const query = useQuery({
    queryKey: queryKeys.sandboxes,
    queryFn: () => api.listSandboxes(),
  })

  useEffect(() => {
    if (!bridge) return
    return bridge.sandboxBus.subscribe((sandboxes) => {
      queryClient.setQueryData(queryKeys.sandboxes, sandboxes)
    })
  }, [bridge, queryClient])

  return query
}

/** Карточка песочницы; событие `sandbox.updated` перечитывает карточку и список */
export function useSandbox(
  name: string | undefined,
): UseQueryResult<SandboxInfo> {
  const queryClient = useQueryClient()
  const bridge = useContext(BridgeContext)

  const query = useQuery({
    queryKey: queryKeys.sandbox(name ?? ''),
    queryFn: () =>
      sandboxDetailLimiter.run(() => api.getSandbox(name as string)),
    enabled: name !== undefined && name !== '',
    staleTime: 10_000,
  })

  useEffect(() => {
    if (!bridge || name === undefined || name === '') return
    return bridge.sandboxBus.subscribe((sandboxes) => {
      queryClient.setQueryData(queryKeys.sandboxes, sandboxes)
      void queryClient.invalidateQueries({ queryKey: queryKeys.sandbox(name) })
    })
  }, [bridge, name, queryClient])

  return query
}

/** Порты песочницы; вызываются только для работающих (name задан) */
export function useSandboxPorts(
  name: string | undefined,
): UseQueryResult<PortMapping[]> {
  return useQuery({
    queryKey: queryKeys.sandboxPorts(name ?? ''),
    queryFn: () =>
      sandboxDetailLimiter.run(() => api.listSandboxPorts(name as string)),
    enabled: name !== undefined && name !== '',
    staleTime: 10_000,
  })
}

/** Содержимое папки песочницы; `enabled` — только пока она работает (FR-SBX-06, «Файлы») */
export function useSandboxDir(
  name: string,
  path: string,
  enabled: boolean,
): UseQueryResult<SandboxDirListing> {
  return useQuery({
    queryKey: queryKeys.sandboxDir(name, path),
    queryFn: () => api.listDir(name, path),
    enabled,
    staleTime: 5_000,
    // Ошибка пути или остановленной песочницы повторами не лечится — показать сразу.
    retry: false,
  })
}

/** Хвост журнала сервера агента; `enabled` — только пока песочница работает */
export function useSandboxAgentLog(
  name: string,
  limit: number,
  enabled: boolean,
): UseQueryResult<AgentLog> {
  return useQuery({
    queryKey: queryKeys.sandboxAgentLog(name, limit),
    queryFn: () => api.readAgentLog(name, limit),
    enabled,
    staleTime: 5_000,
    retry: false,
  })
}
