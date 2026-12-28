// Хуки встроенного терминала (T-3.3.3, FR-SBX-08): список сеансов песочницы,
// открытие сеанса и закрытие. Ключ списка — ['pty', песочница]; события
// pty.changed инвалидируют его в events.ts, ответы мутаций правят кеш сразу.

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query'

import { api, queryKeys } from '@/shared/api'
import type { PtySessionKind, PtySessionView } from '@/shared/api/contracts'

const DEFAULT_ROWS = 30
const DEFAULT_COLS = 100

/** Ключи кеша сеансов терминала: список — по имени песочницы */
export const ptyKeys = {
  sessions: (sandbox: string) => ['pty', sandbox] as const,
}

/** Сеансы песочницы — открытые и завершённые, не закрытые вручную */
export function usePtySessions(
  sandbox: string,
  enabled = true,
): UseQueryResult<PtySessionView[]> {
  return useQuery({
    queryKey: ptyKeys.sessions(sandbox),
    queryFn: () => api.listSessions(sandbox),
    enabled: enabled && sandbox !== '',
    staleTime: 5_000,
  })
}

export interface OpenPtySessionVariables {
  sandbox: string
  session: PtySessionKind
  rows?: number
  cols?: number
}

/** Открыть сеанс терминала (повторный для работающего — тот же сеанс) */
export function useOpenPtySession() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (variables: OpenPtySessionVariables): Promise<PtySessionView> =>
      api.openSession(variables.sandbox, {
        session: variables.session,
        rows: variables.rows ?? DEFAULT_ROWS,
        cols: variables.cols ?? DEFAULT_COLS,
      }),
    onSuccess: (view) => {
      queryClient.setQueryData<PtySessionView[]>(
        ptyKeys.sessions(view.sandbox),
        (previous) => {
          const list = previous ?? []
          // По одному сеансу на пару (песочница, вид): прошлая запись заменяется
          const rest = list.filter((item) => item.session !== view.session)
          return [...rest, view]
        },
      )
      // Открытие сеанса будит песочницу: карточка и список перечитываются
      void queryClient.invalidateQueries({
        queryKey: queryKeys.sandbox(view.sandbox),
      })
      void queryClient.invalidateQueries({ queryKey: queryKeys.sandboxes })
    },
  })
}

/** Закрыть сеанс терминала; из списка он убирается — в реестре его больше нет */
export function useClosePtySession() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (sessionId: string): Promise<PtySessionView> =>
      api.closeSession(sessionId),
    onSuccess: (view) => {
      queryClient.setQueryData<PtySessionView[]>(
        ptyKeys.sessions(view.sandbox),
        (previous) =>
          previous ? previous.filter((item) => item.id !== view.id) : previous,
      )
      // Закрытие последнего сеанса может остановить песочницу: перечитываем
      void queryClient.invalidateQueries({
        queryKey: queryKeys.sandbox(view.sandbox),
      })
      void queryClient.invalidateQueries({ queryKey: queryKeys.sandboxes })
    },
  })
}
