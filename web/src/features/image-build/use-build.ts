// Хуки конвейера сборки образа (T-2.3.2/3/5): подача сборки, предпроверка,
// отчёт о последней сборке и слежение за активной сборкой образа. Серверное
// состояние живёт в кеше TanStack Query; события op.updated кладут операцию
// в кеш через applyOperation, завершение операции перечитывает отчёт.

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
  BuildReport3,
  BuildRequest,
  OperationStatus,
  PreflightReport,
} from '@/shared/api/contracts'
import { useOperations } from '@/shared/api/queries'

export const buildKeys = {
  report: (imageId: string) => ['build', 'report', imageId] as const,
  image: (imageId: string) => ['build', 'image', imageId] as const,
}

const OPERATION_POLL_MS = 400

const isActiveStatus = (status: OperationStatus | undefined): boolean =>
  status === 'queued' || status === 'running' || status === 'cancelling'

export const isTerminalOperation = (status: OperationStatus): boolean =>
  status === 'succeeded' || status === 'failed' || status === 'interrupted'

/** Ответ запроса не откатывает состояние операции, полученное событием */
export function useTrackedOperation(
  id: string | null | undefined,
): UseQueryResult<Operation> {
  return useQuery({
    queryKey: queryKeys.operation(id ?? ''),
    queryFn: () => api.getOperation(id as string),
    enabled: id !== null && id !== undefined && id !== '',
    structuralSharing: shareOperation,
    refetchInterval: (query) => {
      const status = (query.state.data as Operation | undefined)?.status
      return isActiveStatus(status) ? OPERATION_POLL_MS : false
    },
  })
}

export interface BuildSubmit {
  imageId: string
  /** Параметры сборки: шаблон и временные подмены версий инструментов */
  body?: BuildRequest
}

/** Подать сборку образа: операция сразу кладётся в кеш операций */
export function useSubmitBuild() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ imageId, body }: BuildSubmit) =>
      body === undefined
        ? api.buildImage(imageId)
        : api.buildImage(imageId, body),
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
      if (isTerminalOperation(operation.status)) {
        void queryClient.invalidateQueries({
          queryKey: ['library', 'images', 'states'],
        })
        void queryClient.invalidateQueries({
          queryKey: ['library', 'images', 'list'],
        })
      }
    },
  })
}

/** Предпроверка образа перед сборкой: ассеты, кэш и замечания */
export function usePreflight(imageId: string) {
  return useMutation<PreflightReport, unknown, void>({
    mutationFn: () => api.preflightImage(imageId),
  })
}

/**
 * Отчёт о последней сборке. Когда операция сборки завершается, отчёт
 * перечитывается: события `op.updated` приходят в кеш операции общим мостом,
 * опрос — запасной путь на случай пропущенного события.
 */
export function useImageReport(
  imageId: string,
  enabled = true,
  operationId?: string | null,
): UseQueryResult<BuildReport3 | null> {
  const queryClient = useQueryClient()
  const handled = useRef<string | null>(null)
  const opId = operationId ?? null
  const operation = useTrackedOperation(opId)

  useEffect(() => {
    const data = operation.data
    if (!opId || !data || handled.current === opId) return
    if (!isTerminalOperation(data.status)) return
    handled.current = opId
    void queryClient.invalidateQueries({
      queryKey: buildKeys.report(imageId),
      exact: true,
    })
    // После сборки состояние образа и строки списка могли измениться
    void queryClient.invalidateQueries({
      queryKey: ['library', 'images', 'states'],
    })
    void queryClient.invalidateQueries({
      queryKey: ['library', 'images', 'list'],
    })
  }, [opId, operation.data, queryClient, imageId])

  return useQuery({
    queryKey: buildKeys.report(imageId),
    queryFn: () => api.imageReport(imageId),
    enabled: enabled && imageId !== '',
  })
}

/** Активная сборка этого образа из кеша операций (если уже идёт) */
export function useActiveBuild(imageId: string): Operation | null {
  const operations = useOperations()
  const active = (operations.data ?? []).find(
    (operation) =>
      operation.type === 'image.build' &&
      operation.object === imageId &&
      isActiveStatus(operation.status),
  )
  return active ?? null
}
