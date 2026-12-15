// Запросы «Доктора» (FR-DIA-01..03): состояние окружения, обновление,
// отчёт diagnose и хвост журнала демона. Ядро кеширует отчёт на 5 минут;
// «Проверить снова» — мутация refresh, результат кладётся в кеш запроса.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '@/shared/api'
import type {
  DaemonLogTail,
  DiagnoseReport,
  EnvironmentHealth,
} from '@/shared/api/domains/diagnostics'
import type { UseQueryResult } from '@tanstack/react-query'

export const healthKey = ['diagnostics', 'health'] as const

export const diagnoseKey = ['diagnostics', 'diagnose'] as const

export function useDaemonLogTailKey(maxLines: number | undefined) {
  return ['diagnostics', 'daemon-log', maxLines ?? 1000] as const
}

/** Состояние окружения; кеш ядра обновляется по кнопке «Проверить снова» */
export function useHealth(): UseQueryResult<EnvironmentHealth> {
  return useQuery({
    queryKey: healthKey,
    queryFn: () => api.getHealth(),
    staleTime: 60_000,
  })
}

/** Полная проверка с сетевыми пробами; результат идёт и в кеш запроса */
export function useRefreshHealth() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => api.refreshHealth(),
    onSuccess: (report) => {
      queryClient.setQueryData(healthKey, report)
      // Отчёт diagnose после полной проверки тоже мог обновиться
      void queryClient.invalidateQueries({ queryKey: diagnoseKey })
    },
  })
}

/** Отчёт `sbx diagnose --json` без потерь (FR-DIA-02) */
export function useDiagnoseReport(): UseQueryResult<DiagnoseReport> {
  return useQuery({
    queryKey: diagnoseKey,
    queryFn: () => api.getDiagnoseReport(),
    staleTime: 60_000,
  })
}

/** Хвост журнала демона; предел — 100 000 строк (FR-DIA-03) */
export function useDaemonLogTail(
  maxLines?: number,
): UseQueryResult<DaemonLogTail> {
  return useQuery({
    queryKey: useDaemonLogTailKey(maxLines),
    queryFn: () => api.getDaemonLogTail(maxLines),
    staleTime: 10_000,
  })
}
