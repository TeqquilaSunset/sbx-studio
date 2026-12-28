// Хук каталога агентов и инструментов движка: TanStack Query, как соседние
// запросы. Каталог статичен — кеш не устаревает; тексты выбираются по языку
// интерфейса (T-3.13.91).

import { useQuery, type UseQueryResult } from '@tanstack/react-query'

import type { Catalog } from '@/shared/api/contracts'
import { localizeCatalog } from '@/shared/api/domains/catalog'
import { useLocale } from '@/shared/lib/language'

import { readCatalog } from './api'

export const catalogQueryKey = ['catalog'] as const

export function useCatalog(): UseQueryResult<Catalog> {
  const language = useLocale()
  return useQuery({
    queryKey: catalogQueryKey,
    queryFn: readCatalog,
    select: (catalog) => localizeCatalog(catalog, language),
    staleTime: Infinity,
  })
}
