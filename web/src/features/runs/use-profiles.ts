// Запросы профилей запуска: список с обновлением по событию
// `sandbox.updated`, карточка, сохранение, удаление и провайдеры текущей
// библиотеки (GET /providers, при недоступности: дерево файлов ядра).

import { useContext, useEffect } from 'react'
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query'

import { api, queryKeys, type FileNode } from '@/shared/api'
import { BridgeContext } from '@/shared/api/bridge-context'
import type {
  Profile,
  ProfileDuplicateBody,
  ProfileImportBody,
  ProfileImportResult,
  ProfileList,
  ProfileRequest,
  ProfileView,
  ShortcutInfo,
  ShortcutLocation,
} from '@/shared/api/contracts'

/** Список профилей и нечитаемых файлов; событие `sandbox.updated` перечитывает живые факты */
export function useProfiles(): UseQueryResult<ProfileList> {
  const queryClient = useQueryClient()
  const bridge = useContext(BridgeContext)

  const query = useQuery({
    queryKey: queryKeys.profiles,
    queryFn: () => api.listProfiles(),
  })

  useEffect(() => {
    if (!bridge) return
    return bridge.sandboxBus.subscribe(() => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.profiles })
    })
  }, [bridge, queryClient])

  return query
}

/** Карточка профиля для страницы правки; неизвестный — 404 profile.not_found */
export function useProfile(
  profileId: string | undefined,
): UseQueryResult<ProfileView> {
  return useQuery({
    queryKey: queryKeys.profile(profileId ?? ''),
    queryFn: () => api.readProfile(profileId as string),
    enabled: profileId !== undefined && profileId !== '',
  })
}

/** Создание профиля */
export function useCreateProfile() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (request: ProfileRequest) => api.createProfile(request),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.profiles })
    },
  })
}

/** Сохранение профиля */
export function useUpdateProfile() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (vars: { profileId: string; request: ProfileRequest }) =>
      api.updateProfile(vars.profileId, vars.request),
    onSuccess: (view) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.profiles })
      if (view.profile.id) {
        queryClient.setQueryData(queryKeys.profile(view.profile.id), view)
      }
    },
  })
}

/** Удаление профиля вместе с паролем сервера */
export function useDeleteProfile() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (profileId: string) => api.deleteProfile(profileId),
    onSuccess: (_data, profileId) => {
      queryClient.removeQueries({ queryKey: queryKeys.profile(profileId) })
      void queryClient.invalidateQueries({ queryKey: queryKeys.profiles })
    },
  })
}

/** Дублирование профиля: новый идентификатор и необязательный заголовок */
export function useDuplicateProfile() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (vars: { profileId: string; body: ProfileDuplicateBody }) =>
      api.duplicateProfile(vars.profileId, vars.body),
    onSuccess: (view) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.profiles })
      if (view.profile.id) {
        queryClient.setQueryData(queryKeys.profile(view.profile.id), view)
      }
    },
  })
}

/** Импорт профиля из файла экспорта; возвращает предупреждения */
export function useImportProfile() {
  const queryClient = useQueryClient()
  return useMutation<ProfileImportResult, Error, ProfileImportBody>({
    mutationFn: (body) => api.importProfile(body),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.profiles })
      if (result.view.profile.id) {
        queryClient.setQueryData(
          queryKeys.profile(result.view.profile.id),
          result.view,
        )
      }
    },
  })
}

/** Имена провайдеров из дерева файлов текущей библиотеки */
export function providerNamesFromTree(tree: FileNode): string[] {
  const providersDir = (tree.children ?? []).find(
    (node) => node.kind === 'dir' && node.name === 'providers',
  )
  if (!providersDir) return []
  return (providersDir.children ?? [])
    .filter((node) => node.kind === 'file' && node.name.endsWith('.yaml'))
    .map((node) => node.name.slice(0, -'.yaml'.length))
    .sort((left, right) => left.localeCompare(right))
}

/** Провайдеры текущей библиотеки; GET /providers недоступен: запасной путь по дереву файлов */
export function useProviders(): UseQueryResult<string[]> {
  return useQuery({
    queryKey: ['library', 'providers', 'names'],
    queryFn: async () => {
      try {
        const providers = await api.listProviders()
        return providers
          .map((provider) => provider.name)
          .sort((left, right) => left.localeCompare(right))
      } catch {
        return providerNamesFromTree(await api.libraryFiles())
      }
    },
    staleTime: 30_000,
  })
}

/** Ключ кеша ярлыков профиля */
export const profileShortcutsKey = (profileId: string) =>
  ['profiles', 'shortcuts', profileId] as const

/** Ярлыки профиля: запрос идёт при открытом действии «Ярлык» */
export function useProfileShortcuts(
  profileId: string,
  enabled: boolean,
): UseQueryResult<ShortcutInfo[]> {
  return useQuery({
    queryKey: profileShortcutsKey(profileId),
    queryFn: () => api.listProfileShortcuts(profileId),
    enabled,
  })
}

/** Создание ярлыка профиля на рабочем столе или в меню «Пуск» */
export function useCreateProfileShortcut() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (vars: { profileId: string; location: ShortcutLocation }) =>
      api.createProfileShortcut(vars.profileId, vars.location),
    onSuccess: (_info, vars) => {
      void queryClient.invalidateQueries({
        queryKey: profileShortcutsKey(vars.profileId),
      })
    },
  })
}

/** Удаление ярлыка профиля */
export function useDeleteProfileShortcut() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (vars: { profileId: string; location: ShortcutLocation }) =>
      api.deleteProfileShortcut(vars.profileId, vars.location),
    onSuccess: (_data, vars) => {
      void queryClient.invalidateQueries({
        queryKey: profileShortcutsKey(vars.profileId),
      })
    },
  })
}

/** Помощник для тестов и карточек: профиль без view */
export function profileOf(view: ProfileView): Profile {
  return view.profile
}
