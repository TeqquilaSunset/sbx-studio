// Запрос оповещений обзора (FR-DASH-04, T-3.6.13): блок «Требует внимания»
// читает GET /alerts; кнопка «Обновить» на обзоре инвалидирует этот запрос.

import { useQuery } from '@tanstack/react-query'
import type { UseQueryResult } from '@tanstack/react-query'

import { api } from '@/shared/api'
import type { AlertsView } from '@/shared/api/domains/alerts'

export const alertsKey = ['alerts'] as const

/** Оповещения обзора: строки, непроверенные виды и момент расчёта */
export function useAlerts(): UseQueryResult<AlertsView> {
  return useQuery({
    queryKey: alertsKey,
    queryFn: () => api.alerts(),
    staleTime: 60_000,
  })
}
