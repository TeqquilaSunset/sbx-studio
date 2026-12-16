// Домен профилей запуска (T-2.4, FR-PRF-01, FR-PRF-06): список с живыми
// фактами, карточка, создание и правка, удаление и пароль сервера. Один
// интерфейс — две реализации: HTTP поверх типизированного клиента ядра и
// режим-заглушка с профилями и паролями в памяти.

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type {
  Operation,
  OperationStep,
  PasswordInfo,
  PasswordValue,
  Profile,
  ProfileRequest,
  ProfileView,
} from '../contracts'
import type { paths } from '../schema'

export type {
  PasswordInfo,
  PasswordSource,
  PasswordValue,
  Profile,
  ProfileRequest,
  ProfileView,
  SandboxState,
} from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface ProfilesApi {
  /** Список профилей с состоянием песочницы и адресом сервера */
  listProfiles(): Promise<ProfileView[]>
  /** Профиль по идентификатору; неизвестный — 404 profile.not_found */
  readProfile(profileId: string): Promise<ProfileView>
  /** Создать профиль; пустой или занятый id — 400/409 */
  createProfile(profile: ProfileRequest): Promise<ProfileView>
  /** Сохранить профиль; id в теле должен совпадать с путём */
  updateProfile(
    profileId: string,
    profile: ProfileRequest,
  ): Promise<ProfileView>
  /** Удалить профиль вместе с сохранённым паролем сервера */
  deleteProfile(profileId: string): Promise<void>
  /** Сгенерировать пароль, если его ещё нет; возвращает место и признак генерации */
  ensurePassword(profileId: string): Promise<PasswordInfo>
  /** Значение пароля для показа и копирования */
  showPassword(profileId: string): Promise<PasswordValue>
  /** Заменить пароль (или сгенерировать при отсутствии значения) */
  replacePassword(
    profileId: string,
    value?: string | null,
  ): Promise<PasswordInfo>
  /** Запустить профиль: 202 и операция `profile.launch` */
  launchProfile(profileId: string): Promise<Operation>
}

export interface ProfilesHttpDeps {
  client: Client<paths>
  unwrap: <T>(
    call: () => Promise<{
      data?: unknown
      error?: unknown
      response: Response
    }>,
  ) => Promise<T>
}

const REQUEST_INIT = { credentials: 'same-origin' } as const

/** HTTP-реализация домена поверх типизированного клиента ядра */
export function createHttpProfilesApi({
  client,
  unwrap,
}: ProfilesHttpDeps): ProfilesApi {
  return {
    listProfiles() {
      return unwrap<ProfileView[]>(() =>
        client.GET('/api/v1/profiles', REQUEST_INIT),
      )
    },

    readProfile(profileId) {
      return unwrap<ProfileView>(() =>
        client.GET('/api/v1/profiles/{profile_id}', {
          ...REQUEST_INIT,
          params: { path: { profile_id: profileId } },
        }),
      )
    },

    createProfile(profile) {
      return unwrap<ProfileView>(() =>
        client.POST('/api/v1/profiles', {
          ...REQUEST_INIT,
          body: profile,
        }),
      )
    },

    updateProfile(profileId, profile) {
      return unwrap<ProfileView>(() =>
        client.PUT('/api/v1/profiles/{profile_id}', {
          ...REQUEST_INIT,
          params: { path: { profile_id: profileId } },
          body: profile,
        }),
      )
    },

    async deleteProfile(profileId) {
      await unwrap<null>(() =>
        client.DELETE('/api/v1/profiles/{profile_id}', {
          ...REQUEST_INIT,
          params: { path: { profile_id: profileId } },
        }),
      )
    },

    ensurePassword(profileId) {
      return unwrap<PasswordInfo>(() =>
        client.POST('/api/v1/profiles/{profile_id}/password/ensure', {
          ...REQUEST_INIT,
          params: { path: { profile_id: profileId } },
        }),
      )
    },

    showPassword(profileId) {
      return unwrap<PasswordValue>(() =>
        client.GET('/api/v1/profiles/{profile_id}/password', {
          ...REQUEST_INIT,
          params: { path: { profile_id: profileId } },
        }),
      )
    },

    replacePassword(profileId, value) {
      const body = value === undefined || value === null ? {} : { value }
      return unwrap<PasswordInfo>(() =>
        client.POST('/api/v1/profiles/{profile_id}/password', {
          ...REQUEST_INIT,
          params: { path: { profile_id: profileId } },
          body,
        }),
      )
    },

    launchProfile(profileId) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/profiles/{profile_id}/launch', {
          ...REQUEST_INIT,
          params: { path: { profile_id: profileId } },
        }),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка (VITE_API_MODE=mock): один готовый демо-профиль, профили и
// пароли сервера в памяти; настоящий sbx и хранилище ОС не используются.
// ---------------------------------------------------------------------------

const PROFILE_ID_RE = /^[a-z0-9][a-z0-9-]{1,62}$/
const PASSWORD_LENGTH = 32
const PASSWORD_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

const DEMO_PROFILE_REQUEST: ProfileRequest = {
  schema: 1,
  id: 'demo-opencode',
  title: 'OpenCode',
  library: 'demo',
  image: 'opencode',
  imageVersion: null,
  sandbox: {
    name: 'demo-opencode',
    mode: 'server',
    workspaces: { primary: 'C:/work/demo', additional: [] },
    resources: { cpus: null, memory: null },
    env: {},
    ports: [],
    skills: null,
    clone: false,
    ephemeral: false,
  },
  provider: null,
  launch: {
    buildIfMissing: true,
    openClient: 'browser',
    desktopApp: null,
    workspaceLink: true,
  },
  server: { port: 4096, credentialRef: 'keyring' },
  autostart: false,
}

export interface MockProfilesDeps {
  /** Часы заглушки (тесты могут подменить) */
  now?: () => Date
}

function generatePassword(): string {
  let value = ''
  for (let index = 0; index < PASSWORD_LENGTH; index += 1) {
    const position = Math.floor(Math.random() * PASSWORD_ALPHABET.length)
    value += PASSWORD_ALPHABET[position] ?? ''
  }
  return value
}

function mockError(
  status: number,
  code: string,
  params: Record<string, string> = {},
): ApiError {
  return new ApiError(status, {
    code,
    params,
    technical: `mock: ${code}`,
    details: [],
    hints: [],
    output: '',
  })
}

function toStoredProfile(
  request: ProfileRequest,
  timestamp: string,
  existing?: Profile,
): Profile {
  const sandbox = request.sandbox
  const workspaces = sandbox?.workspaces
  const launch = request.launch
  const desktopApp = launch?.desktopApp
  return {
    schema: request.schema ?? 1,
    id: request.id,
    title: request.title || request.id,
    library: request.library ?? 'demo',
    image: request.image,
    imageVersion: request.imageVersion ?? null,
    sandbox: {
      name: sandbox?.name || request.image,
      mode: sandbox?.mode ?? 'server',
      workspaces: {
        primary: workspaces?.primary ?? null,
        additional: (workspaces?.additional ?? []).map((item) => ({
          ...item,
        })),
      },
      resources: {
        cpus: sandbox?.resources?.cpus ?? null,
        memory: sandbox?.resources?.memory ?? null,
      },
      env: { ...(sandbox?.env ?? {}) },
      ports: (sandbox?.ports ?? []).map((item) => ({ ...item })),
      skills: sandbox?.skills ?? null,
      clone: sandbox?.clone ?? false,
      ephemeral: sandbox?.ephemeral ?? false,
    },
    provider: request.provider ?? null,
    launch: {
      buildIfMissing: launch?.buildIfMissing ?? true,
      openClient: launch?.openClient ?? 'browser',
      desktopApp: desktopApp
        ? {
            exe: desktopApp.exe,
            args: [...(desktopApp.args ?? [])],
            env: { ...(desktopApp.env ?? {}) },
          }
        : null,
      workspaceLink: launch?.workspaceLink ?? true,
    },
    server: {
      port: request.server?.port ?? null,
      credentialRef: request.server?.credentialRef ?? 'keyring',
    },
    autostart: request.autostart ?? false,
    createdAt: existing?.createdAt ?? timestamp,
    updatedAt: timestamp,
  }
}

function passwordSource(profile: Profile): 'keyring' | 'memory' | 'file' {
  const ref = profile.server?.credentialRef ?? 'keyring'
  if (ref === 'file') return 'file'
  if (ref === 'memory') return 'memory'
  return 'keyring'
}

const LAUNCH_STEP_IDS = [
  'check',
  'template',
  'sandbox',
  'link',
  'rules',
  'password',
  'server',
  'wait',
  'guard',
  'open',
  'done',
] as const

function mockLaunchOperation(profile: Profile, timestamp: string): Operation {
  const sandboxName = profile.sandbox?.name || profile.image || profile.id
  const steps: OperationStep[] = LAUNCH_STEP_IDS.map((id) => ({
    id,
    title: { code: `step.launch.${id}`, params: {} },
    status: 'succeeded',
    detail: {},
    startedAt: timestamp,
    finishedAt: timestamp,
  }))
  return {
    id: `op-launch-demo-${profile.id}`,
    type: 'profile.launch',
    status: 'succeeded',
    title: {
      code: 'op.profile.launch',
      params: { id: profile.id, title: profile.title },
    },
    object: sandboxName,
    queueClass: `sandbox:${sandboxName}`,
    createdAt: timestamp,
    startedAt: timestamp,
    finishedAt: timestamp,
    steps,
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

/** Заглушка домена: готовый демо-профиль, CRUD и пароли в памяти */
export function createMockProfilesApi(
  deps: MockProfilesDeps = {},
): ProfilesApi {
  const now = deps.now ?? (() => new Date())
  const profiles = new Map<string, Profile>()
  const passwords: Record<
    'keyring' | 'memory' | 'file',
    Map<string, string>
  > = {
    keyring: new Map(),
    memory: new Map(),
    file: new Map(),
  }

  const initial = toStoredProfile(DEMO_PROFILE_REQUEST, now().toISOString())
  profiles.set(initial.id, initial)

  const requireProfile = (profileId: string): Profile => {
    const found = profiles.get(profileId)
    if (found === undefined) {
      throw mockError(404, 'profile.not_found', { id: profileId })
    }
    return found
  }

  const viewOf = (profile: Profile): ProfileView => ({
    profile: structuredClone(profile),
    sandbox: null,
    address: null,
  })

  return {
    async listProfiles() {
      return [...profiles.values()].map(viewOf)
    },

    async readProfile(profileId) {
      return viewOf(requireProfile(profileId))
    },

    async createProfile(request) {
      const profileId = request.id ?? ''
      if (profileId === '') {
        throw mockError(400, 'profile.id_invalid', {
          id: '',
          reason: 'required',
        })
      }
      if (!PROFILE_ID_RE.test(profileId)) {
        throw mockError(400, 'profile.id_invalid', { id: profileId })
      }
      if (profiles.has(profileId)) {
        throw mockError(409, 'profile.already_exists', { id: profileId })
      }
      const stored = toStoredProfile(request, now().toISOString())
      profiles.set(profileId, stored)
      if (
        request.server?.credentialRef === 'file' &&
        request.server.password != null
      ) {
        passwords.file.set(profileId, request.server.password)
      }
      return viewOf(stored)
    },

    async updateProfile(profileId, request) {
      if ((request.id ?? '') !== '' && request.id !== profileId) {
        throw mockError(400, 'profile.id_invalid', { id: request.id })
      }
      const existing = requireProfile(profileId)
      const stored = toStoredProfile(
        { ...request, id: profileId },
        now().toISOString(),
        existing,
      )
      profiles.set(profileId, stored)
      if (
        request.server?.credentialRef === 'file' &&
        request.server.password !== undefined &&
        request.server.password !== null
      ) {
        passwords.file.set(profileId, request.server.password)
      }
      return viewOf(stored)
    },

    async deleteProfile(profileId) {
      requireProfile(profileId)
      profiles.delete(profileId)
      passwords.keyring.delete(profileId)
      passwords.memory.delete(profileId)
      passwords.file.delete(profileId)
    },

    async ensurePassword(profileId) {
      const profile = requireProfile(profileId)
      const source = passwordSource(profile)
      const existing = passwords[source].get(profileId)
      if (existing !== undefined) {
        return { source, generated: false, warning: null }
      }
      passwords[source].set(profileId, generatePassword())
      return { source, generated: true, warning: null }
    },

    async showPassword(profileId) {
      const profile = requireProfile(profileId)
      const source = passwordSource(profile)
      const value = passwords[source].get(profileId)
      if (value === undefined) {
        throw mockError(404, 'profile.password_missing', { id: profileId })
      }
      return { value, source }
    },

    async replacePassword(profileId, value) {
      const profile = requireProfile(profileId)
      const source = passwordSource(profile)
      const generated = value === undefined || value === null
      const nextValue = generated ? generatePassword() : value
      passwords[source].set(profileId, nextValue)
      return { source, generated, warning: null }
    },

    async launchProfile(profileId) {
      const profile = requireProfile(profileId)
      return mockLaunchOperation(profile, now().toISOString())
    },
  }
}
