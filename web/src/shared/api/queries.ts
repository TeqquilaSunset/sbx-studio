// Запросы серверного состояния. Серверное состояние живёт только в кеше
// TanStack Query; обновление — по событиям (10.10.3).

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query'

import { api } from './index'
import { queryKeys } from './events'
import { shareOperation, shareOperations } from './operations'
import type {
  LibraryOut,
  Operation,
  Settings,
  SettingsPatch,
  SystemStatus,
} from './contracts'
// --- пакет 3.6: настройки sbx ---
import type { SbxSettingsTable } from './domains/sbx-settings'

/** Ключ кеша: список библиотек ядра (GET /libraries) */
export const librariesKey = ['libraries', 'list'] as const

/** Список библиотек: `isCurrent` отмечает текущую (FR-LIB-01) */
export function useLibraries(): UseQueryResult<LibraryOut[]> {
  return useQuery({
    queryKey: librariesKey,
    queryFn: () => api.listLibraries(),
  })
}

export function useSystemStatus(): UseQueryResult<SystemStatus> {
  return useQuery({
    queryKey: queryKeys.status,
    queryFn: () => api.systemStatus(),
    staleTime: 30_000,
  })
}

/** Настройки приложения; изменение — через useUpdateSettings (FR-APP-02) */
export function useSettings(): UseQueryResult<Settings> {
  return useQuery({
    queryKey: queryKeys.settings,
    queryFn: () => api.getSettings(),
    staleTime: 60_000,
  })
}

/** Частичное обновление настроек; кеш получает сохранённые целиком */
export function useUpdateSettings() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (patch: SettingsPatch) => api.patchSettings(patch),
    onSuccess: (settings) => {
      queryClient.setQueryData(queryKeys.settings, settings)
    },
  })
}

// Ответ запроса мог быть отправлен раньше, чем пришло событие: состояние
// операции из ответа не откатывает кеш назад (operations.ts).
export function useOperations(limit = 50): UseQueryResult<Operation[]> {
  return useQuery({
    queryKey: queryKeys.operations,
    queryFn: () => api.listOperations(limit),
    structuralSharing: shareOperations,
  })
}

export function useOperation(
  id: string | undefined,
): UseQueryResult<Operation> {
  return useQuery({
    queryKey: queryKeys.operation(id ?? ''),
    queryFn: () => api.getOperation(id as string),
    enabled: id !== undefined,
    structuralSharing: shareOperation,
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

// --- пакет 3.6: настройки sbx ---

/** Ключ кеша: таблица настроек sbx (GET /sbx/settings) */
export const sbxSettingsTableKey = ['sbx-settings', 'table'] as const

/** Таблица настроек sbx с карточками частых настроек (FR-SET-01) */
export function useSbxSettingsTable(): UseQueryResult<SbxSettingsTable> {
  return useQuery({
    queryKey: sbxSettingsTableKey,
    queryFn: () => api.getSbxSettingsTable(),
  })
}
