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
  isActiveOperationStatus,
  isTerminalOperationStatus,
  type Operation,
} from '@/shared/api'
import type {
  BuildReport3,
  BuildRequest,
  PreflightReport,
} from '@/shared/api/contracts'
import { useOperations, useTrackedOperation } from '@/shared/api/queries'

export const buildKeys = {
  report: (imageId: string) => ['build', 'report', imageId] as const,
  image: (imageId: string) => ['build', 'image', imageId] as const,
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
      if (isTerminalOperationStatus(operation.status)) {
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
    if (!isTerminalOperationStatus(data.status)) return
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
      isActiveOperationStatus(operation.status),
  )
  return active ?? null
}
