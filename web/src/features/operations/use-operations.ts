// Хуки операций: живое время для таймеров шагов, отмена и повтор операции
// с обновлением кеша, постраничный список с живыми обновлениями. Файл без
// компонентов.

import { useEffect, useMemo, useState } from 'react'
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'

import { api, applyOperation } from '@/shared/api'
import type { Operation } from '@/shared/api/contracts'
import { useOperations } from '@/shared/api/queries'

import { OPERATIONS_MAX_LIMIT, OPERATIONS_PAGE_SIZE } from './list-query'

/** Текущее время, обновляющееся раз в секунду, пока нужно */
export function useNowLive(intervalMs: number, active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs, active])
  return now
}

export function useCancelOperation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.cancelOperation(id),
    // Ответ отмены (`cancelling`) может опоздать после события `interrupted`
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}

export interface RepeatOperationInput {
  id: string
  /** Подтверждение имени для `sandbox.remove` */
  confirmName?: string | null
}

export function useRepeatOperation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, confirmName }: RepeatOperationInput) =>
      api.repeatOperation(id, confirmName),
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}

/**
 * Постраничный список операций: первые 50 идут из общего живого списка
 * (обновляется событиями), каждый следующий шаг в 50 — отдельным запросом
 * с большим `limit`. Живые обновления первых 50 накладываются на страницу.
 * Запрос с `listOperationsWithMeta` включён при любом `limit`: он же отдаёт
 * число нечитаемых записей истории.
 */
export function useOperationsPage(limit: number) {
  const live = useOperations()
  const extra = useQuery({
    queryKey: ['operations', 'page', limit],
    queryFn: () => api.listOperationsWithMeta(limit),
    placeholderData: keepPreviousData,
  })

  const items = useMemo(() => {
    const liveItems = live.data ?? []
    if (limit <= OPERATIONS_PAGE_SIZE) return liveItems.slice(0, limit)
    const pageItems = extra.data?.items ?? []
    const liveById = new Map(liveItems.map((item) => [item.id, item]))
    const seen = new Set<string>()
    const merged: Operation[] = []
    for (const item of [...liveItems, ...pageItems]) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      merged.push(liveById.get(item.id) ?? item)
    }
    return merged.slice(0, limit)
  }, [live.data, extra.data, limit])

  const sourceCount =
    limit > OPERATIONS_PAGE_SIZE
      ? (extra.data?.items.length ?? live.data?.length ?? 0)
      : (live.data?.length ?? 0)
  const error = live.isError
    ? live.error
    : limit > OPERATIONS_PAGE_SIZE && extra.isError
      ? extra.error
      : null
  const retry = () => {
    if (live.isError) void live.refetch()
    if (limit > OPERATIONS_PAGE_SIZE && extra.isError) void extra.refetch()
  }
  const loadingMore = limit > OPERATIONS_PAGE_SIZE && extra.isFetching

  return {
    items,
    unreadable: extra.data?.unreadable ?? 0,
    isPending: live.isPending,
    error,
    retry,
    loadingMore,
    hasMore:
      limit < OPERATIONS_MAX_LIMIT &&
      ((limit > OPERATIONS_PAGE_SIZE && extra.isFetching) ||
        sourceCount >= limit),
  }
}
