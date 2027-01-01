// Домен профилей запуска (T-2.4, FR-PRF-01, FR-PRF-06): список с живыми
// фактами, карточка, создание и правка, удаление и пароль сервера. Один
// интерфейс — две реализации: HTTP поверх типизированного клиента ядра и
// режим-заглушка с профилями и паролями в памяти.

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type {
  LogLine,
  MessageCode,
  Operation,
  OperationStep,
  PasswordInfo,
  PasswordSource,
  PasswordValue,
  Profile,
  ProfileDuplicateBody,
  ProfileExport,
  ProfileImportBody,
  ProfileImportResult,
  ProfileList,
  ProfileRequest,
  ProfileSwitchReleaseBody,
  ProfileView,
  SbxenvExport,
  ShortcutCreateBody,
  ShortcutInfo,
  ShortcutLocation,
} from '../contracts'
import type { paths } from '../schema'

export type {
  PasswordInfo,
  PasswordSource,
  PasswordValue,
  Profile,
  ProfileDuplicateBody,
  ProfileExport,
  ProfileImportBody,
  ProfileImportResult,
  ProfileLibraryRef,
  ProfileList,
  ProfileRequest,
  ProfileSwitchReleaseBody,
  ProfileView,
  SandboxState,
  SbxenvExport,
  ShortcutCreateBody,
  ShortcutInfo,
  ShortcutLocation,
  UnreadableProfileFile,
} from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface ProfilesApi {
  /** Список профилей с состоянием песочницы, адресом и нечитаемыми файлами */
  listProfiles(): Promise<ProfileList>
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
  /** Переключить профиль на новую версию образа: 202 и операция `profile.switch_release` */
  switchProfileRelease(
    profileId: string,
    body: ProfileSwitchReleaseBody,
  ): Promise<Operation>
  /** Создать ярлык профиля на рабочем столе или в меню «Пуск» (201, путь файла) */
  createProfileShortcut(
    profileId: string,
    location: ShortcutLocation,
  ): Promise<ShortcutInfo>
  /** Удалить ярлык профиля; отсутствующий файл — не ошибка (204) */
  deleteProfileShortcut(
    profileId: string,
    location: ShortcutLocation,
  ): Promise<void>
  /** Существующие ярлыки профиля на рабочем столе и в меню «Пуск» */
  listProfileShortcuts(profileId: string): Promise<ShortcutInfo[]>
  /** Экспорт профиля в `sbxenv.yaml`: текст файла и перечень ограничений */
  profileSbxenv(profileId: string): Promise<SbxenvExport>
  /** Дублировать профиль: новый идентификатор, без песочницы и пароля */
  duplicateProfile(
    profileId: string,
    body: ProfileDuplicateBody,
  ): Promise<ProfileView>
  /** Файл экспорта профиля без пароля сервера */
  exportProfile(profileId: string): Promise<ProfileExport>
  /** Импорт профиля из файла экспорта; возвращает предупреждения */
  importProfile(body: ProfileImportBody): Promise<ProfileImportResult>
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
      return unwrap<ProfileList>(() =>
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

    switchProfileRelease(profileId, body) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/profiles/{profile_id}/switch-release', {
          ...REQUEST_INIT,
          params: { path: { profile_id: profileId } },
          body,
        }),
      )
    },

    createProfileShortcut(profileId, location) {
      const body: ShortcutCreateBody = { location }
      return unwrap<ShortcutInfo>(() =>
        client.POST('/api/v1/profiles/{profile_id}/shortcut', {
          ...REQUEST_INIT,
          params: { path: { profile_id: profileId } },
          body,
        }),
      )
    },

    async deleteProfileShortcut(profileId, location) {
      await unwrap<null>(() =>
        client.DELETE('/api/v1/profiles/{profile_id}/shortcut', {
          ...REQUEST_INIT,
          params: {
            path: { profile_id: profileId },
            query: { location },
          },
        }),
      )
    },

    listProfileShortcuts(profileId) {
      return unwrap<ShortcutInfo[]>(() =>
        client.GET('/api/v1/profiles/{profile_id}/shortcuts', {
          ...REQUEST_INIT,
          params: { path: { profile_id: profileId } },
        }),
      )
    },

    profileSbxenv(profileId) {
      return unwrap<SbxenvExport>(() =>
        client.POST('/api/v1/profiles/{profile_id}/sbxenv', {
          ...REQUEST_INIT,
          params: { path: { profile_id: profileId } },
        }),
      )
    },

    duplicateProfile(profileId, body) {
      return unwrap<ProfileView>(() =>
        client.POST('/api/v1/profiles/{profile_id}/duplicate', {
          ...REQUEST_INIT,
          params: { path: { profile_id: profileId } },
          body,
        }),
      )
    },

    exportProfile(profileId) {
      return unwrap<ProfileExport>(() =>
        client.GET('/api/v1/profiles/{profile_id}/export', {
          ...REQUEST_INIT,
          params: { path: { profile_id: profileId } },
        }),
      )
    },

    importProfile(body) {
      return unwrap<ProfileImportResult>(() =>
        client.POST('/api/v1/profiles/import', {
          ...REQUEST_INIT,
          body,
        }),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка (VITE_API_MODE=mock): профили и пароли сервера в памяти;
// в обычном режиме есть готовый демо-профиль, редактируемый режим e2e
// начинает с пустого списка и имитирует запуск по шагам с задержками.
// ---------------------------------------------------------------------------

const PROFILE_ID_RE = /^[a-z0-9][a-z0-9-]{1,62}$/
const PASSWORD_LENGTH = 32
const PASSWORD_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

const DEMO_PROFILE_REQUEST: ProfileRequest = {
  schema: 1,
  id: 'demo-opencode',
  title: 'OpenCode',
  library: 'lib-1a2b3c4d',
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
  network: { extraAllow: [] },
  provider: null,
  launch: {
    buildIfMissing: true,
    openClient: 'browser',
    desktopApp: null,
    workspaceLink: true,
  },
  server: { port: 4096 },
  autostart: false,
}

export interface MockProfilesDeps {
  /** Часы заглушки (тесты могут подменить) */
  now?: () => Date
  /** Редактируемый режим e2e: профили в памяти, запуск идёт по шагам с задержками */
  interactive?: boolean
  /** Режим без sbx: запуск отвечает 503 system.no_sbx */
  noSbx?: boolean
  /** Добавить готовый демо-профиль (по умолчанию — да) */
  seedDemoProfile?: boolean
  /** Общее хранилище операций заглушки: операция и её журнал */
  recordOperation?: (operation: Operation, lines: LogLine[]) => void
  /** Операция изменилась: обновить хранилище и разослать op.updated */
  updateOperation?: (operation: Operation) => void
  /** Новая строка живого журнала операции */
  appendLog?: (operationId: string, line: LogLine) => void
  /** Регистрация отмены операции: заглушка отменит её своим обработчиком */
  registerCancel?: (operationId: string, cancel: () => void) => void
  /** Название библиотеки по id; null — библиотека не подключена на этой машине */
  libraryName?: (id: string) => string | null
  /** Есть ли образ в библиотеке (предупреждение импорта) */
  imageExists?: (image: string) => Promise<boolean> | boolean
  /** Изменилось число профилей (живой факт шага мастера в заглушке) */
  onProfilesChanged?: (count: number) => void
  /** Место хранения пароля сервера — настройка приложения, общая для профилей */
  passwordStore?: () => PasswordSource
  /**
   * Запуск довёл песочницу профиля до работающей (редактируемая заглушка):
   * заглушка песочниц добавляет её в список, чтобы диалоги, читающие
   * список песочниц, видели её так же, как видит настоящее ядро
   */
  onSandboxLive?: (name: string, agent: string) => void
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

function mockExportInvalid(key: string, schema: number): ApiError {
  return new ApiError(400, {
    code: 'profile.export_invalid',
    params: {},
    technical: 'mock: profile export document is invalid',
    details: [
      {
        key,
        code: 'profile.export.schema',
        params: { schema },
      },
    ],
    hints: [],
    output: '',
  })
}

const DEFAULT_NO_PROXY =
  'localhost,127.0.0.1,::1,gateway.docker.internal,0.0.0.0'

function yamlScalar(value: string): string {
  if (
    value === '' ||
    /[#\n\r'"&*!|>%@{},`]|:\s|^\s|\s$/.test(value) ||
    /^(true|false|null|~|-?\d+(\.\d+)?)$/i.test(value)
  ) {
    return JSON.stringify(value)
  }
  return value
}

function profileRequestOf(profile: Profile): ProfileExport['profile'] {
  const sandbox = profile.sandbox
  const launch = profile.launch
  const desktopApp = launch?.desktopApp
  return {
    schema: profile.schema ?? 1,
    id: profile.id,
    title: profile.title,
    library: profile.library ?? null,
    image: profile.image,
    imageVersion: profile.imageVersion ?? null,
    sandbox: sandbox
      ? {
          name: sandbox.name ?? null,
          mode: sandbox.mode,
          workspaces: {
            primary: sandbox.workspaces?.primary ?? null,
            additional: (sandbox.workspaces?.additional ?? []).map((item) => ({
              ...item,
            })),
          },
          resources: {
            cpus: sandbox.resources?.cpus ?? null,
            memory: sandbox.resources?.memory ?? null,
          },
          env: { ...(sandbox.env ?? {}) },
          ports: (sandbox.ports ?? []).map((item) => ({ ...item })),
          skills: sandbox.skills ?? null,
          clone: sandbox.clone ?? false,
          ephemeral: sandbox.ephemeral ?? false,
        }
      : undefined,
    network: { extraAllow: [...(profile.network?.extraAllow ?? [])] },
    provider: profile.provider ?? null,
    launch: launch
      ? {
          buildIfMissing: launch.buildIfMissing ?? true,
          openClient: launch.openClient ?? 'browser',
          desktopApp: desktopApp
            ? {
                exe: desktopApp.exe,
                args: [...(desktopApp.args ?? [])],
                env: { ...(desktopApp.env ?? {}) },
              }
            : null,
          workspaceLink: launch.workspaceLink ?? true,
        }
      : undefined,
    server: {
      port: profile.server?.port ?? null,
    },
    autostart: profile.autostart ?? false,
  }
}

function mockAgentOf(image: string): 'opencode' | 'shell' {
  return image === 'demo-shell' || image === 'legacy' ? 'shell' : 'opencode'
}

function mockSbxenv(profile: Profile): SbxenvExport {
  const agent = mockAgentOf(profile.image)
  const mode = profile.sandbox?.mode ?? 'server'
  const name = profile.sandbox?.name || profile.image || profile.id
  const serverPort = profile.server?.port ?? 4096
  const ports = [...(profile.sandbox?.ports ?? [])]
  if (!ports.some((item) => item.sandbox === serverPort)) {
    ports.push({ sandbox: serverPort, host: serverPort })
  }
  const env: Record<string, string> = { ...(profile.sandbox?.env ?? {}) }
  const noProxy = env['NO_PROXY'] || env['no_proxy'] || DEFAULT_NO_PROXY
  if (env['NO_PROXY'] === undefined) env['NO_PROXY'] = noProxy
  if (env['no_proxy'] === undefined) env['no_proxy'] = noProxy
  const version = profile.imageVersion?.trim() || '0.1.0'
  const lines = [
    "schemaVersion: '1'",
    `name: ${yamlScalar(name)}`,
    `agent: ${agent}`,
  ]
  const workspaces = profile.sandbox?.workspaces
  if (workspaces?.primary) {
    lines.push(`workspace: ${yamlScalar(workspaces.primary)}`)
  }
  const additional = workspaces?.additional ?? []
  if (additional.length > 0) {
    lines.push('additionalWorkspaces:')
    for (const item of additional) {
      lines.push(`  - path: ${yamlScalar(item.path)}`)
      if (item.target) lines.push(`    target: ${yamlScalar(item.target)}`)
      if (item.readOnly) lines.push('    readOnly: true')
    }
  }
  lines.push('env:')
  for (const [key, value] of Object.entries(env)) {
    lines.push(`  ${key}: ${yamlScalar(value)}`)
  }
  lines.push(
    'sandboxOptions:',
    `  template: ${yamlScalar(`docker.io/library/${profile.image}:${version}`)}`,
    '  pullPolicy: never',
  )
  const resources = profile.sandbox?.resources
  if (resources?.cpus != null) lines.push(`  cpus: ${resources.cpus}`)
  if (resources?.memory) lines.push(`  memory: ${yamlScalar(resources.memory)}`)
  if (ports.length > 0) {
    lines.push('ports:')
    for (const item of ports) {
      lines.push(`  - sandbox: ${item.sandbox}`)
      lines.push(`    host: ${item.host}`)
    }
  }
  const limitations: MessageCode[] = []
  if (profile.provider) {
    limitations.push({ code: 'profile.sbxenv.limit.provider', params: {} })
  }
  if (agent === 'opencode' && mode !== 'none') {
    limitations.push({ code: 'profile.sbxenv.limit.password', params: {} })
  }
  limitations.push({ code: 'profile.sbxenv.limit.network_rules', params: {} })
  if (profile.launch?.buildIfMissing !== false) {
    limitations.push({ code: 'profile.sbxenv.limit.build', params: {} })
  }
  const openClient = profile.launch?.openClient ?? 'browser'
  const workspaceLink = profile.launch?.workspaceLink ?? true
  if (
    (mode !== 'none' && openClient !== 'none') ||
    mode === 'terminal' ||
    profile.launch?.desktopApp ||
    (workspaceLink && Boolean(workspaces?.primary))
  ) {
    limitations.push({ code: 'profile.sbxenv.limit.launch', params: {} })
  }
  limitations.push({ code: 'profile.sbxenv.limit.ports', params: {} })
  return { yaml: `${lines.join('\n')}\n`, limitations }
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
    network: { extraAllow: [...(request.network?.extraAllow ?? [])] },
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
    },
    autostart: request.autostart ?? false,
    createdAt: existing?.createdAt ?? timestamp,
    updatedAt: timestamp,
  }
}

function passwordStore(deps: MockProfilesDeps): PasswordSource {
  // Как в ядре: место пароля — одна настройка приложения на все профили
  return deps.passwordStore?.() ?? 'keyring'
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

type LaunchStepId = (typeof LAUNCH_STEP_IDS)[number]

function stepTitle(stepId: LaunchStepId): {
  code: string
  params: Record<string, string>
} {
  return { code: `step.launch.${stepId}`, params: {} }
}

/** Адрес сервера профиля: публикация порта сервера на 127.0.0.1 */
function serverAddressOf(profile: Profile): string | null {
  if ((profile.sandbox?.mode ?? 'server') !== 'server') return null
  const sandboxPort = profile.server?.port ?? 4096
  const mapping = (profile.sandbox?.ports ?? []).find(
    (item) => item.sandbox === sandboxPort,
  )
  const hostPort = mapping?.host ?? sandboxPort
  return `http://127.0.0.1:${hostPort}`
}

function buildLaunchLines(
  profile: Profile,
  sandboxName: string,
  address: string | null,
  startedAt: string,
): LogLine[] {
  const texts = [
    `checking profile ${profile.id}`,
    `template check for image ${profile.image} passed`,
    `creating sandbox ${sandboxName}`,
    `linking workspace /home/agent/ws`,
    'granting network rules',
    'setting server password',
    `starting agent server on port ${profile.server?.port ?? 4096}`,
    'waiting for server response',
    'checking password protection',
    address ? `opening client at ${address}` : 'client is not opened',
    `profile ${profile.id} launched`,
  ]
  const base = new Date(startedAt).getTime()
  return texts.map((text, index) => ({
    line: index + 1,
    ts: new Date(base + index * 200).toISOString(),
    stream: 'stdout',
    level: 'info',
    text,
  }))
}

function mockLaunchOperation(profile: Profile, timestamp: string): Operation {
  const sandboxName = profile.sandbox?.name || profile.image || profile.id
  const address = serverAddressOf(profile)
  const mode = profile.sandbox?.mode ?? 'server'
  const details: Record<LaunchStepId, OperationStep['detail']> = {
    check: { template: true, tar: false },
    template: {},
    sandbox: { existing: false, state: 'running' },
    link: { target: '/home/agent/ws' },
    rules: { added: 4, total: 4 },
    password: { source: 'keyring', generated: true },
    server: { port: profile.server?.port ?? 4096 },
    wait: { seconds: 0.03 },
    guard: { protected: true, passwordSet: true },
    open: { client: profile.launch?.openClient ?? 'browser' },
    done: { address, sandbox: sandboxName, protected: true },
  }
  const steps: OperationStep[] = LAUNCH_STEP_IDS.map((id) => ({
    id,
    title: stepTitle(id),
    status:
      id === 'template' ||
      (id === 'password' && mode !== 'server') ||
      ((id === 'wait' || id === 'guard' || id === 'server') &&
        mode !== 'server')
        ? 'skipped'
        : 'succeeded',
    detail: details[id],
    startedAt: timestamp,
    finishedAt: timestamp,
  }))
  const lines = buildLaunchLines(profile, sandboxName, address, timestamp)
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
    logSize: lines.reduce((sum, line) => sum + line.text.length + 1, 0),
    logLines: lines.length,
    error: null,
  }
}

const sleepMs = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })

/** Заглушка домена: профили, CRUD, пароли и имитация запуска в памяти */
export function createMockProfilesApi(
  deps: MockProfilesDeps = {},
): ProfilesApi {
  const now = deps.now ?? (() => new Date())
  const interactive = deps.interactive === true
  const profiles = new Map<string, Profile>()
  const passwords: Record<
    'keyring' | 'memory' | 'file',
    Map<string, string>
  > = {
    keyring: new Map(),
    memory: new Map(),
    file: new Map(),
  }
  const live = new Map<
    string,
    { state: string; agent: string; address: string | null }
  >()
  const shortcuts = new Map<string, Map<ShortcutLocation, ShortcutInfo>>()
  let launchSeq = 0
  let switchSeq = 0

  const shortcutRoot = (location: ShortcutLocation): string =>
    location === 'desktop'
      ? 'C:/Users/demo/Desktop'
      : 'C:/Users/demo/AppData/Roaming/Microsoft/Windows/Start Menu/Programs'

  const shortcutFileName = (title: string): string => {
    const cleaned =
      [...title]
        .map((ch) => {
          const code = ch.charCodeAt(0)
          return code < 32 || code === 127 || '<>:"/\\|?*'.includes(ch)
            ? '_'
            : ch
        })
        .join('')
        .trim()
        .replace(/[. ]+$/, '') || title
    const base = `sbx-studio ${cleaned}`.slice(0, 116)
    return `${base}.lnk`
  }

  if (deps.seedDemoProfile !== false) {
    const initial = toStoredProfile(DEMO_PROFILE_REQUEST, now().toISOString())
    profiles.set(initial.id, initial)
  }

  const requireProfile = (profileId: string): Profile => {
    const found = profiles.get(profileId)
    if (found === undefined) {
      throw mockError(404, 'profile.not_found', { id: profileId })
    }
    return found
  }

  const viewOf = (profile: Profile): ProfileView => {
    const liveState = live.get(profile.id)
    const sandboxName = profile.sandbox?.name || profile.image || profile.id
    return {
      profile: structuredClone(profile),
      sandbox: liveState
        ? {
            name: sandboxName,
            state: liveState.state,
            agent: liveState.agent,
          }
        : null,
      address: liveState?.address ?? null,
    }
  }

  const validateNewId = (profileId: string): void => {
    if (profileId === '') {
      throw mockError(400, 'profile.id_invalid', {
        id: '',
        reason: 'required',
      })
    }
    if (!PROFILE_ID_RE.test(profileId)) {
      throw mockError(400, 'profile.id_invalid', { id: profileId })
    }
  }

  // Как в ядре: при обращении к паролю значение остаётся в месте из настройки,
  // если оно там уже есть, иначе переносится из прежнего места; прежние копии
  // стираются после записи
  const reconcilePassword = (
    profileId: string,
  ): { source: PasswordSource; value: string | undefined } => {
    const source = passwordStore(deps)
    const value = passwords[source].get(profileId)
    if (value !== undefined) return { source, value }
    const order: PasswordSource[] = ['file', 'memory', 'keyring']
    for (const place of order) {
      if (place === source) continue
      const found = passwords[place].get(profileId)
      if (found !== undefined) {
        passwords[source].set(profileId, found)
        passwords[place].delete(profileId)
        return { source, value: found }
      }
    }
    return { source, value: undefined }
  }

  const eraseOtherPlaces = (profileId: string, source: PasswordSource) => {
    for (const place of ['file', 'memory', 'keyring'] as const) {
      if (place !== source) passwords[place].delete(profileId)
    }
  }

  const ensurePasswordValue = (profile: Profile): PasswordInfo => {
    const { source, value } = reconcilePassword(profile.id)
    if (value !== undefined) {
      return { source, generated: false, warning: null }
    }
    passwords[source].set(profile.id, generatePassword())
    return { source, generated: true, warning: null }
  }

  const runInteractiveLaunch = async (
    profile: Profile,
    operation: Operation,
    cancelRef: { cancelled: boolean },
  ) => {
    const sandboxName = profile.sandbox?.name || profile.image || profile.id
    const mode = profile.sandbox?.mode ?? 'server'
    const address = serverAddressOf(profile)
    const port = profile.server?.port ?? 4096
    const lines: LogLine[] = []
    let lineNo = 0

    const stamp = () => now().toISOString()
    const emit = () => {
      deps.updateOperation?.(structuredClone(operation))
    }
    const log = (text: string) => {
      lineNo += 1
      const line: LogLine = {
        line: lineNo,
        ts: stamp(),
        stream: 'stdout',
        level: 'info',
        text,
      }
      lines.push(line)
      operation.logLines = lines.length
      operation.logSize += line.text.length + 1
      deps.appendLog?.(operation.id, line)
    }
    const pause = async (ms: number): Promise<boolean> => {
      await sleepMs(ms)
      return !cancelRef.cancelled
    }
    const finishStep = (
      stepId: LaunchStepId,
      status: OperationStep['status'],
      detail?: OperationStep['detail'],
    ) => {
      const step = operation.steps?.find((item) => item.id === stepId)
      if (!step) return
      step.status = status
      if (detail !== undefined) step.detail = detail
      step.finishedAt = stamp()
    }

    type Plan = {
      id: LaunchStepId
      delayMs: number
      status: 'succeeded' | 'skipped'
      detail?: OperationStep['detail']
      log?: string
    }
    const passwordInfo = ensurePasswordValue(profile)
    const plan: Plan[] = [
      {
        id: 'check',
        delayMs: 160,
        status: 'succeeded',
        detail: { template: true, tar: false },
        log: `checking profile ${profile.id}`,
      },
      {
        id: 'template',
        delayMs: 80,
        status: 'skipped',
        log: `template for image ${profile.image} is present`,
      },
      {
        id: 'sandbox',
        delayMs: 380,
        status: 'succeeded',
        detail: { existing: false, state: 'running' },
        log: `creating sandbox ${sandboxName}`,
      },
      {
        id: 'link',
        delayMs: 100,
        status: 'succeeded',
        detail: { target: '/home/agent/ws' },
      },
      {
        id: 'rules',
        delayMs: 220,
        status: 'succeeded',
        detail: { added: 4, total: 4 },
        log: 'granting 4 network rules',
      },
      {
        id: 'password',
        delayMs: 100,
        status: mode === 'server' ? 'succeeded' : 'skipped',
        detail:
          mode === 'server'
            ? {
                source: passwordInfo.source,
                generated: passwordInfo.generated,
              }
            : undefined,
      },
      {
        id: 'server',
        delayMs: 220,
        status: mode === 'server' ? 'succeeded' : 'skipped',
        detail: mode === 'server' ? { port } : undefined,
        log:
          mode === 'server'
            ? `starting agent server on port ${port}`
            : undefined,
      },
      {
        id: 'wait',
        delayMs: 640,
        status: mode === 'server' ? 'succeeded' : 'skipped',
        detail: mode === 'server' ? { seconds: 0.03 } : undefined,
      },
      {
        id: 'guard',
        delayMs: 140,
        status: mode === 'server' ? 'succeeded' : 'skipped',
        detail:
          mode === 'server'
            ? { protected: true, passwordSet: passwordInfo.generated }
            : undefined,
      },
      {
        id: 'open',
        delayMs: 80,
        status: mode === 'server' ? 'succeeded' : 'skipped',
        detail:
          mode === 'server'
            ? { client: profile.launch?.openClient ?? 'browser' }
            : undefined,
      },
      {
        id: 'done',
        delayMs: 60,
        status: 'succeeded',
        detail: { address, sandbox: sandboxName, protected: true },
      },
    ]

    for (const item of plan) {
      if (cancelRef.cancelled) return
      const step = operation.steps?.find((entry) => entry.id === item.id)
      if (step) {
        step.status = 'running'
        step.startedAt = stamp()
      }
      emit()
      if (item.id === 'wait' && item.status !== 'skipped') {
        const total = 8
        for (let done = 1; done <= total; done += 1) {
          if (done > 1 && !(await pause(item.delayMs / total))) return
          if (done === 1) await pause(item.delayMs / total)
          if (cancelRef.cancelled) return
          operation.progress = { done, total, unit: 'tick' }
          emit()
        }
      } else if (!(await pause(item.delayMs))) {
        return
      }
      if (cancelRef.cancelled) return
      operation.progress = null
      finishStep(item.id, item.status, item.detail)
      if (item.log) log(item.log)
      emit()
    }
    if (cancelRef.cancelled) return
    operation.status = 'succeeded'
    operation.finishedAt = stamp()
    operation.cancellable = false
    operation.progress = null
    live.set(profile.id, {
      state: 'running',
      agent: mode === 'server' ? 'opencode' : 'shell',
      address,
    })
    deps.onSandboxLive?.(sandboxName, mode === 'server' ? 'opencode' : 'shell')
    log(`profile ${profile.id} launched`)
    emit()
  }

  return {
    async listProfiles() {
      return {
        profiles: [...profiles.values()].map(viewOf),
        unreadableFiles: [],
      }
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
      if (passwordStore(deps) === 'file' && request.server?.password != null) {
        passwords.file.set(profileId, request.server.password)
      }
      deps.onProfilesChanged?.(profiles.size)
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
      if (passwordStore(deps) === 'file' && request.server?.password != null) {
        passwords.file.set(profileId, request.server.password)
      }
      return viewOf(stored)
    },

    async deleteProfile(profileId) {
      requireProfile(profileId)
      profiles.delete(profileId)
      live.delete(profileId)
      shortcuts.delete(profileId)
      passwords.keyring.delete(profileId)
      passwords.memory.delete(profileId)
      passwords.file.delete(profileId)
      deps.onProfilesChanged?.(profiles.size)
    },

    async ensurePassword(profileId) {
      requireProfile(profileId)
      return ensurePasswordValue(requireProfile(profileId))
    },

    async showPassword(profileId) {
      requireProfile(profileId)
      const { source, value } = reconcilePassword(profileId)
      if (value === undefined) {
        throw mockError(404, 'profile.password_missing', { id: profileId })
      }
      return { value, source }
    },

    async replacePassword(profileId, value) {
      requireProfile(profileId)
      const source = passwordStore(deps)
      const generated = value === undefined || value === null
      const nextValue = generated ? generatePassword() : value
      passwords[source].set(profileId, nextValue)
      eraseOtherPlaces(profileId, source)
      return { source, generated, warning: null }
    },

    async launchProfile(profileId) {
      if (deps.noSbx === true) {
        throw mockError(503, 'system.no_sbx')
      }
      const profile = requireProfile(profileId)
      if (profile.sandbox?.mode === 'server') {
        ensurePasswordValue(profile)
      }
      const timestamp = now().toISOString()
      if (!interactive) {
        const operation = mockLaunchOperation(profile, timestamp)
        const sandboxName = profile.sandbox?.name || profile.image || profile.id
        const lines = buildLaunchLines(
          profile,
          sandboxName,
          serverAddressOf(profile),
          timestamp,
        )
        deps.recordOperation?.(operation, lines)
        return structuredClone(operation)
      }
      launchSeq += 1
      const sandboxName = profile.sandbox?.name || profile.image || profile.id
      const id = `op-launch-${profile.id}-${launchSeq}`
      const operation: Operation = {
        id,
        type: 'profile.launch',
        status: 'running',
        title: {
          code: 'op.profile.launch',
          params: { id: profile.id, title: profile.title },
        },
        object: sandboxName,
        queueClass: `sandbox:${sandboxName}`,
        createdAt: timestamp,
        startedAt: timestamp,
        finishedAt: null,
        steps: LAUNCH_STEP_IDS.map((stepId) => ({
          id: stepId,
          title: stepTitle(stepId),
          status: 'pending',
          detail: {},
          startedAt: null,
          finishedAt: null,
        })),
        progress: null,
        cancellable: true,
        logSize: 0,
        logLines: 0,
        error: null,
      }
      deps.recordOperation?.(structuredClone(operation), [])
      const cancelRef = { cancelled: false }
      deps.registerCancel?.(id, () => {
        if (
          operation.status === 'succeeded' ||
          operation.status === 'failed' ||
          operation.status === 'interrupted'
        ) {
          return
        }
        cancelRef.cancelled = true
        operation.status = 'cancelling'
        operation.cancellable = false
        operation.progress = null
        deps.updateOperation?.(structuredClone(operation))
        setTimeout(() => {
          operation.status = 'interrupted'
          operation.finishedAt = now().toISOString()
          const running = operation.steps?.find(
            (step) => step.status === 'running',
          )
          if (running) {
            running.status = 'failed'
            running.finishedAt = operation.finishedAt
          }
          deps.updateOperation?.(structuredClone(operation))
        }, 250)
      })
      void runInteractiveLaunch(profile, operation, cancelRef)
      return structuredClone(operation)
    },

    async switchProfileRelease(profileId, body) {
      if (deps.noSbx === true) {
        throw mockError(503, 'system.no_sbx')
      }
      const profile = requireProfile(profileId)
      const version = body.version.trim()
      if (!/^\d+\.\d+\.\d+$/.test(version)) {
        throw mockError(400, 'store.version_invalid', { version })
      }
      const current = (profile.imageVersion ?? '').trim()
      if (current === version) {
        throw mockError(400, 'profile.version_same', {
          id: profileId,
          version,
        })
      }
      switchSeq += 1
      const timestamp = now().toISOString()
      const sandboxName = profile.sandbox?.name || profile.image || profile.id
      const hadSandbox = live.has(profileId)
      profiles.set(profileId, {
        ...profile,
        imageVersion: version,
        updatedAt: timestamp,
      })
      live.delete(profileId)
      const operation: Operation = {
        id: `op-switch-${profileId}-${switchSeq}`,
        type: 'profile.switch_release',
        status: 'succeeded',
        title: {
          code: 'op.profile.switch_release',
          params: { id: profile.id, title: profile.title },
        },
        object: sandboxName,
        queueClass: `sandbox:${sandboxName}`,
        createdAt: timestamp,
        startedAt: timestamp,
        finishedAt: timestamp,
        steps: [
          {
            id: 'profile',
            title: { code: 'step.switch.profile', params: {} },
            status: 'succeeded',
            detail: { id: profileId, version },
            startedAt: timestamp,
            finishedAt: timestamp,
          },
          {
            id: 'sandbox',
            title: { code: 'step.switch.sandbox', params: {} },
            status: hadSandbox ? 'succeeded' : 'skipped',
            detail: hadSandbox
              ? { sandbox: sandboxName, removed: true }
              : { sandbox: sandboxName, reason: 'absent' },
            startedAt: timestamp,
            finishedAt: timestamp,
          },
        ],
        progress: null,
        cancellable: false,
        logSize: 0,
        logLines: 0,
        error: null,
      }
      deps.recordOperation?.(structuredClone(operation), [])
      return structuredClone(operation)
    },

    async createProfileShortcut(profileId, location) {
      const profile = requireProfile(profileId)
      const title = profile.title || profile.id
      const info: ShortcutInfo = {
        location,
        path: `${shortcutRoot(location)}/${shortcutFileName(title)}`,
      }
      const entries =
        shortcuts.get(profileId) ?? new Map<ShortcutLocation, ShortcutInfo>()
      entries.set(location, info)
      shortcuts.set(profileId, entries)
      return { ...info }
    },

    async deleteProfileShortcut(profileId, location) {
      requireProfile(profileId)
      shortcuts.get(profileId)?.delete(location)
    },

    async listProfileShortcuts(profileId) {
      requireProfile(profileId)
      const entries = shortcuts.get(profileId)
      if (entries === undefined) return []
      const result: ShortcutInfo[] = []
      for (const location of ['desktop', 'start_menu'] as const) {
        const info = entries.get(location)
        if (info !== undefined) result.push({ ...info })
      }
      return result
    },

    async profileSbxenv(profileId) {
      return mockSbxenv(requireProfile(profileId))
    },

    async duplicateProfile(profileId, body) {
      const source = requireProfile(profileId)
      const newId = body.id ?? ''
      validateNewId(newId)
      if (profiles.has(newId)) {
        throw mockError(409, 'profile.already_exists', { id: newId })
      }
      const base = profileRequestOf(source)
      const request: ProfileRequest = {
        ...base,
        id: newId,
        title: body.title || source.title,
        sandbox: base.sandbox ? { ...base.sandbox, name: null } : undefined,
        server: {
          port: base.server?.port ?? null,
        },
      }
      const stored = toStoredProfile(request, now().toISOString())
      profiles.set(newId, stored)
      deps.onProfilesChanged?.(profiles.size)
      return viewOf(stored)
    },

    async exportProfile(profileId) {
      const profile = requireProfile(profileId)
      let library: ProfileExport['library'] = null
      if (profile.library) {
        const name = deps.libraryName
          ? deps.libraryName(profile.library)
          : profile.library
        library = name === null ? null : { id: profile.library, name }
      }
      return {
        schema: 1,
        exportedAt: now().toISOString(),
        appVersion: '0.1.0.dev0',
        library,
        profile: profileRequestOf(profile),
      }
    },

    async importProfile(body) {
      const document = body.document
      if (document.schema !== 1) {
        throw mockExportInvalid('schema', document.schema)
      }
      const profileSchema = document.profile.schema ?? 1
      if (profileSchema !== 1) {
        throw mockExportInvalid('profile.schema', profileSchema)
      }
      const targetId =
        body.id !== undefined && body.id !== null
          ? body.id
          : (document.profile.id ?? '')
      validateNewId(targetId)
      if (profiles.has(targetId)) {
        throw mockError(409, 'profile.already_exists', { id: targetId })
      }
      const warnings: MessageCode[] = []
      let library: string | null = null
      let libraryMissing = false
      if (document.library) {
        const name = deps.libraryName
          ? deps.libraryName(document.library.id)
          : document.library.name
        if (name === null) {
          libraryMissing = true
          warnings.push({
            code: 'profile.import.library_missing',
            params: { name: document.library.name },
          })
        } else {
          library = document.library.id
        }
      } else if (document.profile.library) {
        const name = deps.libraryName
          ? deps.libraryName(document.profile.library)
          : document.profile.library
        if (name === null) {
          libraryMissing = true
          warnings.push({
            code: 'profile.import.library_missing',
            params: { name: document.profile.library },
          })
        } else {
          library = document.profile.library
        }
      }
      const imageName = document.profile.image ?? ''
      if (imageName !== '' && deps.imageExists) {
        const exists = await deps.imageExists(imageName)
        if (!exists) {
          warnings.push({
            code: 'profile.import.image_missing',
            params: { name: imageName },
          })
        }
      }
      const request: ProfileRequest = {
        ...document.profile,
        id: targetId,
        library,
        server: {
          port: document.profile.server?.port ?? null,
        },
      }
      const stored = toStoredProfile(request, now().toISOString())
      if (libraryMissing) stored.library = null
      profiles.set(targetId, stored)
      deps.onProfilesChanged?.(profiles.size)
      return { view: viewOf(stored), warnings }
    },
  }
}
