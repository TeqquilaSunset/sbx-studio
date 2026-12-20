// Хуки MCP-серверов (T-3.7.8, FR-MCP-01…06): список, карточка, состояние
// авторизации и операции mcp.add/remove/load/unload/auth/auth_remove.
// Ответы операций кладутся в общий кеш; список перечитывается по событиям
// (events.ts) и после завершения собственной операции.

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query'

import { api, applyOperation, type Operation } from '@/shared/api'
import type {
  McpAuthStatusView,
  McpServerBody,
  McpServerDetailView,
  McpServerView,
} from '@/shared/api/contracts'

/** Ключи кеша MCP-серверов; список — префикс карточки для перечитывания */
export const mcpKeys = {
  servers: ['mcp', 'servers'] as const,
  server: (name: string) => ['mcp', 'servers', name] as const,
  auth: (name: string) => ['mcp', 'auth', name] as const,
}

/** Список зарегистрированных MCP-серверов */
export function useMcpServers(enabled = true): UseQueryResult<McpServerView[]> {
  return useQuery({
    queryKey: mcpKeys.servers,
    queryFn: () => api.listServers(),
    enabled,
    staleTime: 5_000,
  })
}

/** Карточка MCP-сервера (подробности регистрации и OAuth) */
export function useMcpServer(
  name: string,
  enabled = true,
): UseQueryResult<McpServerDetailView> {
  return useQuery({
    queryKey: mcpKeys.server(name),
    queryFn: () => api.readServer(name),
    enabled: enabled && name !== '',
    staleTime: 5_000,
  })
}

/** Состояние авторизации OAuth MCP-сервера */
export function useMcpAuthStatus(
  name: string,
  enabled = true,
): UseQueryResult<McpAuthStatusView> {
  return useQuery({
    queryKey: mcpKeys.auth(name),
    queryFn: () => api.readAuthStatus(name),
    enabled: enabled && name !== '',
    staleTime: 5_000,
  })
}

/** Регистрация сервера операцией `mcp.add` */
export function useAddMcpServer() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: McpServerBody): Promise<Operation> =>
      api.addServer(body),
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}

/** Удаление регистрации операцией `mcp.remove` */
export function useRemoveMcpServer() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (name: string): Promise<Operation> => api.removeServer(name),
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}

export interface McpSandboxVariables {
  name: string
  sandbox: string
}

/** Подключение сервера к песочнице операцией `mcp.load` */
export function useLoadMcpServer() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (variables: McpSandboxVariables): Promise<Operation> =>
      api.loadServer(variables.name, variables.sandbox),
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}

/** Отключение сервера от песочницы операцией `mcp.unload` */
export function useUnloadMcpServer() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (variables: McpSandboxVariables): Promise<Operation> =>
      api.unloadServer(variables.name, variables.sandbox),
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}

export interface McpAuthVariables {
  name: string
  scopes: string[]
  noScope?: boolean
}

/** Запуск авторизации OAuth операцией `mcp.auth` */
export function useStartMcpAuth() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (variables: McpAuthVariables): Promise<Operation> =>
      api.startAuth(
        variables.name,
        variables.scopes,
        variables.noScope ?? false,
      ),
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}

/** Удаление сохранённой авторизации операцией `mcp.auth_remove` */
export function useRemoveMcpAuth() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (name: string): Promise<Operation> => api.removeAuth(name),
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}
