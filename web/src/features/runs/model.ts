// Логика профилей запуска без компонентов: состояние формы, проверка
// идентификатора, сборка запроса ProfileRequest и разбор строк окружения,
// портов, ресурсов.

import type {
  OpenClient,
  Profile,
  ProfilePort,
  ProfileRequest,
  SandboxMode,
  SkillsMode,
} from '@/shared/api/contracts'
import { parseCpus, parseMemory, parsePort } from '@/features/sandboxes/model'

export const PROFILE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}$/

export type ProfileIdProblem = 'required' | 'invalid'

/** Причина, по которой идентификатор недопустим; null — подходит */
export function validateProfileId(value: string): ProfileIdProblem | null {
  if (value === '') return 'required'
  return PROFILE_ID_PATTERN.test(value) ? null : 'invalid'
}

export interface AdditionalFolderRow {
  id: number
  path: string
  target: string
  readOnly: boolean
}

export interface EnvRow {
  id: number
  key: string
  value: string
}

export interface PortRow {
  id: number
  sandboxPort: string
  hostPort: string
}

export interface ProfileFormState {
  id: string
  title: string
  library: string
  image: string
  imageVersion: string
  provider: string
  sandboxName: string
  mode: SandboxMode
  primaryPath: string
  additional: AdditionalFolderRow[]
  cpus: string
  memory: string
  // Запомненные хосты сети профиля (network.extraAllow, FR-PRF-15): форма
  // сети не правит, но сохраняет их при записи профиля
  extraAllow: string[]
  envRows: EnvRow[]
  portRows: PortRow[]
  openClient: OpenClient
  buildIfMissing: boolean
  workspaceLink: boolean
  serverPort: string
  autostart: boolean
  skills: SkillsMode | null
  clone: boolean
  ephemeral: boolean
}

/** Пустая форма профиля: библиотека текущая, образ — выбранный */
export function emptyProfileForm(
  library: string,
  image: string,
): ProfileFormState {
  return {
    id: '',
    title: '',
    library,
    image,
    imageVersion: '',
    provider: '',
    sandboxName: image,
    mode: 'server',
    primaryPath: '',
    additional: [],
    cpus: '',
    memory: '',
    extraAllow: [],
    envRows: [],
    portRows: [],
    openClient: 'browser',
    buildIfMissing: true,
    workspaceLink: true,
    serverPort: '',
    autostart: false,
    skills: null,
    clone: false,
    ephemeral: false,
  }
}

/** Состояние формы из сохранённого профиля */
export function profileToForm(profile: Profile): ProfileFormState {
  const sandbox = profile.sandbox
  const workspaces = sandbox?.workspaces
  const launch = profile.launch
  const server = profile.server
  return {
    id: profile.id,
    title: profile.title,
    library: profile.library ?? '',
    image: profile.image,
    imageVersion: profile.imageVersion ?? '',
    provider: profile.provider ?? '',
    sandboxName: sandbox?.name ?? '',
    mode: sandbox?.mode ?? 'server',
    primaryPath: workspaces?.primary ?? '',
    additional: (workspaces?.additional ?? []).map((item, index) => ({
      id: index + 1,
      path: item.path,
      target: item.target ?? '',
      readOnly: item.readOnly ?? false,
    })),
    cpus:
      sandbox?.resources?.cpus != null ? String(sandbox.resources.cpus) : '',
    memory: sandbox?.resources?.memory ?? '',
    extraAllow: [...(profile.network?.extraAllow ?? [])],
    envRows: Object.entries(sandbox?.env ?? {}).map(([key, value], index) => ({
      id: index + 1,
      key,
      value,
    })),
    portRows: (sandbox?.ports ?? []).map((item, index) => ({
      id: index + 1,
      sandboxPort: String(item.sandbox),
      hostPort: String(item.host),
    })),
    openClient: launch?.openClient ?? 'browser',
    buildIfMissing: launch?.buildIfMissing ?? true,
    workspaceLink: launch?.workspaceLink ?? true,
    serverPort: server?.port != null ? String(server.port) : '',
    autostart: profile.autostart ?? false,
    skills: sandbox?.skills ?? null,
    clone: sandbox?.clone ?? false,
    ephemeral: sandbox?.ephemeral ?? false,
  }
}

export type EnvRowIssue =
  { kind: 'required' } | { kind: 'duplicate'; key: string }

export function collectEnvRows(rows: readonly EnvRow[]): {
  env: Record<string, string>
  issues: Map<number, EnvRowIssue>
} {
  const env: Record<string, string> = {}
  const issues = new Map<number, EnvRowIssue>()
  for (const row of rows) {
    const key = row.key.trim()
    if (key === '') {
      if (row.value.trim() !== '') {
        issues.set(row.id, { kind: 'required' })
      }
      continue
    }
    if (Object.prototype.hasOwnProperty.call(env, key)) {
      issues.set(row.id, { kind: 'duplicate', key })
      continue
    }
    env[key] = row.value
  }
  return { env, issues }
}

export interface ImportedEnvLine {
  key: string
  value: string
}

/**
 * Разбор файла переменных окружения: строки KEY=VALUE, пустые строки и
 * комментарии пропускаются; деление по первому «=».
 */
export function parseEnvFileText(text: string): ImportedEnvLine[] {
  const rows: ImportedEnvLine[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\r$/, '')
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const content = trimmed.startsWith('export ')
      ? trimmed.slice('export '.length)
      : line
    const separator = content.indexOf('=')
    if (separator === -1) continue
    const key = content.slice(0, separator).trim()
    if (key === '') continue
    rows.push({ key, value: content.slice(separator + 1) })
  }
  return rows
}

export interface PortRowIssue {
  sandbox?: 'required' | 'invalid'
  host?: 'invalid'
}

export function collectPortRows(rows: readonly PortRow[]): {
  ports: ProfilePort[]
  issues: Map<number, PortRowIssue>
} {
  const ports: ProfilePort[] = []
  const issues = new Map<number, PortRowIssue>()
  for (const row of rows) {
    const sandboxText = row.sandboxPort.trim()
    const hostText = row.hostPort.trim()
    if (sandboxText === '' && hostText === '') continue
    if (sandboxText === '') {
      issues.set(row.id, { sandbox: 'required' })
      continue
    }
    const sandbox = parsePort(sandboxText)
    if (sandbox === null) {
      issues.set(row.id, { sandbox: 'invalid' })
      continue
    }
    if (hostText === '') {
      ports.push({ sandbox, host: sandbox })
      continue
    }
    const host = parsePort(hostText)
    if (host === null) {
      issues.set(row.id, { host: 'invalid' })
      continue
    }
    ports.push({ sandbox, host })
  }
  return { ports, issues }
}

export interface ParsedProfileValues {
  env: Record<string, string>
  ports: ProfilePort[]
  cpus: number | null
  memory: string | null
  serverPort: number | null
}

/** Разобранные значения формы для запроса; ошибки проверяет компонент */
export function parseProfileValues(
  form: ProfileFormState,
): ParsedProfileValues {
  const cpusTrimmed = form.cpus.trim()
  const memoryTrimmed = form.memory.trim()
  const portTrimmed = form.serverPort.trim()
  return {
    env: collectEnvRows(form.envRows).env,
    ports: collectPortRows(form.portRows).ports,
    cpus: cpusTrimmed === '' ? null : parseCpus(cpusTrimmed),
    memory: memoryTrimmed === '' ? null : memoryTrimmed,
    serverPort: portTrimmed === '' ? null : parsePort(portTrimmed),
  }
}

/** Проверка памяти: пусто — null (по умолчанию) */
export function memoryError(text: string): 'invalid' | 'minimum' | null {
  if (text.trim() === '') return null
  const parsed = parseMemory(text)
  if (parsed.ok) return null
  return parsed.problem === 'minimum' ? 'minimum' : 'invalid'
}

/** Тело запроса из формы */
export function buildProfileRequest(
  form: ProfileFormState,
  values: ParsedProfileValues = parseProfileValues(form),
): ProfileRequest {
  const id = form.id.trim()
  const image = form.image.trim()
  const imageVersion = form.imageVersion.trim()
  const provider = form.provider.trim()
  const additional = form.additional
    .map((row) => ({
      path: row.path.trim(),
      target: row.target.trim() === '' ? null : row.target.trim(),
      readOnly: row.readOnly,
    }))
    .filter((row) => row.path !== '')
  return {
    schema: 1,
    id,
    title: form.title.trim() || id,
    library: form.library === '' ? null : form.library,
    image,
    imageVersion: imageVersion === '' ? null : imageVersion,
    sandbox: {
      name: form.sandboxName.trim() || image,
      mode: form.mode,
      workspaces: {
        primary:
          form.primaryPath.trim() === '' ? null : form.primaryPath.trim(),
        additional,
      },
      resources: {
        cpus: values.cpus,
        memory: values.memory,
      },
      env: values.env,
      ports: values.ports,
      skills: form.skills,
      clone: form.clone,
      ephemeral: form.ephemeral,
    },
    network: { extraAllow: [...(form.extraAllow ?? [])] },
    provider: provider === '' ? null : provider,
    launch: {
      buildIfMissing: form.buildIfMissing,
      openClient: form.openClient,
      desktopApp: null,
      workspaceLink: form.workspaceLink,
    },
    // Место хранения пароля сервера — настройка приложения, не поле профиля
    server: {
      port: values.serverPort,
    },
    autostart: form.autostart,
  }
}

/** Подпись версии образа: пусто — версия из образа */
export function profileImageVersion(profile: Profile): string | null {
  return profile.imageVersion?.trim() || null
}
