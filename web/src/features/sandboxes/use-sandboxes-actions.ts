// Хуки действий песочниц: подача операций запуска, остановки, перезапуска и
// удаления, слежение за операцией и перечитывание списка/карточки по её
// завершении (приём useRefreshOnRuleOperation из сети).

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
  type TerminalOpened,
  type TerminalSession,
} from '@/shared/api'

const OPERATION_POLL_MS = 400

export type SandboxActionKind = 'start' | 'stop' | 'restart' | 'remove'

export interface SandboxActionVariables {
  kind: SandboxActionKind
  name: string
  /** Имя подтверждения для удаления (третий класс опасности) */
  confirmName?: string
}

export function isActiveStatus(status: Operation['status']): boolean {
  return status === 'queued' || status === 'running' || status === 'cancelling'
}

/** Операция действия с песочницей: ответ сразу кладётся в общий кеш */
export function useSandboxAction() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (variables: SandboxActionVariables): Promise<Operation> => {
      switch (variables.kind) {
        case 'start':
          return api.startSandbox(variables.name)
        case 'stop':
          return api.stopSandbox(variables.name)
        case 'restart':
          return api.restartSandbox(variables.name)
        case 'remove':
          return api.removeSandbox(
            variables.name,
            variables.confirmName === undefined
              ? {}
              : { confirmName: variables.confirmName },
          )
      }
    },
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}

export interface OpenTerminalVariables {
  name: string
  session: TerminalSession
}

/** Открыть внешнее окно терминала с сеансом песочницы (FR-SBX-08, FR-CLI-05) */
export function useOpenTerminal() {
  return useMutation({
    mutationFn: (variables: OpenTerminalVariables): Promise<TerminalOpened> =>
      api.openTerminal(variables.name, variables.session),
  })
}

export interface SandboxOperationState {
  /** Текущее состояние операции: из ответа и из опроса */
  current: Operation | null
  active: boolean
  /** Ошибка завершившейся операции */
  error: Operation['error']
}

/**
 * Слежение за операцией действия: пока операция активна, кеш опрашивается
 * (события op.updated приходят в общий кеш мостом). По завершении списки
 * песочниц и операций перечитываются, затем вызывается onDone.
 */
export function useSandboxOperation(
  operation: Operation | null,
  onDone?: (operation: Operation) => void,
): SandboxOperationState {
  const queryClient = useQueryClient()
  const active = operation !== null && isActiveStatus(operation.status)
  const query: UseQueryResult<Operation> = useQuery({
    queryKey: queryKeys.operation(operation?.id ?? ''),
    queryFn: () => api.getOperation(operation?.id as string),
    enabled: active,
    structuralSharing: shareOperation,
    refetchInterval: (state) => {
      const status = state.state.data?.status ?? operation?.status
      return status !== undefined && isActiveStatus(status)
        ? OPERATION_POLL_MS
        : false
    },
  })
  const current = query.data ?? operation
  const handled = useRef<string | null>(null)
  const onDoneRef = useRef(onDone)
  useEffect(() => {
    onDoneRef.current = onDone
  })

  useEffect(() => {
    if (!current) return
    if (isActiveStatus(current.status)) return
    if (handled.current === current.id) return
    handled.current = current.id
    void queryClient.invalidateQueries({ queryKey: ['sandboxes'] })
    void queryClient.invalidateQueries({ queryKey: queryKeys.operations })
    onDoneRef.current?.(current)
  }, [current, queryClient])

  return {
    current,
    active: current !== null && isActiveStatus(current.status),
    error: current?.status === 'failed' ? (current.error ?? null) : null,
  }
}
