// Документ образа `images/<имя>.yaml` (5.2.5) — поля как у ядра
// (core/sbx_studio/library/models.py Image), camelCase.
// Неизвестные поля ядром запрещены (extra="forbid"); release — только для
// агента opencode (проверка ядра _release_only_for_opencode).

import type { ErrorDetail } from '@/shared/api/contracts'

import {
  checkHostService,
  collectHostIssues,
} from '@/features/network/host-entry'

/** Итог проверки образа в кеше сеанса: кладёт ChecksTab, читает список образов */
export interface ValidateSummary {
  ok: boolean
  issues: ErrorDetail[]
}

export type AgentKind = 'opencode' | 'shell'

export interface ImageAgentDocument {
  kind: AgentKind
  release?: string | null
}

export interface ImageNetworkDocument {
  groups: string[]
  allow: string[]
  deny: string[]
  hostServices: string[]
}

export interface ImageServerDocument {
  autostart: boolean
  port: number
}

export type ImageToolEntry = string | Record<string, unknown>

/** Постоянный том образа (5.2.5): путь внутри песочницы, размер, права, tmpfs */
export interface ImageVolumeDocument {
  path: string
  size: string | null
  mode: string | null
  tmpfs: boolean
}

/** Рекомендуемые автором ресурсы песочницы (5.2.5): CPU и память как у профиля */
export interface ImageResourcesDocument {
  cpus: number | null
  memory: string | null
}

export interface ImageDocument {
  schema: number
  title: string
  version: string
  agent: ImageAgentDocument
  tools: ImageToolEntry[]
  network: ImageNetworkDocument
  env: Record<string, string>
  certificates: string[]
  provider?: string | null
  server: ImageServerDocument
  instructions?: string | null
  volumes: ImageVolumeDocument[]
  /** Рекомендация автора выпуска (T-3.14.13); нет в старых документах */
  resources?: ImageResourcesDocument | null
}

/** Новый документ образа для формы создания (стартовый вид — как 5.2.7) */
export function emptyImageDocument(title: string): ImageDocument {
  return {
    schema: 1,
    title,
    version: '0.1.0',
    agent: { kind: 'opencode' },
    tools: [],
    network: { groups: [], allow: [], deny: [], hostServices: [] },
    env: {},
    certificates: [],
    provider: null,
    server: { autostart: true, port: 4096 },
    instructions: null,
    volumes: [],
    resources: null,
  }
}

/** Ресурсы образа из сырого документа; пустой блок и не числа — null */
function parseImageResources(value: unknown): ImageResourcesDocument | null {
  if (value === null || typeof value !== 'object') return null
  const source = value as Record<string, unknown>
  const cpus =
    typeof source.cpus === 'number' &&
    Number.isInteger(source.cpus) &&
    source.cpus >= 1
      ? source.cpus
      : null
  const memory =
    typeof source.memory === 'string' && source.memory.trim() !== ''
      ? source.memory.trim()
      : null
  return cpus === null && memory === null ? null : { cpus, memory }
}

/** Приводит прочитанный документ к типу, заполняя пропуски значениями по умолчанию */
export function normalizeImageDocument(
  raw: Record<string, unknown>,
): ImageDocument {
  const agent = (raw.agent ?? {}) as Record<string, unknown>
  const network = (raw.network ?? {}) as Record<string, unknown>
  const server = (raw.server ?? {}) as Record<string, unknown>
  const strList = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.filter((v): v is string => typeof v === 'string')
      : []
  const tools = Array.isArray(raw.tools) ? (raw.tools as ImageToolEntry[]) : []
  const env: Record<string, string> = {}
  if (raw.env && typeof raw.env === 'object') {
    for (const [key, value] of Object.entries(
      raw.env as Record<string, unknown>,
    )) {
      if (typeof value === 'string') env[key] = value
    }
  }
  const volumes: ImageVolumeDocument[] = Array.isArray(raw.volumes)
    ? raw.volumes.map((item) => {
        const volume = (item ?? {}) as Record<string, unknown>
        return {
          path: typeof volume.path === 'string' ? volume.path : '',
          size: typeof volume.size === 'string' ? volume.size : null,
          mode: typeof volume.mode === 'string' ? volume.mode : null,
          tmpfs: volume.tmpfs === true,
        }
      })
    : []
  return {
    schema: typeof raw.schema === 'number' ? raw.schema : 1,
    title: typeof raw.title === 'string' ? raw.title : '',
    version: typeof raw.version === 'string' ? raw.version : '',
    agent: {
      kind: agent.kind === 'shell' ? 'shell' : 'opencode',
      release: typeof agent.release === 'string' ? agent.release : null,
    },
    tools,
    network: {
      groups: strList(network.groups),
      allow: strList(network.allow),
      deny: strList(network.deny),
      hostServices: strList(network.hostServices),
    },
    env,
    certificates: strList(raw.certificates),
    provider: typeof raw.provider === 'string' ? raw.provider : null,
    server: {
      autostart: server.autostart !== false,
      port: typeof server.port === 'number' ? server.port : 4096,
    },
    instructions:
      typeof raw.instructions === 'string' ? raw.instructions : null,
    volumes,
    resources: parseImageResources(raw.resources),
  }
}

/** Чистый документ для отправки: пустые строки и пропуски убираются */
export function normalizeImageDocumentForSave(
  document: ImageDocument,
): ImageDocument {
  const release = document.agent.release?.trim()
  const provider = document.provider?.trim()
  const instructions = document.instructions?.trim()
  const port = Number.isInteger(document.server.port)
    ? document.server.port
    : 4096
  const resources = parseImageResources(document.resources)
  const volumes = (document.volumes ?? []).map((volume) => {
    const size = volume.size?.trim() ?? ''
    const mode = volume.mode?.trim() ?? ''
    return {
      path: volume.path.trim(),
      size: size === '' ? null : size,
      mode: mode === '' ? null : mode,
      tmpfs: volume.tmpfs === true,
    }
  })
  return {
    schema: document.schema,
    title: document.title.trim(),
    version: document.version.trim(),
    agent: {
      kind: document.agent.kind,
      ...(document.agent.kind === 'opencode' && release
        ? { release }
        : { release: null }),
    },
    tools: document.tools,
    network: {
      groups: document.network.groups,
      allow: document.network.allow.filter((v) => v.trim() !== ''),
      deny: document.network.deny.filter((v) => v.trim() !== ''),
      hostServices: document.network.hostServices.filter(
        (v) => v.trim() !== '',
      ),
    },
    env: document.env,
    certificates: document.certificates.filter((v) => v.trim() !== ''),
    ...(provider ? { provider } : { provider: null }),
    server: { autostart: document.server.autostart, port },
    ...(instructions ? { instructions } : { instructions: null }),
    volumes,
    ...(resources !== null ? { resources } : {}),
  }
}

export interface WizardValues {
  id: string
  title: string
  version: string
  agentKind: AgentKind
  agentRelease: string | null
  tools: ImageToolEntry[]
  groups: string[]
  provider: string
  autostart: boolean
  port: number
  volumes?: ImageVolumeDocument[]
}

/** Поля мастера создания образа: форма заполняется и хранится одним объектом (T-3.12.18) */
export interface ImageWizardState extends WizardValues {
  volumes: ImageVolumeDocument[]
}

/** Значения мастера по умолчанию для новой записи */
export function defaultWizardState(): ImageWizardState {
  return {
    id: '',
    title: '',
    version: '1.0.0',
    agentKind: 'opencode',
    agentRelease: null,
    tools: [],
    groups: [],
    provider: '',
    autostart: true,
    port: 4096,
    volumes: [],
  }
}

/** Документ образа по полям мастера (5.2.5); сохраняется через normalizeImageDocumentForSave */
export function wizardImageDocument(values: WizardValues): ImageDocument {
  const release = values.agentRelease?.trim()
  const provider = values.provider.trim()
  return {
    schema: 1,
    title: values.title.trim(),
    version: values.version.trim(),
    agent: {
      kind: values.agentKind,
      release: values.agentKind === 'opencode' && release ? release : null,
    },
    tools: values.tools,
    network: {
      groups: values.groups,
      allow: [],
      deny: [],
      hostServices: [],
    },
    env: {},
    certificates: [],
    provider: provider === '' ? null : provider,
    server: { autostart: values.autostart, port: values.port },
    instructions: null,
    volumes: values.volumes ?? [],
  }
}

/** Имя образа — имя файла: буквы, цифры, дефисы, длина 2-41 (5.2.5) */
export function isValidImageId(id: string): boolean {
  return /^[a-zA-Z0-9-]{2,41}$/.test(id)
}

/** Версия образа — MAJOR.MINOR.PATCH (5.2.5) */
export function isValidImageVersion(version: string): boolean {
  return /^\d+\.\d+\.\d+$/.test(version)
}

export type ImageVersionPart = 'patch' | 'minor' | 'major'

/** Следующая версия MAJOR.MINOR.PATCH; неверная версия — null (T-3.9.6) */
export function bumpImageVersion(
  version: string,
  part: ImageVersionPart,
): string | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version.trim())
  if (!match) return null
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (part === 'major') return `${major + 1}.0.0`
  if (part === 'minor') return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

/** Имя переменной окружения (правило ядра ENV_NAME_PATTERN) */
export function isValidEnvName(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)
}

/** Название инструмента записи `{имя: параметры}` */
export function toolEntryName(entry: ImageToolEntry): string {
  return typeof entry === 'string' ? entry : (Object.keys(entry)[0] ?? '')
}

/** Параметры инструмента записи `{имя: параметры}`; без параметров — null */
export function toolEntryParams(entry: ImageToolEntry): unknown {
  if (typeof entry === 'string') return null
  const value = Object.values(entry)[0]
  return value ?? null
}

/** Инструменты в порядке следования, без дублей и без пустых */
export function uniqueToolNames(document: ImageDocument): string[] {
  const seen = new Set<string>()
  return document.tools.map(toolEntryName).filter((name) => {
    if (name === '' || seen.has(name)) return false
    seen.add(name)
    return true
  })
}

/** Есть ли ошибки в списках хостов образа (для блокировки сохранения) */
export function networkListsHaveErrors(draft: ImageDocument): boolean {
  return (
    collectHostIssues(draft.network.allow).hasErrors ||
    collectHostIssues(draft.network.deny).hasErrors ||
    draft.network.hostServices.some(
      (service) => checkHostService(service) !== null,
    )
  )
}
