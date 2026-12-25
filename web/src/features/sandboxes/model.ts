// Логика песочниц без компонентов: правила имени (повторяют проверку ядра),
// сопоставление песочницы с шаблоном библиотеки, предупреждения о папках
// (FR-SBX-04), разбор памяти и портов, сборка спецификаций папок и портов.

import type {
  SandboxCreateRequest,
  SandboxInfo,
  SkillsMode,
  TemplateView,
} from '@/shared/api/contracts'
import { formatSize } from '@/shared/lib/format'

const NAME_MIN = 2
const NAME_MAX = 63
const ASCII_NAME_RE = /^[A-Za-z0-9.-]+$/
const ASCII_ALNUM_RE = /^[A-Za-z0-9]$/

const WINDOWS_DEVICE_NAMES = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  ...Array.from({ length: 9 }, (_, index) => `com${index + 1}`),
  ...Array.from({ length: 9 }, (_, index) => `lpt${index + 1}`),
])

export type SandboxNameReason = 'length' | 'characters' | 'part' | 'reserved'

/** Причина, по которой имя недопустимо; null — имя подходит (как в ядре) */
export function validateSandboxName(name: string): SandboxNameReason | null {
  if (name.length < NAME_MIN || name.length > NAME_MAX) return 'length'
  if (!ASCII_NAME_RE.test(name)) return 'characters'
  const parts = name.split('.')
  for (const part of parts) {
    if (
      part === '' ||
      !ASCII_ALNUM_RE.test(part[0] ?? '') ||
      !ASCII_ALNUM_RE.test(part[part.length - 1] ?? '')
    ) {
      return 'part'
    }
  }
  const lowered = name.toLowerCase()
  if (lowered === 'default') return 'reserved'
  if (WINDOWS_DEVICE_NAMES.has(parts[0]?.toLowerCase() ?? '')) {
    return 'reserved'
  }
  return null
}

export const SYSTEM_SANDBOX_NAME = 'sbx-kit-builder'

/** Системная песочница сборщика китов (FR-SBX-13) */
export function isSystemSandbox(name: string, agent?: string): boolean {
  return name === SYSTEM_SANDBOX_NAME || agent === SYSTEM_SANDBOX_NAME
}

/**
 * Шаблон песочницы из списка шаблонов sbx: ядро уже связывает песочницы с
 * шаблонами (по digest или тегу образа); запасной путь — совпадение ссылки
 * шаблона с образом песочницы. Предпочитается шаблон с образами библиотеки.
 */
export function matchSandboxTemplate(
  templates: readonly TemplateView[],
  sandbox: { name: string; image?: string },
): TemplateView | null {
  const image = sandbox.image?.trim() ?? ''
  const candidates = templates.filter(
    (template) =>
      template.sandboxes.includes(sandbox.name) ||
      (image !== '' && template.reference === image),
  )
  return (
    candidates.find((template) => template.images.length > 0) ??
    candidates[0] ??
    null
  )
}

export type FolderWarningKind = 'network' | 'cloud'

const CLOUD_MARKERS = [
  'onedrive',
  'dropbox',
  'google drive',
  'googledrive',
  'google-drive',
  'yandexdisk',
  'yandex disk',
  'yandex.disk',
  'яндекс диск',
  'яндекс.диск',
  'яндексдиск',
]

/** Предупреждения FR-SBX-04 для рабочей папки: сеть (UNC) и облако */
export function folderWarnings(path: string): FolderWarningKind[] {
  const trimmed = path.trim()
  if (trimmed === '') return []
  const warnings: FolderWarningKind[] = []
  if (trimmed.startsWith('\\') || trimmed.startsWith('//')) {
    warnings.push('network')
  }
  const lowered = trimmed.toLowerCase()
  if (CLOUD_MARKERS.some((marker) => lowered.includes(marker))) {
    warnings.push('cloud')
  }
  return warnings
}

/** Дополнительная папка в форме запроса: путь[:путь внутри][:ro] */
export function buildWorkspaceSpec(
  path: string,
  target: string,
  readOnly: boolean,
): string {
  const dir = path.trim()
  const inside = target.trim()
  const base = inside === '' ? dir : `${dir}:${inside}`
  return readOnly ? `${base}:ro` : base
}

export type MemoryProblem = 'format' | 'minimum'

export interface MemoryParseResult {
  ok: boolean
  problem?: MemoryProblem
  /** Значение в МиБ; null для пустой строки (по умолчанию) */
  mib: number | null
}

/** Память в двоичных единицах: 512m, 8g; минимум 512 МиБ */
export function parseMemory(text: string): MemoryParseResult {
  const trimmed = text.trim()
  if (trimmed === '') return { ok: true, mib: null }
  const match = /^(\d+)([mMgG])$/.exec(trimmed)
  if (match === null) return { ok: false, problem: 'format', mib: null }
  const value = Number(match[1])
  const unit = (match[2] ?? 'm').toLowerCase()
  const mib = unit === 'g' ? value * 1024 : value
  if (!Number.isFinite(mib) || mib < 512) {
    return { ok: false, problem: 'minimum', mib }
  }
  return { ok: true, mib }
}

/** Память для показа: двоичные единицы sbx (512m, 8g) — размером через Intl */
export function memoryDisplay(memory: string | null, lang: string): string {
  if (memory === null || memory === '') return ''
  const match = /^(\d+)([mMgG])$/.exec(memory.trim())
  if (match === null) return memory
  const value = Number(match[1])
  const unit = (match[2] ?? 'm').toLowerCase()
  const mib = unit === 'g' ? value * 1024 : value
  return Number.isFinite(mib) ? formatSize(mib * 1024 * 1024, { lang }) : memory
}

/** Порт: целое число 1–65535; пустое поле или не число — null */
export function parsePort(text: string): number | null {
  const trimmed = text.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const value = Number(trimmed)
  return Number.isInteger(value) && value >= 1 && value <= 65535 ? value : null
}

/** Число CPU: целое больше нуля; пустая строка — null (по умолчанию) */
export function parseCpus(text: string): number | null {
  const trimmed = text.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const value = Number(trimmed)
  return Number.isInteger(value) && value >= 1 ? value : null
}

/** Спецификация публикации порта при создании: только 127.0.0.1 */
export function portPublishSpec(
  sandboxPort: number,
  hostPort?: number | null,
): string {
  const host = hostPort ?? sandboxPort
  return `127.0.0.1:${host}:${sandboxPort}`
}

/** Черновик мастера: тело запроса POST /sandboxes без полей, которых нет */
export interface SandboxDraft {
  name: string
  template: string | null
  agent: string
  workspaces: string[]
  env: Record<string, string>
  cpus: number | null
  memory: string | null
  publish: string[]
  skills: SkillsMode | null
}

/**
 * Тело запроса создания: только поля формы и выбранных строк. Прокси и
 * NO_PROXY ядро добавляет само — в env попадают только строки пользователя.
 */
export function buildSandboxCreateRequest(
  draft: SandboxDraft,
): SandboxCreateRequest {
  return {
    name: draft.name,
    ...(draft.template !== null ? { template: draft.template } : {}),
    agent: draft.agent,
    workspaces: draft.workspaces,
    env: draft.env,
    ...(draft.cpus !== null ? { cpus: draft.cpus } : {}),
    ...(draft.memory !== null ? { memory: draft.memory } : {}),
    publish: draft.publish,
    skills: draft.skills,
  }
}

export interface FolderEntry {
  host: string
  targets: string[]
  readOnly: boolean
}

// Рабочие папки, дополнительные папки и монтирования хоста одним списком:
// один путь — одна запись, цели уникальны в порядке появления
export function folderEntries(info: SandboxInfo): FolderEntry[] {
  const entries: FolderEntry[] = []
  const byHost = new Map<string, FolderEntry>()
  const add = (host: string, target: string, readOnly: boolean) => {
    if (host === '') return
    let entry = byHost.get(host)
    if (entry === undefined) {
      entry = { host, targets: [], readOnly: false }
      byHost.set(host, entry)
      entries.push(entry)
    }
    if (target !== '' && !entry.targets.includes(target)) {
      entry.targets.push(target)
    }
    if (readOnly) entry.readOnly = true
  }
  if (info.workspace !== '') add(info.workspace, '', false)
  for (const mount of info.additionalWorkspaces) {
    add(mount.dir, mount.target, mount.readOnly)
  }
  for (const mount of info.hostMounts) {
    add(mount.hostPath, mount.containerTarget, mount.readOnly)
  }
  return entries
}
