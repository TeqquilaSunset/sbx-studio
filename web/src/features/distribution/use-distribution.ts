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
import type {
  KitPublishBody,
  KitZipView,
  ReleaseStatus,
  TarCopyBody,
  TarPublishBody,
  TarView,
  TemplateView,
} from '@/shared/api/contracts'

export const distributionKeys = {
  templates: ['distribution', 'templates'] as const,
  tars: ['distribution', 'tars'] as const,
  releaseStatus: ['distribution', 'release-status'] as const,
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
    mutationFn: (variables: {
      path: string
      replace?: boolean
    }): Promise<Operation> =>
      variables.replace === true
        ? api.importTemplate(variables.path, true)
        : api.importTemplate(variables.path),
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}

/** Копировать тар в папку операцией `dist.copy` (T-3.5.1) */
export function useCopyTar() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (variables: {
      name: string
      body: TarCopyBody
    }): Promise<Operation> => api.copyTar(variables.name, variables.body),
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}

/** Опубликовать тары в GitHub Release операцией `dist.publish` (T-3.5.2) */
export function usePublishTars() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: TarPublishBody): Promise<Operation> =>
      api.publishTars(body),
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}

/** Наличие и вход GitHub CLI для публикации релиза (T-3.5.2) */
export function useReleaseStatus(
  enabled: boolean,
): UseQueryResult<ReleaseStatus> {
  return useQuery({
    queryKey: distributionKeys.releaseStatus,
    queryFn: () => api.releaseStatus(),
    enabled,
    staleTime: 0,
  })
}

/** Упаковать кит текущего рендера в zip (T-3.5.3) */
export function useZipKit() {
  return useMutation({
    mutationFn: (imageId: string): Promise<KitZipView> => api.zipKit(imageId),
  })
}

/** Опубликовать кит v3 в OCI-хранилище операцией `dist.push` (T-3.1.10) */
export function usePublishKit() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (variables: {
      imageId: string
      body: KitPublishBody
    }): Promise<Operation> => api.publishKit(variables.imageId, variables.body),
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}

const isActiveStatus = (status: Operation['status']): boolean =>
  status === 'queued' || status === 'running' || status === 'cancelling'

/** Терминальный статус операции: дальнейшее ожидание бессмысленно */
export function isTerminalOperationStatus(
  status: Operation['status'],
): boolean {
  return (
    status === 'succeeded' || status === 'failed' || status === 'interrupted'
  )
}

/**
 * Дождаться завершения поданной операции: опрос GET /operations/{id}
 * с интервалом OPERATION_POLL_MS, пока статус не станет терминальным.
 */
export async function waitForOperation(
  submitted: Operation,
): Promise<Operation> {
  let current = submitted
  while (!isTerminalOperationStatus(current.status)) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, OPERATION_POLL_MS)
    })
    current = await api.getOperation(current.id)
  }
  return current
}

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
    // Публикация кита могла изменить каталог хранилища и список публикаций.
    void queryClient.invalidateQueries({ queryKey: ['stores'] })
    void queryClient.invalidateQueries({ queryKey: ['publications'] })
  }, [opId, operation.data, queryClient])

  return operation
}
