// Операции над настройками sbx (T-3.6.10, FR-SET-02/05): подача изменения
// и сброса операциями `settings.apply`/`settings.unset`, слежение за ходом
// и перечитывание таблицы и «Доктора» после завершения. «Доктор» и таблица
// перечитываются и по событиям op.updated (events.ts), этот эффект —
// страховка для экранов без потока событий.

import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, applyOperation, queryKeys } from '@/shared/api'
import type { Operation } from '@/shared/api/contracts'

/** Перечитать таблицу настроек sbx, «Доктора» (строки telemetry, proxy)
 *  и живые факты мастера (шаг телеметрии зеленеет по факту, T-3.10.11) */
export function refreshSbxSettings(
  queryClient: ReturnType<typeof useQueryClient>,
): void {
  void queryClient.invalidateQueries({ queryKey: ['sbx-settings'] })
  void queryClient.invalidateQueries({ queryKey: ['diagnostics'] })
  void queryClient.invalidateQueries({ queryKey: ['onboarding'] })
}

function rememberOperation(
  queryClient: ReturnType<typeof useQueryClient>,
  operation: Operation,
) {
  applyOperation(queryClient, operation)
  void queryClient.invalidateQueries({ queryKey: queryKeys.operations })
}

/** Подать изменение настройки; операция попадает в кеш и журнал операций */
export function useApplySetting() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ key, value }: { key: string; value: unknown }) =>
      api.setSbxSetting(key, value),
    onSuccess: (operation) => rememberOperation(queryClient, operation),
  })
}

/** Подать сброс переопределения; операция `settings.unset` */
export function useUnsetSetting() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (key: string) => api.unsetSbxSetting(key),
    onSuccess: (operation) => rememberOperation(queryClient, operation),
  })
}

/** Ход операции над настройкой: опрос, пока идёт; события обновляют кеш */
export function useSettingOperation(id: string | null) {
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
 * Признак «требуется перезапуск демона» из детали шага verify успешной
 * операции изменения (контракт: detail = {key, requiresRestart, value})
 */
export function operationRequiresRestart(operation: Operation): boolean {
  if (operation.status !== 'succeeded') return false
  const verify = (operation.steps ?? []).find((step) => step.id === 'verify')
  return verify?.detail?.requiresRestart === true
}

/**
 * Следит за завершённой операцией над настройкой и перечитывает таблицу
 * и «Доктора» (собственная отправка могла произойти без событий)
 */
export function useRefreshAfterSettingOperation(
  operation: Operation | undefined,
) {
  const queryClient = useQueryClient()
  const status = operation?.status
  const type = operation?.type ?? ''
  useEffect(() => {
    if (type !== 'settings.apply' && type !== 'settings.unset') return
    if (
      status !== 'succeeded' &&
      status !== 'failed' &&
      status !== 'interrupted'
    ) {
      return
    }
    refreshSbxSettings(queryClient)
  }, [type, status, queryClient])
}
