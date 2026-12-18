// Хуки истории сборок китов (T-3.5.5, SC-30): список записей, запись,
// журнал, экспорт и удаление. После завершения любой операции `image.build`
// список записей перечитывается (события op.updated пишут операции в общий
// кеш мостом — приём useDistributionOperation).

import { useEffect, useRef } from 'react'
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query'

import { api } from '@/shared/api'
import type {
  BuildExportBody,
  BuildExportResult,
  BuildRecord,
  BuildRecordDetail,
  Operation,
  OperationStatus,
} from '@/shared/api/contracts'
import { useOperations } from '@/shared/api/queries'

export const buildsKeys = {
  list: ['distribution', 'builds', 'list'] as const,
  record: (ref: string) => ['distribution', 'builds', 'record', ref] as const,
  log: (ref: string) => ['distribution', 'builds', 'log', ref] as const,
}

export const BUILD_HISTORY_LIMIT = 20

const isActiveStatus = (status: OperationStatus): boolean =>
  status === 'queued' || status === 'running' || status === 'cancelling'

const isTerminalStatus = (status: OperationStatus): boolean =>
  status === 'succeeded' || status === 'failed' || status === 'interrupted'

export function useBuildRecords(
  limit: number = BUILD_HISTORY_LIMIT,
): UseQueryResult<BuildRecord[]> {
  return useQuery({
    queryKey: buildsKeys.list,
    queryFn: () => api.listBuilds(limit),
  })
}

export function useBuildRecord(
  ref: string | null,
): UseQueryResult<BuildRecordDetail> {
  return useQuery({
    queryKey: buildsKeys.record(ref ?? ''),
    queryFn: () => api.buildRecord(ref as string),
    enabled: ref !== null,
  })
}

export function useBuildLog(ref: string | null) {
  return useQuery({
    queryKey: buildsKeys.log(ref ?? ''),
    queryFn: () => api.buildLog(ref as string),
    enabled: ref !== null,
  })
}

export function useExportBuildRecord() {
  return useMutation<
    BuildExportResult,
    unknown,
    { ref: string; body: BuildExportBody }
  >({
    mutationFn: ({ ref, body }) => api.exportBuildRecord(ref, body),
  })
}

export function useDeleteBuildRecord() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (ref: string) => api.deleteBuildRecord(ref),
    onSuccess: (_result, ref) => {
      queryClient.removeQueries({ queryKey: buildsKeys.record(ref) })
      queryClient.removeQueries({ queryKey: buildsKeys.log(ref) })
      void queryClient.invalidateQueries({ queryKey: buildsKeys.list })
    },
  })
}

/**
 * Перечитать список записей, когда завершилась операция `image.build`:
 * операции приходят в общий кеш по событиям `op.updated`. Первый снимок
 * списка только запоминается — иначе открытие экрана перечитывало бы
 * историю без причины.
 */
export function useRefreshBuildsOnBuildFinished(): void {
  const queryClient = useQueryClient()
  const operations = useOperations()
  const seen = useRef<Map<string, OperationStatus> | null>(null)

  useEffect(() => {
    const list: Operation[] | undefined = operations.data
    if (!list) return
    const previous = seen.current
    const next = new Map<string, OperationStatus>()
    let finished = false
    for (const operation of list) {
      if (operation.type !== 'image.build') continue
      next.set(operation.id, operation.status)
      const previousStatus = previous?.get(operation.id)
      if (
        previousStatus !== undefined &&
        isActiveStatus(previousStatus) &&
        isTerminalStatus(operation.status)
      ) {
        finished = true
      }
    }
    seen.current = next
    if (finished) {
      void queryClient.invalidateQueries({ queryKey: buildsKeys.list })
    }
  }, [operations.data, queryClient])
}
