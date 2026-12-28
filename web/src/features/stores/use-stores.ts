// Серверное состояние хранилищ (T-3.1.11, T-3.1.12, FR-REG-01/05/09): ключи
// кеша, список подключений, каталог выпусков, публикации и слежение за
// операциями импорта и публикации. Сохранение и удаление инвалидируют список,
// документ и проверку библиотеки.

import { useEffect, useRef } from 'react'
import {
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query'

import {
  api,
  queryKeys,
  shareOperation,
  type Operation,
  type PublicationView,
  type StoreCatalog,
  type StorePublishPreview,
  type StoreReleasePassport,
  type StoreSummary,
} from '@/shared/api'

const OPERATION_POLL_MS = 400

export const storeKeys = {
  list: ['stores', 'list'] as const,
  document: (id: string) => ['stores', 'document', id] as const,
  catalogs: ['stores', 'catalog'] as const,
  catalog: (id: string) => ['stores', 'catalog', id] as const,
  passport: (id: string, image: string, version: string) =>
    ['stores', 'passport', id, image, version] as const,
  preview: (id: string, image: string, version?: string) =>
    ['stores', 'preview', id, image, version ?? ''] as const,
}

export const publicationKeys = {
  all: ['publications'] as const,
  list: (image?: string, store?: string) =>
    ['publications', 'list', image ?? '', store ?? ''] as const,
}

export function useStores(enabled = true): UseQueryResult<StoreSummary[]> {
  return useQuery({
    queryKey: storeKeys.list,
    queryFn: () => api.listStores(),
    enabled,
  })
}

/** Каталог выпусков хранилища (GET /stores/{id}/catalog) */
export function useStoreCatalog(storeId: string): UseQueryResult<StoreCatalog> {
  return useQuery({
    queryKey: storeKeys.catalog(storeId),
    queryFn: () => api.catalog(storeId),
    enabled: storeId !== '',
  })
}

/** Паспорт выпуска до импорта (GET /stores/{id}/catalog/passport) */
export function useReleasePassport(
  storeId: string | null,
  image: string,
  version: string,
  enabled = true,
): UseQueryResult<StoreReleasePassport> {
  return useQuery({
    queryKey: storeKeys.passport(storeId ?? '', image, version),
    queryFn: () => api.releasePassport(storeId as string, image, version),
    enabled:
      enabled &&
      storeId !== null &&
      storeId !== '' &&
      image !== '' &&
      version !== '',
  })
}

/** Публикации образа (или все) по состоянию ядра (GET /publications) */
export function usePublications(
  image?: string,
  store?: string,
  enabled = true,
): UseQueryResult<PublicationView[]> {
  return useQuery({
    queryKey: publicationKeys.list(image, store),
    queryFn: () => api.publications(image, store),
    enabled,
  })
}

/** Предпросмотр паспорта публикации выбранного хранилища */
export function usePublishPreview(
  storeId: string | null,
  image: string,
  enabled = true,
): UseQueryResult<StorePublishPreview> {
  return useQuery({
    queryKey: storeKeys.preview(storeId ?? '', image),
    queryFn: () => api.publishPreview(storeId as string, image),
    enabled: enabled && storeId !== null && storeId !== '',
  })
}

export function isActiveOperation(status: Operation['status']): boolean {
  return status === 'queued' || status === 'running' || status === 'cancelling'
}

/**
 * Слежение за операцией хранилища: состояние читается из общего кеша
 * операций (события op.updated пишут туда же), опрос — запасной путь.
 * По завершении каталоги, хранилища, публикации и библиотека перечитываются.
 */
export function useStoreOperation(
  opId: string | null,
): UseQueryResult<Operation> {
  const queryClient = useQueryClient()
  const handled = useRef<string | null>(null)
  const operation = useQuery({
    queryKey: queryKeys.operation(opId ?? ''),
    queryFn: () => api.getOperation(opId as string),
    enabled: opId !== null,
    structuralSharing: shareOperation,
    refetchInterval: (query) => {
      const status = query.state.data?.status
      return status !== undefined && isActiveOperation(status)
        ? OPERATION_POLL_MS
        : false
    },
  })

  useEffect(() => {
    const data = operation.data
    if (!opId || !data || handled.current === opId) return
    if (isActiveOperation(data.status)) return
    handled.current = opId
    void queryClient.invalidateQueries({ queryKey: storeKeys.catalogs })
    void queryClient.invalidateQueries({ queryKey: storeKeys.list })
    void queryClient.invalidateQueries({ queryKey: publicationKeys.all })
    void queryClient.invalidateQueries({ queryKey: ['library'] })
  }, [opId, operation.data, queryClient])

  return operation
}
