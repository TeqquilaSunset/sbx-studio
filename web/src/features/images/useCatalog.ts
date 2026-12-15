// Хук каталога агентов и инструментов движка: TanStack Query, как соседние
// запросы. Каталог статичен — кеш не устаревает.

import { useQuery, type UseQueryResult } from '@tanstack/react-query'

import type { Catalog } from '@/shared/api/contracts'

import { readCatalog } from './api'

export const catalogQueryKey = ['catalog'] as const

export function useCatalog(): UseQueryResult<Catalog> {
  return useQuery({
    queryKey: catalogQueryKey,
    queryFn: readCatalog,
    staleTime: Infinity,
  })
}
