// Хуки входящих разрешений (T-3.2.1, FR-NET-08). Список живёт в кеше
// react-query: стартовое чтение GET /network/approvals, дальше список
// кладётся событием approval.updated (ядро публикует весь список на каждой
// выборке), а после завершения операции policy.approval кеш перечитывается
// общим мостом событий. Карточка и ход ответа — обычные запросы.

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
  ApprovalDetailView,
  ApprovalView,
} from '@/shared/api/domains/network-approvals'

/** Ключ кеша карточки запроса: идентификатор уникален на выборку */
export const approvalDetailKey = (approvalId: string) =>
  ['network', 'approvals', 'detail', approvalId] as const

/**
 * Список ожидающих запросов. `enabled: false` — в разделах, которым сеть
 * недоступна (ограниченный режим), чтобы не собирать 503 в фоне.
 */
export function useApprovals(enabled = true): UseQueryResult<ApprovalView[]> {
  return useQuery({
    queryKey: queryKeys.approvals,
    queryFn: () => api.listApprovals(),
    enabled,
    staleTime: 10_000,
  })
}

/** Карточка запроса с подробностями (`policy approval inspect`) */
export function useApprovalDetail(
  approvalId: string | undefined,
): UseQueryResult<ApprovalDetailView> {
  return useQuery({
    queryKey: approvalDetailKey(approvalId ?? ''),
    queryFn: () => api.readApproval(approvalId as string),
    enabled: approvalId !== undefined && approvalId !== '',
    staleTime: 5_000,
  })
}

/** Ответ вариантом: 202 с операцией `policy.approval` (шаги respond → verify) */
export function useRespondApproval() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (variables: {
      approvalId: string
      option: string
    }): Promise<Operation> =>
      api.respondApproval(variables.approvalId, variables.option),
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}

const isTerminal = (status: Operation['status']): boolean =>
  status === 'succeeded' || status === 'failed' || status === 'interrupted'

/**
 * Ход ответа в диалоге: события op.updated кладут операцию в этот же кеш,
 * опрос — запасной путь, пока операция не завершена. Список запросов
 * перечитывается мостом событий после завершения.
 */
export function useApprovalOperation(
  operationId: string | null,
): UseQueryResult<Operation> {
  return useQuery({
    queryKey: queryKeys.operation(operationId ?? ''),
    queryFn: () => api.getOperation(operationId as string),
    enabled: operationId !== null,
    refetchInterval: (query) => {
      const operation = query.state.data as Operation | undefined
      return operation !== undefined && !isTerminal(operation.status)
        ? 400
        : false
    },
    structuralSharing: shareOperation,
  })
}
