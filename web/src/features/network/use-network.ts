// Хуки сети (T-2.6): политика, хосты образа, правила песочницы, журнал.
// Серверное состояние живёт в кеше TanStack Query; операция правил обновляет
// кеш через applyOperation, а списки перечитываются по её завершении.

import { useEffect, useRef } from 'react'
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query'

import { api, applyOperation, type Operation } from '@/shared/api'
import type {
  GlobalPolicyView,
  HostEntry,
  PolicyLogView,
  RuleCreateRequest,
  RuleView,
} from '@/shared/api/domains/network-rules'

export const networkKeys = {
  policy: ['network', 'policy'] as const,
  hosts: (imageId: string) => ['network', 'hosts', imageId] as const,
  rules: (sandbox: string) => ['network', 'rules', sandbox] as const,
  rulesAll: ['network', 'rules'] as const,
  log: (sandbox: string, showHidden: boolean) =>
    ['network', 'log', sandbox, showHidden] as const,
  logAll: ['network', 'log'] as const,
  operation: (id: string) => ['network', 'operation', id] as const,
}

/** Показ журнала обновляется не чаще раза в 5 секунд, пока экран открыт */
export const NETWORK_LOG_REFRESH_MS = 5_000
const OPERATION_POLL_MS = 400

export function useGlobalPolicy(): UseQueryResult<GlobalPolicyView> {
  return useQuery({
    queryKey: networkKeys.policy,
    queryFn: () => api.getGlobalPolicy(),
    staleTime: 60_000,
  })
}

export function useImageHosts(
  imageId: string | undefined,
  enabled = true,
): UseQueryResult<HostEntry[]> {
  return useQuery({
    queryKey: networkKeys.hosts(imageId ?? ''),
    queryFn: () => api.listImageHosts(imageId as string),
    enabled: enabled && imageId !== undefined && imageId !== '',
    staleTime: 10_000,
  })
}

export function useSandboxRules(
  sandbox: string | undefined,
): UseQueryResult<RuleView[]> {
  return useQuery({
    queryKey: networkKeys.rules(sandbox ?? ''),
    queryFn: () => api.listSandboxRules(sandbox as string),
    enabled: sandbox !== undefined && sandbox !== '',
    staleTime: 5_000,
  })
}

/** Журнал отсечённых: ручное обновление и автоопрос раз в 5 секунд */
export function useNetworkLog(options: {
  sandbox?: string
  showHidden?: boolean
  limit?: number
}): UseQueryResult<PolicyLogView> {
  const sandbox = options.sandbox ?? ''
  const showHidden = options.showHidden ?? false
  const limit = options.limit ?? 200
  return useQuery({
    queryKey: networkKeys.log(sandbox, showHidden),
    queryFn: () =>
      api.getNetworkLog({
        ...(sandbox ? { sandbox } : {}),
        showHidden,
        limit,
      }),
    refetchInterval: NETWORK_LOG_REFRESH_MS,
    refetchIntervalInBackground: false,
    staleTime: 2_000,
  })
}

export function useCreateSandboxRule() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (variables: {
      sandbox: string
      decision: RuleCreateRequest['decision']
      resources: string[]
    }): Promise<Operation> =>
      api.createSandboxRule(variables.sandbox, {
        decision: variables.decision,
        resources: variables.resources,
      }),
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}

export function useRemoveSandboxRule() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (variables: { sandbox: string; ruleId: string }) =>
      api.removeSandboxRule(variables.sandbox, variables.ruleId),
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}

/**
 * Перечитать правила и журнал, когда операция правил завершилась.
 * Пока операция идёт, кеш операции опрашивается; события `op.updated`
 * приходят в кеш общим мостом и тоже закрывают ожидание.
 */
export function useRefreshOnRuleOperation(opId: string | null): void {
  const queryClient = useQueryClient()
  const handled = useRef<string | null>(null)
  const operation = useQuery({
    queryKey: networkKeys.operation(opId ?? ''),
    queryFn: () => api.getOperation(opId as string),
    enabled: opId !== null,
    refetchInterval: (query) => {
      const status = query.state.data?.status
      return status === 'queued' ||
        status === 'running' ||
        status === 'cancelling'
        ? OPERATION_POLL_MS
        : false
    },
  })

  useEffect(() => {
    const data = operation.data
    if (!opId || !data || handled.current === opId) return
    if (
      data.status === 'queued' ||
      data.status === 'running' ||
      data.status === 'cancelling'
    ) {
      return
    }
    handled.current = opId
    void queryClient.invalidateQueries({ queryKey: networkKeys.rulesAll })
    void queryClient.invalidateQueries({ queryKey: networkKeys.logAll })
  }, [opId, operation.data, queryClient])
}
