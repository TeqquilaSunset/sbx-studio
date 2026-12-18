// Модель формы хранилища (T-3.1.11, 11.5.1): состояние полей, преобразование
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
    namespace: '',
    pathPrefix: '',
    authMethod: 'credentials',
    username: '',
    secret: '',
    ca: '',
    fileType: 'nexus-raw',
    repository: '',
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
