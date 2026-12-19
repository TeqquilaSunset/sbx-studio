// Действия над демоном sbx (T-3.6.1, FR-DIA-07): подача действия операцией
// `system.daemon.<action>`, слежение за операцией и перечитывание окружения
// после завершения. Здоровье перечитывается и по событиям `op.updated`
// (events.ts), этот эффект — страховка для экранов без потока событий.

import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, applyOperation, queryKeys } from '@/shared/api'
import type { DaemonAction } from '@/shared/api/domains/diagnostics'
import type { Operation } from '@/shared/api/contracts'

/**
 * Перечитать состояние окружения после изменения демона: проверки «Доктора»,
 * отчёт diagnose, журнал демона и статус ядра (daemonState в шапке)
 */
export function refreshDaemonEnvironment(
  queryClient: ReturnType<typeof useQueryClient>,
): void {
  void queryClient.invalidateQueries({ queryKey: ['diagnostics'] })
  void queryClient.invalidateQueries({ queryKey: queryKeys.status })
}

function rememberOperation(
  queryClient: ReturnType<typeof useQueryClient>,
  operation: Operation,
) {
  applyOperation(queryClient, operation)
  void queryClient.invalidateQueries({ queryKey: queryKeys.operations })
}

/** Подать действие над демоном; операция попадает в кеш и журнал операций */
export function useDaemonAction() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (action: DaemonAction) => api.daemonAction(action),
    onSuccess: (operation) => rememberOperation(queryClient, operation),
  })
}

/** Операция действия над демоном: опрос, пока идёт; события обновляют кеш */
export function useDaemonOperation(id: string | null) {
  return useQuery({
    queryKey: queryKeys.operation(id ?? ''),
    queryFn: () => api.getOperation(id as string),
    enabled: id !== null,
    refetchInterval: (query) => {
      const status = query.state.data?.status
      return status === 'queued' ||
        status === 'running' ||
        status === 'cancelling'
        ? 500
        : false
    },
  })
}

/**
 * Следит за завершённой операцией демона и перечитывает окружение
 * (собственная отправка могла произойти без событий — поток не подключён)
 */
export function useRefreshAfterDaemonOperation(
  operation: Operation | undefined,
) {
  const queryClient = useQueryClient()
  const status = operation?.status
  const type = operation?.type ?? ''
  useEffect(() => {
    if (!type.startsWith('system.daemon.')) return
    if (
      status !== 'succeeded' &&
      status !== 'failed' &&
      status !== 'interrupted'
    ) {
      return
    }
    refreshDaemonEnvironment(queryClient)
  }, [type, status, queryClient])
}
