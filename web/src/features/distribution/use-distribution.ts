// Хуки шаблонов и таров (T-2.3.6…10, SC-11, SC-20): списки, подача операций
// удаления, экспорта и импорта. После завершения операции списки шаблонов и
// таров перечитываются (приём useRefreshOnRuleOperation из сети).

import { useEffect, useRef } from 'react'
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query'

import {
  api,
  applyOperation,
  queryKeys,
  shareOperation,
  type Operation,
} from '@/shared/api'
import type { TarView, TemplateView } from '@/shared/api/contracts'

export const distributionKeys = {
  templates: ['distribution', 'templates'] as const,
  tars: ['distribution', 'tars'] as const,
}

const OPERATION_POLL_MS = 400

export function useTemplates(enabled = true): UseQueryResult<TemplateView[]> {
  return useQuery({
    queryKey: distributionKeys.templates,
    queryFn: () => api.listTemplates(),
    enabled,
  })
}

export function useTars(): UseQueryResult<TarView[]> {
  return useQuery({
    queryKey: distributionKeys.tars,
    queryFn: () => api.listTars(),
  })
}

export function useRemoveTemplate() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (reference: string): Promise<Operation> =>
      api.removeTemplate(reference),
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}

export function useExportImage() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (imageId: string): Promise<Operation> =>
      api.exportImage(imageId),
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}

export function useImportTemplate() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (path: string): Promise<Operation> => api.importTemplate(path),
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}

const isActiveStatus = (status: Operation['status']): boolean =>
  status === 'queued' || status === 'running' || status === 'cancelling'

/**
 * Слежение за операцией раздачи: состояние читается из общего кеша операций
 * (события op.updated пишут туда же), опрос — запасной путь. По завершении
 * операции шаблоны, тары и строки списка образов перечитываются.
 */
export function useDistributionOperation(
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
      return status !== undefined && isActiveStatus(status)
        ? OPERATION_POLL_MS
        : false
    },
  })

  useEffect(() => {
    const data = operation.data
    if (!opId || !data || handled.current === opId) return
    if (isActiveStatus(data.status)) return
    handled.current = opId
    void queryClient.invalidateQueries({ queryKey: distributionKeys.templates })
    void queryClient.invalidateQueries({ queryKey: distributionKeys.tars })
    void queryClient.invalidateQueries({
      queryKey: ['library', 'images', 'list'],
    })
  }, [opId, operation.data, queryClient])

  return operation
}
