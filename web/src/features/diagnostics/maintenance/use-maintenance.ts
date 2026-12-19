// Действия обслуживания sbx (пакет 3.6): подача операций `system.logout`,
// `system.update`, `system.reset`, слежение за операцией и перечитывание
// зависимых запросов после завершения. «Доктор» перечитывается и по событиям
// `op.updated` (events.ts), этот эффект — страховка для экранов без потока.

import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, applyOperation, queryKeys } from '@/shared/api'
import type { Operation } from '@/shared/api/contracts'
import type { ResetBody } from '@/shared/api/domains/maintenance'
import { distributionKeys } from '@/features/distribution/use-distribution'
import { onboardingKey } from '@/features/onboarding/use-onboarding'
import type { EnvironmentHealth } from '@/shared/api/domains/diagnostics'

/** Действие обслуживания: выход из Docker, обновление или сброс */
export type MaintenanceAction = 'logout' | 'update' | 'reset'

const OPERATION_TYPES: Record<MaintenanceAction, string> = {
  logout: 'system.logout',
  update: 'system.update',
  reset: 'system.reset',
}

const isMaintenanceType = (type: string): boolean =>
  Object.values(OPERATION_TYPES).includes(type)

const isTerminal = (status: Operation['status']): boolean =>
  status === 'succeeded' || status === 'failed' || status === 'interrupted'

/**
 * Перечитать всё, что живёт в sbx, после операции обслуживания: «Доктор»
 * (вход — строка auth), статус системы; выход и сброс меняют песочницы,
 * сброс — ещё шаблоны, ключи и шаги мастера первого запуска
 */
export function refreshAfterMaintenance(
  queryClient: ReturnType<typeof useQueryClient>,
  type: string,
): void {
  void queryClient.invalidateQueries({ queryKey: ['diagnostics'] })
  void queryClient.invalidateQueries({ queryKey: queryKeys.status })
  if (type === 'system.logout' || type === 'system.reset') {
    void queryClient.invalidateQueries({ queryKey: queryKeys.sandboxes })
    void queryClient.invalidateQueries({ queryKey: queryKeys.login })
  }
  if (type === 'system.reset') {
    void queryClient.invalidateQueries({
      queryKey: distributionKeys.templates,
    })
    void queryClient.invalidateQueries({ queryKey: ['environment', 'secrets'] })
    void queryClient.invalidateQueries({ queryKey: onboardingKey })
  }
}

function rememberOperation(
  queryClient: ReturnType<typeof useQueryClient>,
  operation: Operation,
) {
  applyOperation(queryClient, operation)
  void queryClient.invalidateQueries({ queryKey: queryKeys.operations })
}

/** Подать действие обслуживания; операция попадает в кеш и журнал операций */
export function useMaintenanceAction() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (request: { action: MaintenanceAction; body?: ResetBody }) => {
      if (request.action === 'logout') return api.submitLogout()
      if (request.action === 'update') return api.submitUpdate()
      return api.submitReset(request.body ?? { preserveSecrets: false })
    },
    onSuccess: (operation) => rememberOperation(queryClient, operation),
  })
}

/** Операция обслуживания: опрос, пока идёт; события обновляют кеш */
export function useMaintenanceOperation(id: string | null) {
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
 * Следит за завершённой операцией обслуживания и перечитывает зависимые
 * запросы (собственная отправка могла произойти без событий)
 */
export function useRefreshAfterMaintenanceOperation(
  operation: Operation | undefined,
) {
  const queryClient = useQueryClient()
  const type = operation?.type ?? ''
  const status = operation?.status
  useEffect(() => {
    if (!isMaintenanceType(type)) return
    if (status === undefined || !isTerminal(status)) return
    refreshAfterMaintenance(queryClient, type)
  }, [type, status, queryClient])
}

/** Демон запущен — из проверки «демон» «Доктора» (как в блоке демона) */
export function daemonRunning(health: EnvironmentHealth): boolean {
  const check = health.checks.find((item) => item.id === 'daemon')
  if (check === undefined) return false
  return (
    check.status === 'ok' && check.detail.code !== 'health.detail.daemon_down'
  )
}
