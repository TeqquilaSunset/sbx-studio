// Домен хранилищ образов (T-3.1.1, T-3.1.11, FR-REG-01…04): список
// подключений, документ `stores/<id>.yaml`, сохранение с хешем основы и
// необязательным ключом реестра, удаление подключения и проверка соединения
// операцией `store.check`. Один интерфейс — две реализации: HTTP поверх
// типизированного клиента ядра и режим-заглушка с демо-хранилищами в памяти.

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type {
  DocumentEnvelope,
  Operation,
  StoreAuthMethod,
  StoreDocument,
  StoreFileType,
  StoreKind,
  StorePutRequest,
  StoreSummary,
} from '../contracts'
import {
  immediateMockOperation,
  type MockOperationRunner,
  type MockOperationSpec,
  type MockOperationStepSpec,
} from '../mock/mock-operation'
import type { paths } from '../schema'

export type {
  DocumentEnvelope,
  Operation,
  StoreAuth,
  StoreAuthMethod,
  StoreDocument,
  StoreFile,
  StoreFileType,
  StoreKind,
  StorePutRequest,
  StoreSummary,
} from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface StoresApi {
  /** Список подключений текущей библиотеки (GET /stores) */
  listStores(): Promise<StoreSummary[]>
  /** Документ хранилища с хешем; неизвестный — 404 store.not_found */
  getStore(id: string): Promise<DocumentEnvelope>
  /** Сохранить документ; secret — только значение ключа, не в файл */
  saveStore(
    id: string,
    document: object,
    baseHash?: string,
    secret?: string,
  ): Promise<DocumentEnvelope>
  /** Удалить подключение; файлы в самом хранилище не трогаются */
  deleteStore(id: string): Promise<void>
  /** Проверить соединение по шагам: 202 и операция `store.check` */
  checkStore(id: string): Promise<Operation>
}

export interface StoresHttpDeps {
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

type RawCall = (
  path: string,
  init?: {
    credentials?: RequestCredentials
    body?: unknown
    params?: {
      path?: Record<string, string>
      query?: Record<string, unknown>
    }
  },
) => Promise<{ data?: unknown; error?: unknown; response: Response }>

/** HTTP-реализация домена поверх типизированного клиента ядра */
export function createHttpStoresApi({
  client,
  unwrap,
}: StoresHttpDeps): StoresApi {
  // Маршрут проверки соединения появится в сгенерированной схеме позже
  // (10.38): до этого клиент openapi-fetch вызывается с ослабленной
  // типизацией пути; после регенерации обёртка уходит.
  const post = client.POST as unknown as RawCall

  return {
    listStores() {
      return unwrap<StoreSummary[]>(() =>
        client.GET('/api/v1/stores', REQUEST_INIT),
      )
    },

    getStore(id) {
      return unwrap<DocumentEnvelope>(() =>
        client.GET('/api/v1/stores/{store_id}', {
          ...REQUEST_INIT,
          params: { path: { store_id: id } },
        }),
      )
    },

    saveStore(id, document, baseHash, secret) {
      const body: StorePutRequest = {
        document: document as StorePutRequest['document'],
        ...(baseHash === undefined ? {} : { baseHash }),
        ...(secret === undefined ? {} : { secret }),
      }
      return unwrap<DocumentEnvelope>(() =>
        client.PUT('/api/v1/stores/{store_id}', {
          ...REQUEST_INIT,
          params: { path: { store_id: id } },
          body,
        }),
      )
    },

    async deleteStore(id) {
      await unwrap<null>(() =>
        client.DELETE('/api/v1/stores/{store_id}', {
          ...REQUEST_INIT,
          params: { path: { store_id: id } },
        }),
      )
    },

    checkStore(id) {
      return unwrap<Operation>(() =>
        post('/api/v1/stores/{store_id}/check', {
          ...REQUEST_INIT,
          params: { path: { store_id: id } },
        }),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка (VITE_API_MODE=mock): демо-хранилища в памяти. В демо
// список, документ и проверка доступны, а изменение и удаление недоступны
// (`sbx.demo_no_record`); редактируемая заглушка e2e меняет состояние в памяти.
// ---------------------------------------------------------------------------

interface MockStoreRecord {
  summary: StoreSummary
  document: StoreDocument
  modifiedAt: string
}

const STORE_NAME_RE = /^[a-zA-Z0-9-]{2,41}$/

const FILE_TYPES: readonly StoreFileType[] = [
  'nexus-raw',
  's3',
  'webdav',
  'http',
  'github-release',
]

const KINDS: readonly StoreKind[] = ['oci', 'file']

const AUTH_METHODS: readonly StoreAuthMethod[] = ['credentials', 'anonymous']

function hashOf(value: unknown): string {
  const text = JSON.stringify(value)
  let hash = 5381
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 33) ^ text.charCodeAt(i)
  }
  return `mock-${(hash >>> 0).toString(16).padStart(8, '0')}`
}

const cloneDocument = (document: StoreDocument): StoreDocument =>
  JSON.parse(JSON.stringify(document)) as StoreDocument

const cloneSummary = (summary: StoreSummary): StoreSummary => ({
  ...summary,
  auth: { ...summary.auth },
  ...(summary.file ? { file: { ...summary.file } } : {}),
})

function seedStores(): MockStoreRecord[] {
  const at = '2026-12-16T10:00:00.000Z'
  const nexusDocument: StoreDocument = {
    schema: 1,
    title: 'Корпоративный Nexus',
    kind: 'oci',
    endpoint: 'nexus.corp.local:8443',
    namespace: 'sbx',
    auth: { method: 'credentials', username: 'sbx-deploy' },
  }
  const backupDocument: StoreDocument = {
    schema: 1,
    title: 'Резервные тары',
    kind: 'file',
    endpoint: 'https://nexus.corp.local',
    namespace: 'sbx',
    auth: { method: 'anonymous' },
    file: { type: 'nexus-raw', repository: 'sbx-images' },
  }
  return [
    {
      document: cloneDocument(nexusDocument),
      summary: {
        id: 'corp-nexus',
        title: nexusDocument.title,
        kind: nexusDocument.kind,
        endpoint: nexusDocument.endpoint,
        namespace: nexusDocument.namespace,
        auth: { ...nexusDocument.auth },
        baseHash: hashOf(nexusDocument),
        pathPrefix: null,
        ca: null,
        file: null,
        publicationCount: 3,
        credentialPresent: true,
      },
      modifiedAt: at,
    },
    {
      document: cloneDocument(backupDocument),
      summary: {
        id: 'backup-tars',
        title: backupDocument.title,
        kind: backupDocument.kind,
        endpoint: backupDocument.endpoint,
        namespace: backupDocument.namespace,
        auth: { ...backupDocument.auth },
        baseHash: hashOf(backupDocument),
        pathPrefix: null,
        ca: null,
        file: { ...backupDocument.file! },
        publicationCount: 6,
        credentialPresent: false,
      },
      modifiedAt: at,
    },
  ]
}

function storeError(
  status: number,
  code: string,
  params: Record<string, string>,
  technical: string,
  hints: string[] = [],
): ApiError {
  return new ApiError(status, {
    code,
    params,
    technical,
    details: [],
    hints,
    output: '',
  })
}

function demoNoRecordError(): ApiError {
  return storeError(
    409,
    'sbx.demo_no_record',
    {},
    'mock: changing stores is unavailable in demo',
  )
}

function storeNotFoundError(id: string): ApiError {
  return storeError(
    404,
    'store.not_found',
    { value: id },
    `mock: store ${id} is not in the library`,
  )
}

function fileChangedError(id: string, baseHash: string | null): ApiError {
  const file = `stores/${id}.yaml`
  return storeError(
    409,
    'library.file_changed',
    { file },
    `mock: base hash mismatch for ${file}: client ${baseHash ?? 'null'}`,
  )
}

function secretInvalidError(): ApiError {
  return storeError(
    400,
    'store.secret_invalid',
    {},
    'mock: registry secret must be non-empty and is not used for anonymous sign-in',
  )
}

function invalidNameError(id: string): ApiError {
  return storeError(
    400,
    'store.name_invalid',
    { name: id },
    `mock: invalid store name: ${id}`,
  )
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function normalizeDocument(
  document: Record<string, unknown>,
  id: string,
): StoreDocument {
  const rawKind = stringValue(document.kind)
  const kind: StoreKind = KINDS.includes(rawKind as StoreKind)
    ? (rawKind as StoreKind)
    : 'oci'
  const rawAuth = document.auth
  const authRecord =
    rawAuth !== null && typeof rawAuth === 'object'
      ? (rawAuth as Record<string, unknown>)
      : {}
  const rawMethod = stringValue(authRecord.method)
  const method: StoreAuthMethod = AUTH_METHODS.includes(
    rawMethod as StoreAuthMethod,
  )
    ? (rawMethod as StoreAuthMethod)
    : 'credentials'
  const username = stringValue(authRecord.username).trim()
  const result: StoreDocument = {
    schema: 1,
    title: stringValue(document.title).trim(),
    kind,
    endpoint: stringValue(document.endpoint).trim(),
    namespace: stringValue(document.namespace).trim(),
    auth:
      method === 'anonymous'
        ? { method }
        : username === ''
          ? { method }
          : { method, username },
  }
  const pathPrefix = stringValue(document.pathPrefix).trim()
  if (pathPrefix !== '') result.pathPrefix = pathPrefix
  const ca = stringValue(document.ca).trim()
  if (ca !== '') result.ca = ca
  if (kind === 'file') {
    const rawFile = document.file
    const fileRecord =
      rawFile !== null && typeof rawFile === 'object'
        ? (rawFile as Record<string, unknown>)
        : {}
    const rawType = stringValue(fileRecord.type)
    const type: StoreFileType = FILE_TYPES.includes(rawType as StoreFileType)
      ? (rawType as StoreFileType)
      : 'nexus-raw'
    result.file = {
      type,
      repository: stringValue(fileRecord.repository).trim() || `sbx-${id}`,
    }
  }
  return result
}

function endpointHost(store: StoreSummary): string {
  if (store.kind === 'file') {
    try {
      return new URL(store.endpoint).host
    } catch {
      return store.endpoint
    }
  }
  return store.endpoint.replace(/:\d+$/, '')
}

function checkStep(
  id: 'dns' | 'tls' | 'auth' | 'catalog',
  status: 'succeeded' | 'skipped',
  code: string,
  params: Record<string, string> = {},
  hint?: string,
): MockOperationStepSpec {
  return {
    id,
    title: `step.store.check.${id}`,
    status,
    detail: {
      code,
      ...(Object.keys(params).length > 0 ? { params } : {}),
      ...(hint !== undefined ? { hint } : {}),
    },
  }
}

function checkSpec(store: StoreSummary): MockOperationSpec {
  const host = endpointHost(store)
  const isHttp =
    store.kind === 'file' && store.endpoint.toLowerCase().startsWith('http://')
  const anonymous = store.auth.method === 'anonymous'
  const steps: MockOperationStepSpec[] = [
    checkStep('dns', 'succeeded', 'store.check.dns.ok', { host }),
    isHttp
      ? checkStep('tls', 'skipped', 'store.check.tls.not_required')
      : checkStep('tls', 'succeeded', 'store.check.tls.ok'),
    checkStep(
      'auth',
      'succeeded',
      anonymous ? 'store.check.auth.anonymous' : 'store.check.auth.ok',
    ),
    checkStep('catalog', 'succeeded', 'store.check.catalog.ok'),
  ]
  return {
    type: 'store.check',
    title: { code: 'op.store.check', params: {} },
    object: store.id,
    queueClass: `store:${store.id}`,
    steps,
  }
}

export interface MockStoresOptions {
  /** Редактируемая заглушка e2e: правка, создание и удаление в памяти */
  interactive?: boolean
  /** Движок операций заглушки: шаги проверки с задержкой и записью в кэш */
  runOperation?: MockOperationRunner
  /** Свой набор хранилищ для тестов и сценариев */
  stores?: readonly StoreSummary[]
}

/** Домен хранилищ без ядра: демо-хранилища, изменения в демо недоступны */
export function createMockStoresApi(
  options: MockStoresOptions = {},
): StoresApi {
  const interactive = options.interactive === true
  const runOperation = options.runOperation ?? immediateMockOperation
  const state: MockStoreRecord[] = options.stores
    ? options.stores.map((summary) => ({
        summary: cloneSummary(summary),
        document: normalizeDocument(
          {
            schema: 1,
            title: summary.title,
            kind: summary.kind,
            endpoint: summary.endpoint,
            namespace: summary.namespace,
            ...(summary.pathPrefix ? { pathPrefix: summary.pathPrefix } : {}),
            auth: summary.auth,
            ...(summary.ca ? { ca: summary.ca } : {}),
            ...(summary.file ? { file: summary.file } : {}),
          },
          summary.id,
        ),
        modifiedAt: '2026-12-16T10:00:00.000Z',
      }))
    : seedStores()

  const find = (id: string): MockStoreRecord | undefined =>
    state.find((record) => record.summary.id === id)

  return {
    async listStores() {
      return state.map((record) => cloneSummary(record.summary))
    },

    async getStore(id) {
      const record = find(id)
      if (!record) throw storeNotFoundError(id)
      return {
        document: cloneDocument(record.document) as unknown as Record<
          string,
          unknown
        >,
        hash: record.summary.baseHash,
        modifiedAt: record.modifiedAt,
      }
    },

    async saveStore(id, document, baseHash, secret) {
      if (!interactive) throw demoNoRecordError()
      if (!STORE_NAME_RE.test(id)) throw invalidNameError(id)
      const normalized = normalizeDocument(
        document as Record<string, unknown>,
        id,
      )
      if (
        secret !== undefined &&
        (secret.trim() === '' || normalized.auth.method === 'anonymous')
      ) {
        throw secretInvalidError()
      }
      const existing = find(id)
      if (existing && baseHash !== existing.summary.baseHash) {
        throw fileChangedError(id, baseHash ?? null)
      }
      const hash = hashOf(normalized)
      const at = new Date().toISOString()
      const credentialPresent =
        normalized.auth.method === 'anonymous'
          ? false
          : secret !== undefined
            ? true
            : (existing?.summary.credentialPresent ?? false)
      const summary: StoreSummary = {
        id,
        title: normalized.title,
        kind: normalized.kind,
        endpoint: normalized.endpoint,
        namespace: normalized.namespace,
        auth: { ...normalized.auth },
        baseHash: hash,
        pathPrefix: normalized.pathPrefix ?? null,
        ca: normalized.ca ?? null,
        file: normalized.file ? { ...normalized.file } : null,
        publicationCount: existing?.summary.publicationCount ?? 0,
        credentialPresent,
      }
      if (existing) {
        existing.document = normalized
        existing.summary = summary
        existing.modifiedAt = at
      } else {
        state.push({ document: normalized, summary, modifiedAt: at })
      }
      return {
        document: cloneDocument(normalized) as unknown as Record<
          string,
          unknown
        >,
        hash,
        modifiedAt: at,
      }
    },

    async deleteStore(id) {
      if (!interactive) throw demoNoRecordError()
      const index = state.findIndex((record) => record.summary.id === id)
      if (index === -1) throw storeNotFoundError(id)
      state.splice(index, 1)
    },

    async checkStore(id) {
      const record = find(id)
      if (!record) throw storeNotFoundError(id)
      return runOperation(checkSpec(record.summary))
    },
  }
}
