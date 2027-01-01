// Серверное состояние профиля компании (FR-REG-14, SC-35, T-3.14.16):
// ключи кеша, предпросмотр, подача операции `company.apply` и перечитывание
// зависимых данных после её завершения.

import { useEffect } from 'react'
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from '@tanstack/react-query'

import {
  api,
  applyOperation,
  isTerminalOperationStatus,
  queryKeys,
} from '@/shared/api'
import type { CompanyApplyPreview, Operation } from '@/shared/api/contracts'

export const companyKeys = {
  all: ['company'] as const,
  preview: (storeId: string) =>
    ['company', 'profile', 'preview', storeId] as const,
}

/**
 * Перечитать всё, что меняет применённый профиль: настройки приложения,
 * таблицу `sbx`, сертификаты, провайдеров, хранилища, библиотеку и «Доктора».
 * Операцию могут запустить с «Доктора», из диалога или из журнала — кеши
 * общие для всех экранов.
 */
export function invalidateAfterCompanyApply(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: companyKeys.all })
  void queryClient.invalidateQueries({ queryKey: ['diagnostics'] })
  void queryClient.invalidateQueries({ queryKey: queryKeys.settings })
  void queryClient.invalidateQueries({ queryKey: ['stores'] })
  void queryClient.invalidateQueries({ queryKey: ['library'] })
  void queryClient.invalidateQueries({ queryKey: ['sbx-settings'] })
  void queryClient.invalidateQueries({ queryKey: ['certificates'] })
  void queryClient.invalidateQueries({ queryKey: ['providers'] })
}

/** Предпросмотр «что изменится» профиля компании в хранилище */
export function useCompanyProfilePreview(
  storeId: string,
  enabled = true,
): UseQueryResult<CompanyApplyPreview> {
  return useQuery({
    queryKey: companyKeys.preview(storeId),
    queryFn: () => api.getCompanyProfilePreview(storeId),
    enabled: enabled && storeId !== '',
    retry: false,
  })
}

/** Подача операции `company.apply`; операция сразу попадает в общий кеш */
export function useApplyCompanyProfile() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (storeId: string) => api.applyCompanyProfile(storeId),
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
      void queryClient.invalidateQueries({ queryKey: queryKeys.operations })
    },
  })
}

/** По завершении операции профиля перечитывает здоровье, настройки и данные */
export function useRefreshAfterCompanyOperation(
  operation: Operation | undefined,
): void {
  const queryClient = useQueryClient()
  const status = operation?.status
  useEffect(() => {
    if (operation?.type !== 'company.apply') return
    if (status === undefined || !isTerminalOperationStatus(status)) return
    invalidateAfterCompanyApply(queryClient)
  }, [operation?.type, status, queryClient])
}
