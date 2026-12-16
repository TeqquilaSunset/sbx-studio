// Состояние окружения для разделов, зависящих от sbx (T-2.1.15, FR-GEN-10,
// NFR-REL-04): статус ядра говорит, есть ли sbx и демо ли это, здоровье
// «Доктора» — отвечает ли демон и есть ли вход в Docker. Состояния описывают,
// что показать вместо сырой ошибки CLI; в демо-режиме всегда ok.

import { ApiError } from '@/shared/api'
import type { HealthCheck } from '@/shared/api/domains/diagnostics'
import { useSystemStatus } from '@/shared/api/queries'
import { useHealth } from '@/features/diagnostics/use-health'

export type EnvironmentKind =
  'loading' | 'no_sbx' | 'daemon_down' | 'no_auth' | 'ok'

export interface EnvironmentState {
  kind: EnvironmentKind
  /** Проверка `daemon` или `auth`, из-за которой состояние не ok */
  check: HealthCheck | null
  /** Запрос состояния не удался: разделы показывают свои ошибки, как раньше */
  uncertain?: true
}

function unhealthy(
  checks: readonly HealthCheck[],
  id: string,
): HealthCheck | null {
  const check = checks.find((item) => item.id === id) ?? null
  if (check === null) return null
  return check.status === 'fail' || check.status === 'warn' ? check : null
}

export function useEnvironment(): EnvironmentState {
  const status = useSystemStatus()
  const health = useHealth()

  if (status.isPending) return { kind: 'loading', check: null }
  if (status.isError) return { kind: 'ok', check: null, uncertain: true }

  const statusData = status.data
  if (statusData?.demo) return { kind: 'ok', check: null }
  if (statusData?.sbx === null) return { kind: 'no_sbx', check: null }
  if (statusData === undefined)
    return { kind: 'ok', check: null, uncertain: true }

  if (health.isPending) return { kind: 'loading', check: null }
  if (health.isError) {
    if (
      health.error instanceof ApiError &&
      health.error.status === 503 &&
      health.error.body.code === 'system.no_sbx'
    ) {
      return { kind: 'no_sbx', check: null }
    }
    return { kind: 'ok', check: null, uncertain: true }
  }

  const checks = health.data?.checks ?? []
  const daemon = unhealthy(checks, 'daemon')
  if (daemon !== null) return { kind: 'daemon_down', check: daemon }
  const auth = unhealthy(checks, 'auth')
  if (auth !== null) return { kind: 'no_auth', check: auth }
  return { kind: 'ok', check: null }
}
