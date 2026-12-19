// Запросы блока «место, скорость, журнал, архив» (пакет 3.6, T-3.6.2,
// T-3.6.3, T-3.6.4, T-3.6.7): занятое место, перечень очистки, замер
// скорости, уровни журнала демона, состав архива и операции над ними.
// Ключи кеша — под префиксом «diagnostics», чтобы инвалидация «Доктора»
// (events.ts) перечитывала и эти запросы.

import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, ApiError, applyOperation, queryKeys } from '@/shared/api'
import type { ErrorBody, Operation } from '@/shared/api/contracts'
import type {
  ArchivePlan,
  ArchiveRequest,
  DaemonLogLevels,
  DiskCleanupPreview,
  LogLevelBody,
} from '@/shared/api/domains/diagnostics'

/** Тело ошибки, если это конверт ядра; иное — не ошибка API */
export function apiErrorBody(error: unknown): ErrorBody | null {
  return error instanceof ApiError ? error.body : null
}

/** Занятое место (GET /system/disk-usage) */
export const diskUsageKey = ['diagnostics', 'disk'] as const

/** Перечень очистки (GET /system/disk-cleanup/preview) */
export const diskCleanupKey = ['diagnostics', 'disk-cleanup'] as const

/** Уровни журнала демона (GET /system/log-level) */
export const logLevelsKey = ['diagnostics', 'log-level'] as const

/** Состав диагностического архива (GET /system/diagnostics-archive) */
export const archivePlanKey = ['diagnostics', 'archive-plan'] as const

const POLL_MS = 500

function rememberOperation(
  queryClient: ReturnType<typeof useQueryClient>,
  operation: Operation,
) {
  applyOperation(queryClient, operation)
  void queryClient.invalidateQueries({ queryKey: queryKeys.operations })
}

/** Занятое место: сводки, том, подробности */
export function useDiskUsage() {
  return useQuery({ queryKey: diskUsageKey, queryFn: () => api.getDiskUsage() })
}

/** Перечень очистки: `sbx prune --dry-run`, ничего не удаляет */
export function useCleanupPreview(enabled: boolean) {
  return useQuery({
    queryKey: diskCleanupKey,
    queryFn: (): Promise<DiskCleanupPreview> => api.getCleanupPreview(),
    enabled,
  })
}

/** Уровни журнала демона по категориям */
export function useLogLevels() {
  return useQuery({
    queryKey: logLevelsKey,
    queryFn: (): Promise<DaemonLogLevels> => api.getLogLevels(),
  })
}

/** Состав архива: части, доступность и папка по умолчанию */
export function useArchivePlan(enabled: boolean) {
  return useQuery({
    queryKey: archivePlanKey,
    queryFn: (): Promise<ArchivePlan> => api.getArchivePlan(),
    enabled,
  })
}

/** Замер скорости записи: до трёх секунд, поэтому обычная мутация */
export function useMeasureDiskSpeed() {
  return useMutation({ mutationFn: () => api.measureDiskSpeed() })
}

/** Операция области: опрос, пока идёт; события обновляют кеш */
export function useDiskOperation(id: string | null) {
  return useQuery({
    queryKey: queryKeys.operation(id ?? ''),
    queryFn: () => api.getOperation(id as string),
    enabled: id !== null,
    refetchInterval: (query) => {
      const status = query.state.data?.status
      return status === 'queued' ||
        status === 'running' ||
        status === 'cancelling'
        ? POLL_MS
        : false
    },
  })
}

/** Очистка подтверждённых кандидатов — операция `system.disk_cleanup` */
export function useSubmitDiskCleanup() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (candidates: string[]) => api.submitDiskCleanup(candidates),
    onSuccess: (operation) => rememberOperation(queryClient, operation),
  })
}

/** Смена уровня журнала демона — операция `system.log_level` */
export function useSubmitLogLevel() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: LogLevelBody) => api.submitLogLevel(body),
    onSuccess: (operation) => rememberOperation(queryClient, operation),
  })
}

/** Сборка диагностического архива — операция `system.diagnostics_export` */
export function useSubmitArchive() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (request: ArchiveRequest) => api.submitArchive(request),
    onSuccess: (operation) => rememberOperation(queryClient, operation),
  })
}

/**
 * Перечитать область после завершённой операции (страховка для экранов
 * без потока событий): очистка — место, «Доктора» и песочницы; уровень
 * журнала — уровни и «Доктора»; архив перечитывать нечего.
 */
export function useRefreshAfterDiskOperation(operation: Operation | undefined) {
  const queryClient = useQueryClient()
  const type = operation?.type
  const status = operation?.status
  useEffect(() => {
    if (
      status !== 'succeeded' &&
      status !== 'failed' &&
      status !== 'interrupted'
    ) {
      return
    }
    if (type === 'system.disk_cleanup') {
      void queryClient.invalidateQueries({ queryKey: ['diagnostics'] })
      void queryClient.invalidateQueries({ queryKey: queryKeys.sandboxes })
    } else if (type === 'system.log_level') {
      void queryClient.invalidateQueries({ queryKey: ['diagnostics'] })
      void queryClient.invalidateQueries({ queryKey: logLevelsKey })
    }
  }, [type, status, queryClient])
}
