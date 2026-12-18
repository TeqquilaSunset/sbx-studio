// Серверное состояние хранилищ (T-3.1.11, FR-REG-01): ключи кеша и список
// подключений текущей библиотеки. Сохранение и удаление инвалидируют список,
// документ и проверку библиотеки.

import { useQuery, type UseQueryResult } from '@tanstack/react-query'

import { api } from '@/shared/api'
import type { StoreSummary } from '@/shared/api/contracts'

export const storeKeys = {
  list: ['stores', 'list'] as const,
  document: (id: string) => ['stores', 'document', id] as const,
}

export function useStores(enabled = true): UseQueryResult<StoreSummary[]> {
  return useQuery({
    queryKey: storeKeys.list,
    queryFn: () => api.listStores(),
    enabled,
  })
}
