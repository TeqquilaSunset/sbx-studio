// Запросы серверного состояния. Серверное состояние живёт только в кеше
// TanStack Query; обновление — по событиям (10.10.3).

import { useQuery, type UseQueryResult } from '@tanstack/react-query'

import { api } from './index'
import { queryKeys } from './events'
import type { Operation, SystemStatus } from './contracts'

export function useSystemStatus(): UseQueryResult<SystemStatus> {
  return useQuery({
    queryKey: queryKeys.status,
    queryFn: () => api.systemStatus(),
    staleTime: 30_000,
  })
}

export function useOperations(limit = 50): UseQueryResult<Operation[]> {
  return useQuery({
    queryKey: queryKeys.operations,
    queryFn: () => api.listOperations(limit),
  })
}

export function useOperation(
  id: string | undefined,
): UseQueryResult<Operation> {
  return useQuery({
    queryKey: queryKeys.operation(id ?? ''),
    queryFn: () => api.getOperation(id as string),
    enabled: id !== undefined,
  })
}

export interface AuthState {
  authorized: boolean
}

export function useSession(): UseQueryResult<AuthState> {
  return useQuery({
    queryKey: queryKeys.auth,
    queryFn: async () => ({ authorized: await api.checkSession() }),
    staleTime: 60_000,
  })
}
