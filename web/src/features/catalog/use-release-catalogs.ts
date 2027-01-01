// Общий источник каталогов хранилищ и обновлений выпусков (T-3.14.10,
// FR-REG-17): один набор запросов (GET /stores + GET /stores/{id}/catalog)
// для /catalog и /runs. Ошибки чтения хранилищ здесь не показываются:
// обновления — вспомогательные сведения, страницы без них живут.

import { useMemo } from 'react'
import { useQueries, type UseQueryResult } from '@tanstack/react-query'

import { api } from '@/shared/api'
import type {
  ProfileView,
  StoreCatalog,
  StoreSummary,
} from '@/shared/api/contracts'
import { storeKeys, useStores } from '@/features/stores/use-stores'

import {
  releaseUpdatesFor,
  storeLabel,
  type CatalogEntry,
  type ReleaseUpdate,
} from './model'

export interface StoreCatalogsResult {
  storesQuery: UseQueryResult<StoreSummary[]>
  storeList: StoreSummary[]
  catalogQueries: UseQueryResult<StoreCatalog>[]
  entries: CatalogEntry[]
}

/**
 * Подключённые хранилища и выпуски их каталогов одним списком.
 * Список хранилищ не прочитан — пусто; каталог одного хранилища не читается —
 * его выпуски пропускаются, остальные остаются.
 */
export function useStoreCatalogs(): StoreCatalogsResult {
  const storesQuery = useStores()
  const storeList = useMemo<StoreSummary[]>(
    () => storesQuery.data ?? [],
    [storesQuery.data],
  )
  const catalogQueries = useQueries({
    queries: storeList.map((store) => ({
      queryKey: storeKeys.catalog(store.id),
      queryFn: () => api.catalog(store.id),
    })),
  })
  const entries = useMemo<CatalogEntry[]>(() => {
    const result: CatalogEntry[] = []
    storeList.forEach((store, index) => {
      const data = catalogQueries[index]?.data
      if (!data) return
      for (const item of data.items) {
        result.push({
          storeId: store.id,
          storeTitle: storeLabel(store),
          storeKind: store.kind,
          item,
        })
      }
    })
    return result
  }, [storeList, catalogQueries])
  return { storesQuery, storeList, catalogQueries, entries }
}

export interface ReleaseUpdatesResult {
  updates: ReleaseUpdate[]
  byProfileId: Map<string, ReleaseUpdate>
}

/** Более новые версии образов профилей по каталогам всех подключённых хранилищ */
export function useReleaseUpdates(
  profiles: readonly ProfileView[],
): ReleaseUpdatesResult {
  const { entries } = useStoreCatalogs()
  return useMemo<ReleaseUpdatesResult>(() => {
    const updates = releaseUpdatesFor(entries, profiles)
    const byProfileId = new Map<string, ReleaseUpdate>()
    for (const update of updates) {
      byProfileId.set(update.profile.profile.id, update)
    }
    return { updates, byProfileId }
  }, [entries, profiles])
}
