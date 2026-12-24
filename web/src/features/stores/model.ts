// Модель формы хранилища (T-3.1.11, 11.5.1; T-3.12.16): состояние полей,
// разбор адреса Nexus одной строкой, слуг идентификатора и преобразование
// документа `stores/<id>.yaml` и обратно. Значение ключа в документ не входит:
// оно передаётся отдельным аргументом saveStore только при заполненном поле.

import type {
  StoreAuthMethod,
  StoreDocument,
  StoreFileType,
  StoreKind,
  StoreSummary,
} from '@/shared/api/contracts'

export const STORE_ID_RE = /^[a-zA-Z0-9-]{2,41}$/

const STORE_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const HTTP_SCHEME_RE = /^https?:\/\//i

export type StorePreset = 'nexus' | 'other'

const CYRILLIC_TO_LATIN: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'e',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'i',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'kh',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'shch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'iu',
  я: 'ia',
}

export const STORE_KINDS: readonly StoreKind[] = ['oci', 'file']

export const STORE_AUTH_METHODS: readonly StoreAuthMethod[] = [
  'credentials',
  'anonymous',
]

export const STORE_FILE_TYPES: readonly StoreFileType[] = [
  'nexus-raw',
  's3',
  'webdav',
  'http',
  'github-release',
]

export interface StoreFormState {
  id: string
  title: string
  kind: StoreKind
  endpoint: string
  namespace: string
  pathPrefix: string
  authMethod: StoreAuthMethod
  username: string
  /** Вводится только пользователем; с сервера не приходит */
  secret: string
  ca: string
  fileType: StoreFileType
  repository: string
  /** Только для интерфейса: тип диалога создания, в документ не попадает */
  preset: StorePreset
  /** Только для интерфейса: адрес одной строкой в диалоге создания */
  address: string
  /** Только для интерфейса: идентификатор правили вручную — не пересчитывать */
  idTouched: boolean
}

export interface ParsedNexusAddress {
  kind: StoreKind
  endpoint: string
  pathPrefix: string
  fileType: StoreFileType | null
  repository: string
}

/** Разбор адреса одной строкой; null — строка пустая или не разбирается */
export function parseNexusAddress(text: string): ParsedNexusAddress | null {
  const trimmed = text.trim()
  if (trimmed === '') return null
  const hasScheme = HTTP_SCHEME_RE.test(trimmed)
  if (!hasScheme && trimmed.includes('://')) return null
  let url: URL
  try {
    url = new URL(hasScheme ? trimmed : `https://${trimmed}`)
  } catch {
    return null
  }
  const path = url.pathname.replace(/^\/+|\/+$/g, '')
  const segments = path === '' ? [] : path.split('/')
  if (!segments.every((segment) => STORE_SEGMENT_RE.test(segment))) {
    return null
  }
  if (segments[0] === 'repository' && segments.length > 1) {
    return {
      kind: 'file',
      endpoint: `${url.protocol}//${url.host}`,
      pathPrefix: '',
      fileType: 'nexus-raw',
      repository: segments.slice(1).join('/'),
    }
  }
  if (segments.length > 0) {
    return {
      kind: 'oci',
      endpoint: url.host,
      pathPrefix: `/${segments.join('/')}`,
      fileType: null,
      repository: '',
    }
  }
  return {
    kind: 'oci',
    endpoint: url.host,
    pathPrefix: '',
    fileType: null,
    repository: '',
  }
}

/** Слуг из названия: латиница и цифры, транслитерация кириллицы, остальное — дефис */
export function slugFromTitle(title: string): string {
  const transliterated = Array.from(title.toLowerCase())
    .map((char) => CYRILLIC_TO_LATIN[char] ?? char)
    .join('')
  const slug = transliterated
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (slug.length < 2) return 'store'
  // Обрезка по длине не должна оставлять дефис на конце
  return slug.slice(0, 41).replace(/-+$/, '')
}

/** Свободный идентификатор: к слугу добавляется -2, -3, … при совпадении */
export function uniqueStoreId(base: string, taken: readonly string[]): string {
  const occupied = new Set(taken)
  if (!occupied.has(base)) return base
  let index = 2
  while (occupied.has(`${base}-${index}`)) index += 1
  return `${base}-${index}`
}

export function isValidStoreId(value: string): boolean {
  return STORE_ID_RE.test(value)
}

export function emptyStoreForm(): StoreFormState {
  return {
    id: '',
    title: '',
    kind: 'oci',
    endpoint: '',
    namespace: 'sbx',
    pathPrefix: '',
    authMethod: 'credentials',
    username: '',
    secret: '',
    ca: '',
    fileType: 'nexus-raw',
    repository: '',
    preset: 'nexus',
    address: '',
    idTouched: false,
  }
}

function stringField(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/** Документ хранилища с сервера → состояние формы (секрет всегда пуст) */
export function storeFormFromDocument(
  id: string,
  document: Record<string, unknown>,
): StoreFormState {
  const kind: StoreKind = document.kind === 'file' ? 'file' : 'oci'
  const auth = asRecord(document.auth)
  const authMethod: StoreAuthMethod =
    auth.method === 'anonymous' ? 'anonymous' : 'credentials'
  const file = asRecord(document.file)
  const rawType = stringField(file.type)
  const fileType: StoreFileType = STORE_FILE_TYPES.includes(
    rawType as StoreFileType,
  )
    ? (rawType as StoreFileType)
    : 'nexus-raw'
  return {
    id,
    title: stringField(document.title),
    kind,
    endpoint: stringField(document.endpoint),
    namespace: stringField(document.namespace),
    pathPrefix: stringField(document.pathPrefix),
    authMethod,
    username: authMethod === 'anonymous' ? '' : stringField(auth.username),
    secret: '',
    ca: stringField(document.ca),
    fileType,
    repository: stringField(file.repository),
    preset: 'nexus',
    address: '',
    idTouched: false,
  }
}

/** Сводка хранилища → состояние формы (запасной путь, если документ не прочитан) */
export function storeFormFromSummary(summary: StoreSummary): StoreFormState {
  return storeFormFromDocument(summary.id, {
    title: summary.title,
    kind: summary.kind,
    endpoint: summary.endpoint,
    namespace: summary.namespace,
    pathPrefix: summary.pathPrefix ?? '',
    auth: summary.auth,
    ca: summary.ca ?? '',
    ...(summary.file ? { file: summary.file } : {}),
  })
}

/** Состояние формы → документ `stores/<id>.yaml` (секрет сюда не попадает) */
export function buildStoreDocument(form: StoreFormState): StoreDocument {
  const username = form.username.trim()
  const document: StoreDocument = {
    schema: 1,
    title: form.title.trim(),
    kind: form.kind,
    endpoint: form.endpoint.trim(),
    namespace: form.namespace.trim(),
    auth:
      form.authMethod === 'anonymous'
        ? { method: 'anonymous' }
        : username === ''
          ? { method: 'credentials' }
          : { method: 'credentials', username },
  }
  const pathPrefix = form.pathPrefix.trim()
  if (pathPrefix !== '') document.pathPrefix = pathPrefix
  const ca = form.ca.trim()
  if (ca !== '') document.ca = ca
  if (form.kind === 'file') {
    document.file = {
      type: form.fileType,
      repository: form.repository.trim(),
    }
  }
  return document
}
