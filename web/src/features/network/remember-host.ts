// «Разрешить и запомнить» (FR-PRF-15, T-3.14.14): связь песочницы с профилем
// запуска и добавление хоста в его `network.extraAllow`. Профиль ищется по
// имени песочницы — `profile.sandbox.name` (или по живому имени `view.sandbox`),
// как в ядре; профиля нет — запоминать негде. Обновление идёт общим путём:
// PUT /profiles/{id} с полным телом профиля (остальные поля не теряются).

import type {
  Profile,
  ProfileList,
  ProfileRequest,
  ProfileView,
} from '@/shared/api/contracts'
import { useProfiles, useUpdateProfile } from '@/features/runs/use-profiles'

/** Имя песочницы профиля по правилам ядра: имя, затем образ, затем id. */
export function profileSandboxName(profile: Profile): string {
  return profile.sandbox?.name || profile.image || profile.id
}

/** Профиль, чья песочница носит это имя; нет такого — undefined. */
export function findProfileForSandbox(
  list: ProfileList | undefined,
  sandbox: string,
): Profile | undefined {
  if (!list || sandbox === '') return undefined
  for (const view of list.profiles ?? []) {
    if (
      profileSandboxName(view.profile) === sandbox ||
      view.sandbox?.name === sandbox
    ) {
      return view.profile
    }
  }
  return undefined
}

/** Запомненные хосты профиля (`network.extraAllow`); старые записи — пусты. */
export function rememberedHosts(profile: Profile | undefined): string[] {
  return profile?.network?.extraAllow ?? []
}

/** Тело PUT /profiles/{id} из сохранённого профиля; `network` сохраняется. */
export function profileRequestOf(profile: Profile): ProfileRequest {
  const sandbox = profile.sandbox
  const launch = profile.launch
  const desktopApp = launch?.desktopApp
  return {
    schema: profile.schema ?? 1,
    id: profile.id,
    title: profile.title || profile.id,
    library: profile.library ?? null,
    image: profile.image,
    imageVersion: profile.imageVersion ?? null,
    sandbox: {
      name: sandbox?.name ?? null,
      mode: sandbox?.mode ?? 'server',
      workspaces: {
        primary: sandbox?.workspaces?.primary ?? null,
        additional: (sandbox?.workspaces?.additional ?? []).map((item) => ({
          path: item.path,
          target: item.target ?? null,
          readOnly: item.readOnly ?? false,
        })),
      },
      resources: {
        cpus: sandbox?.resources?.cpus ?? null,
        memory: sandbox?.resources?.memory ?? null,
      },
      env: { ...(sandbox?.env ?? {}) },
      ports: (sandbox?.ports ?? []).map((item) => ({
        sandbox: item.sandbox,
        host: item.host,
      })),
      skills: sandbox?.skills ?? null,
      clone: sandbox?.clone ?? false,
      ephemeral: sandbox?.ephemeral ?? false,
    },
    network: { extraAllow: [...(profile.network?.extraAllow ?? [])] },
    provider: profile.provider ?? null,
    launch: {
      buildIfMissing: launch?.buildIfMissing ?? true,
      openClient: launch?.openClient ?? 'browser',
      desktopApp: desktopApp
        ? {
            exe: desktopApp.exe ?? '',
            args: [...(desktopApp.args ?? [])],
            env: { ...(desktopApp.env ?? {}) },
          }
        : null,
      workspaceLink: launch?.workspaceLink ?? true,
    },
    server: { port: profile.server?.port ?? null },
    autostart: profile.autostart ?? false,
  }
}

export interface RememberHostResult {
  /** Профиль песочницы; undefined — песочница создана вне профиля */
  profileFor(sandbox: string): Profile | undefined
  /** Хост уже запомнен в профиле песочницы */
  isRemembered(sandbox: string, host: string): boolean
  /** Добавляет хосты в `extraAllow` профиля (без дублей); null — менять нечего */
  remember(
    sandbox: string,
    hosts: readonly string[],
  ): Promise<ProfileView | null>
  /** Профили ещё читаются (пока true, профиль может оказаться найден) */
  profilesLoading: boolean
  /** Обновление профиля идёт */
  isPending: boolean
}

/** Профили песочниц и обновление `network.extraAllow` одним хуком. */
export function useRememberHost(): RememberHostResult {
  const profiles = useProfiles()
  const updateProfile = useUpdateProfile()
  const profileFor = (sandbox: string) =>
    findProfileForSandbox(profiles.data, sandbox)
  return {
    profileFor,
    isRemembered: (sandbox, host) =>
      rememberedHosts(profileFor(sandbox)).includes(host),
    remember: async (sandbox, hosts) => {
      const profile = profileFor(sandbox)
      if (profile === undefined) return null
      const current = rememberedHosts(profile)
      const additions = hosts.filter(
        (host, index) =>
          !current.includes(host) && hosts.indexOf(host) === index,
      )
      if (additions.length === 0) return null
      const request = profileRequestOf(profile)
      request.network = { extraAllow: [...current, ...additions] }
      return updateProfile.mutateAsync({ profileId: profile.id, request })
    },
    profilesLoading: profiles.isPending,
    isPending: updateProfile.isPending,
  }
}
