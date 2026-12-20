// Хуки сети (T-2.6): политика, хосты образа, правила песочницы, журнал.
// Серверное состояние живёт в кеше TanStack Query; операция правил обновляет
// кеш через applyOperation, а списки перечитываются по её завершении.

import { useEffect, useRef } from 'react'
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query'

import { api, applyOperation, queryKeys, type Operation } from '@/shared/api'
import type {
  GlobalPolicyView,
  HostEntry,
  PolicyLogView,
  RuleCreateRequest,
  RuleView,
} from '@/shared/api/domains/network-rules'
// Домены пакета 3.2: проверка «что если», карточка правила, профили и политика
import type {
  PolicyCheckBody,
  PolicyCheckView,
  PolicyProfilesView,
  RuleDetailView,
} from '@/shared/api/domains/network-inspect'
import type { PolicyMode } from '@/shared/api/domains/network-policy'

export const networkKeys = {
  policy: ['network', 'policy'] as const,
  hosts: (imageId: string) => ['network', 'hosts', imageId] as const,
  rules: (sandbox: string) => ['network', 'rules', sandbox] as const,
  rulesAll: ['network', 'rules'] as const,
  log: (sandbox: string, showHidden: boolean) =>
    ['network', 'log', sandbox, showHidden] as const,
  logAll: ['network', 'log'] as const,
  operation: (id: string) => ['network', 'operation', id] as const,
  check: ['network', 'check'] as const,
  ruleDetails: (ruleId: string) => ['network', 'rule-details', ruleId] as const,
  ruleDetailsAll: ['network', 'rule-details'] as const,
  profiles: ['network', 'profiles'] as const,
  localRules: (sandboxes: string) =>
    ['network', 'local-rules', sandboxes] as const,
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

/** «Что если» (FR-NET-09): проверка адреса политикой демона без запроса */
export function usePolicyCheck(): UseMutationResult<
  PolicyCheckView,
  Error,
  PolicyCheckBody
> {
  return useMutation({
    mutationFn: (request: PolicyCheckBody) => api.checkPolicy(request),
  })
}

/** Подробности правила (FR-NET-04): читаются, когда открыта карточка */
export function useRuleDetails(
  ruleId: string | null,
): UseQueryResult<RuleDetailView> {
  return useQuery({
    queryKey: networkKeys.ruleDetails(ruleId ?? ''),
    queryFn: () => api.readRuleDetails(ruleId as string),
    enabled: ruleId !== null && ruleId !== '',
    staleTime: 5_000,
  })
}

/** Профили управления (FR-NET-11) */
export function usePolicyProfiles(
  enabled = true,
): UseQueryResult<PolicyProfilesView> {
  return useQuery({
    queryKey: networkKeys.profiles,
    queryFn: () => api.readPolicyProfiles(),
    enabled,
    staleTime: 30_000,
  })
}

/**
 * Число локальных (изменяемых) правил по всем песочницам — живой факт
 * для подтверждения смены режима: столько правил пропадёт при сбросе.
 */
export interface LocalRulesSummary {
  editableCount: number
  known: boolean
}

export function useLocalRulesCount(
  sandboxes: readonly string[],
  enabled: boolean,
): LocalRulesSummary {
  const key = sandboxes.join('\n')
  const query = useQuery({
    queryKey: networkKeys.localRules(key),
    queryFn: async () => {
      const lists = await Promise.all(
        sandboxes.map((sandbox) => api.listSandboxRules(sandbox)),
      )
      return lists.reduce(
        (total, rules) => total + rules.filter((rule) => rule.editable).length,
        0,
      )
    },
    enabled: enabled && sandboxes.length > 0,
    staleTime: 10_000,
  })
  return {
    editableCount: query.data ?? 0,
    known: query.data !== undefined,
  }
}

/** Смена режима глобальной политики (FR-NET-10): 202 и операция `policy.init` */
export function useChangePolicyMode(): UseMutationResult<
  Operation,
  Error,
  PolicyMode
> {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (mode: PolicyMode) => api.changePolicyMode(mode),
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}

/** Немедленное применение правил (FR-NET-10): 202 и операция `policy.refresh` */
export function useRefreshPolicy(): UseMutationResult<Operation, Error, void> {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => api.refreshPolicy(),
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}

/**
 * Перечитать сеть (и после policy.init — состояние окружения), когда
 * операция политики завершилась. Дублирует инвалидацию моста событий:
 * экран обновляется сразу, даже если событие `op.updated` ещё не дошло.
 */
export function useRefreshOnPolicyOperation(opId: string | null): void {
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
    void queryClient.invalidateQueries({ queryKey: ['network'] })
    if (data.type === 'policy.init') {
      // Демон перезапускается вместе с песочницами — состояние окружения
      void queryClient.invalidateQueries({ queryKey: queryKeys.status })
      void queryClient.invalidateQueries({ queryKey: ['diagnostics'] })
      void queryClient.invalidateQueries({ queryKey: queryKeys.sandboxes })
    }
  }, [opId, operation.data, queryClient])
}
