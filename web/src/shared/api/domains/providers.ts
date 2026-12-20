// Домен провайдеров (FR-PRV-01/02/04): список провайдеров библиотеки,
// документ провайдера (чтение и сохранение с проверкой), активный провайдер
// песочницы и смена провайдера операцией `provider.switch`. Один интерфейс -
// две реализации: HTTP поверх типизированного клиента ядра и режим-заглушка
// с провайдерами в памяти.

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type {
  DocumentEnvelope,
  DocumentPutRequest,
  ErrorBody,
  Operation,
  ProviderModelView,
  ProviderModelsFetched,
  ProviderSwitchRequest,
  ProviderView,
  SandboxProvider,
} from '../contracts'
import {
  immediateMockOperation,
  type MockOperationRunner,
} from '../mock/mock-operation'
import type { paths } from '../schema'

export type {
  DocumentEnvelope,
  FetchedProviderModel,
  Operation,
  ProviderModelView,
  ProviderModelsFetched,
  ProviderSwitchRequest,
  ProviderView,
  SandboxProvider,
} from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface ProvidersApi {
  /** Список провайдеров библиотеки; без клиента sbx `keyPresent` - null */
  listProviders(): Promise<ProviderView[]>
  /** Документ провайдера с хешем; неизвестный - 404 provider.not_found */
  readProvider(name: string): Promise<DocumentEnvelope>
  /** Сохранить документ провайдера; проверка библиотеки при записи */
  saveProvider(
    name: string,
    document: object,
    baseHash?: string,
  ): Promise<DocumentEnvelope>
  /** Активный провайдер песочницы, провайдер образа и кандидаты */
  sandboxProvider(sandbox: string): Promise<SandboxProvider>
  /** Сменить провайдера песочницы; null - вернуть провайдера образа */
  switchProvider(sandbox: string, name: string | null): Promise<Operation>
  /**
   * Список моделей с сервера провайдера - запросом из работающей песочницы
   * (FR-PRV-03, T-3.8.6). `existing` перечисляет уже записанные идентификаторы:
   * загруженный список только предлагается к выбору, записи не затираются.
   */
  fetchModels(name: string, sandbox: string): Promise<ProviderModelsFetched>
}

export interface ProvidersHttpDeps {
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
export function createHttpProvidersApi({
  client,
  unwrap,
}: ProvidersHttpDeps): ProvidersApi {
  return {
    listProviders() {
      return unwrap<ProviderView[]>(() =>
        client.GET('/api/v1/providers', REQUEST_INIT),
      )
    },

    readProvider(name) {
      return unwrap<DocumentEnvelope>(() =>
        client.GET('/api/v1/providers/{name}', {
          ...REQUEST_INIT,
          params: { path: { name } },
        }),
      )
    },

    saveProvider(name, document, baseHash) {
      const body: DocumentPutRequest = {
        document: document as DocumentPutRequest['document'],
        ...(baseHash === undefined ? {} : { baseHash }),
      }
      return unwrap<DocumentEnvelope>(() =>
        client.PUT('/api/v1/providers/{name}', {
          ...REQUEST_INIT,
          params: { path: { name } },
          body,
        }),
      )
    },

    sandboxProvider(sandbox) {
      return unwrap<SandboxProvider>(() =>
        client.GET('/api/v1/sandboxes/{name}/provider', {
          ...REQUEST_INIT,
          params: { path: { name: sandbox } },
        }),
      )
    },

    switchProvider(sandbox, name) {
      const body: ProviderSwitchRequest = { name }
      return unwrap<Operation>(() =>
        client.POST('/api/v1/sandboxes/{name}/provider', {
          ...REQUEST_INIT,
          params: { path: { name: sandbox } },
          body,
        }),
      )
    },

    fetchModels(name, sandbox) {
      return unwrap<ProviderModelsFetched>(() =>
        client.POST('/api/v1/providers/{name}/models/fetch', {
          ...REQUEST_INIT,
          params: { path: { name } },
          body: { sandbox },
        }),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка (VITE_API_MODE=mock): провайдеры в памяти. В демо правки
// недоступны; редактируемая заглушка e2e сохраняет документы и проигрывает
// переключение шагами операции `provider.switch`.
// ---------------------------------------------------------------------------

type MockDocument = Record<string, unknown>

interface MockProviderRecord {
  document: MockDocument
  hash: string
  modifiedAt: string
  images: string[]
}

function hashOf(value: unknown): string {
  const text = JSON.stringify(value)
  let hash = 5381
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 33) ^ text.charCodeAt(i)
  }
  return `mock-${(hash >>> 0).toString(16).padStart(8, '0')}`
}

const cloneDocument = (document: MockDocument): MockDocument =>
  JSON.parse(JSON.stringify(document)) as MockDocument

function seedProviders(): Map<string, MockProviderRecord> {
  const at = new Date().toISOString()
  const records: Array<[string, MockDocument, string[]]> = [
    [
      'demo-cloud',
      {
        schema: 1,
        title: 'Демо-облако',
        endpoint: 'https://api.demo-cloud.test/v1',
        local: false,
        auth: {
          secret: { host: 'api.demo-cloud.test', env: 'DEMO_CLOUD_API_KEY' },
          header: null,
        },
        network: { groups: ['demo-cloud'], hostServices: [] },
        certificates: ['demo-ca'],
        models: [
          {
            id: 'demo-large',
            title: 'Демо-большая',
            context: 262144,
            output: 32768,
          },
          {
            id: 'demo-fast',
            title: 'Демо-быстрая',
            context: 131072,
            output: 16384,
          },
        ],
        defaultModel: 'demo-fast',
        agent: {
          opencode: {
            name: 'Демо-облако',
            npm: '@demo/opencode-provider',
          },
        },
      },
      ['demo-provider-cert'],
    ],
    [
      'demo-local',
      {
        schema: 1,
        title: 'Демо-локальный',
        endpoint: 'http://localhost:11434/v1',
        local: true,
        auth: null,
        network: { groups: [], hostServices: ['localhost:11434'] },
        certificates: [],
        models: [
          {
            id: 'demo-local-8b',
            title: 'Демо-локальная 8B',
            context: 32768,
            output: 8192,
          },
        ],
        defaultModel: 'demo-local-8b',
        agent: null,
      },
      [],
    ],
  ]
  const store = new Map<string, MockProviderRecord>()
  for (const [name, document, images] of records) {
    store.set(name, {
      document: cloneDocument(document),
      hash: hashOf(document),
      modifiedAt: at,
      images: [...images],
    })
  }
  return store
}

function noSbxError(): ApiError {
  return new ApiError(503, {
    code: 'system.no_sbx',
    params: {},
    technical: 'sbx client is unavailable',
    details: [],
    hints: [],
    output: '',
  })
}

function demoNoRecordError(): ApiError {
  return new ApiError(409, {
    code: 'sbx.demo_no_record',
    params: {},
    technical: 'mock: changing providers is unavailable in demo',
    details: [],
    hints: [],
    output: '',
  })
}

function providerError(
  status: number,
  code: string,
  params: Record<string, string>,
  technical: string,
): ApiError {
  return new ApiError(status, {
    code,
    params,
    technical,
    details: [],
    hints: [],
    output: '',
  })
}

function mockProviderNotFound(name: string): ApiError {
  return providerError(
    404,
    'provider.not_found',
    { value: name },
    `mock: provider ${name} is not in the library`,
  )
}

function stringField(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function documentModels(document: MockDocument): ProviderModelView[] {
  const raw = document.models
  if (!Array.isArray(raw)) return []
  const models: ProviderModelView[] = []
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue
    const model = item as Record<string, unknown>
    if (typeof model.id !== 'string' || model.id === '') continue
    models.push({
      id: model.id,
      title: typeof model.title === 'string' ? model.title : null,
      context: typeof model.context === 'number' ? model.context : null,
      output: typeof model.output === 'number' ? model.output : null,
    })
  }
  return models
}

function secretEnvOf(document: MockDocument): string | null {
  const auth = document.auth
  if (auth === null || typeof auth !== 'object') return null
  const secret = (auth as Record<string, unknown>).secret
  if (secret === null || typeof secret !== 'object') return null
  const env = (secret as Record<string, unknown>).env
  return typeof env === 'string' && env !== '' ? env : null
}

function viewOf(
  name: string,
  record: MockProviderRecord,
  noSbx: boolean,
): ProviderView {
  const document = record.document
  return {
    name,
    title: stringField(document.title),
    endpoint: stringField(document.endpoint),
    local: document.local === true,
    secretEnv: secretEnvOf(document),
    keyPresent: noSbx ? null : false,
    defaultModel:
      typeof document.defaultModel === 'string' && document.defaultModel !== ''
        ? document.defaultModel
        : null,
    models: documentModels(document),
    images: [...record.images],
    certificates: stringList(document.certificates),
  }
}

const PROVIDER_NAME_RE = /^[a-zA-Z0-9-]{2,41}$/
const HOST_SERVICE_RE =
  /^localhost:([1-9]\d{0,3}|[1-5]\d{4}|6[0-4]\d{3}|65[0-4]\d{2}|655[0-2]\d|6553[0-5])$/

interface MockIssue {
  key: string
  code: string
  params: Record<string, string | number>
}

const ALLOWED_PROVIDER_KEYS = new Set([
  'schema',
  'title',
  'endpoint',
  'local',
  'auth',
  'network',
  'certificates',
  'models',
  'defaultModel',
  'agent',
])

function validateProviderDocument(document: MockDocument): {
  normalized: MockDocument
  issues: MockIssue[]
} {
  const issues: MockIssue[] = []
  for (const key of Object.keys(document)) {
    if (!ALLOWED_PROVIDER_KEYS.has(key)) {
      issues.push({
        key,
        code: 'schema.unknown_field',
        params: { key },
      })
    }
  }
  const title = stringField(document.title).trim()
  if (title === '') {
    issues.push({
      key: 'title',
      code: 'schema.field_required',
      params: { key: 'title' },
    })
  } else if (title.length > 120) {
    issues.push({
      key: 'title',
      code: 'schema.field_invalid',
      params: {
        key: 'title',
        reason: 'string_too_long',
        message: 'title must be at most 120 characters',
      },
    })
  }
  const endpoint = stringField(document.endpoint).trim()
  if (endpoint === '') {
    issues.push({
      key: 'endpoint',
      code: 'schema.field_required',
      params: { key: 'endpoint' },
    })
  }
  const local = document.local === true

  let secret: { host: string | null; env: string | null } | null = null
  let header: string | null = null
  if (document.auth !== null && document.auth !== undefined) {
    if (typeof document.auth !== 'object') {
      issues.push({
        key: 'auth',
        code: 'schema.field_invalid',
        params: {
          key: 'auth',
          reason: 'model_type',
          message: 'auth must be an object',
        },
      })
    } else {
      const auth = document.auth as Record<string, unknown>
      if (typeof auth.header === 'string' && auth.header.trim() !== '') {
        header = auth.header.trim()
      }
      if (auth.secret !== null && auth.secret !== undefined) {
        if (typeof auth.secret !== 'object') {
          issues.push({
            key: 'auth.secret',
            code: 'schema.field_invalid',
            params: {
              key: 'auth.secret',
              reason: 'model_type',
              message: 'auth.secret must be an object',
            },
          })
        } else {
          const raw = auth.secret as Record<string, unknown>
          const host =
            typeof raw.host === 'string' && raw.host.trim() !== ''
              ? raw.host.trim()
              : null
          const env =
            typeof raw.env === 'string' && raw.env.trim() !== ''
              ? raw.env.trim()
              : null
          if (host !== null || env !== null) secret = { host, env }
        }
      }
    }
  }

  const groups: string[] = []
  const hostServices: string[] = []
  if (document.network !== null && document.network !== undefined) {
    if (typeof document.network !== 'object') {
      issues.push({
        key: 'network',
        code: 'schema.field_invalid',
        params: {
          key: 'network',
          reason: 'model_type',
          message: 'network must be an object',
        },
      })
    } else {
      const network = document.network as Record<string, unknown>
      groups.push(...stringList(network.groups))
      for (const [index, service] of stringList(
        network.hostServices,
      ).entries()) {
        if (HOST_SERVICE_RE.test(service)) {
          hostServices.push(service)
        } else {
          issues.push({
            key: `network.hostServices.${index}`,
            code: 'host.service_invalid',
            params: { value: service },
          })
        }
      }
    }
  }

  const certificates = stringList(document.certificates)

  const models: Array<{
    id: string
    title: string | null
    context: number | null
    output: number | null
  }> = []
  const seenIds = new Set<string>()
  if (document.models !== null && document.models !== undefined) {
    if (!Array.isArray(document.models)) {
      issues.push({
        key: 'models',
        code: 'schema.field_invalid',
        params: {
          key: 'models',
          reason: 'model_type',
          message: 'models must be a list',
        },
      })
    } else {
      for (const [index, item] of document.models.entries()) {
        if (item === null || typeof item !== 'object') {
          issues.push({
            key: `models.${index}`,
            code: 'schema.field_invalid',
            params: {
              key: `models.${index}`,
              reason: 'model_type',
              message: 'model must be an object',
            },
          })
          continue
        }
        const raw = item as Record<string, unknown>
        const id = typeof raw.id === 'string' ? raw.id.trim() : ''
        if (id === '') {
          issues.push({
            key: `models.${index}.id`,
            code: 'schema.field_required',
            params: { key: `models.${index}.id` },
          })
        } else if (seenIds.has(id)) {
          issues.push({
            key: `models.${index}.id`,
            code: 'model.duplicate',
            params: { value: id },
          })
        } else {
          seenIds.add(id)
        }
        const parseLimit = (field: 'context' | 'output'): number | null => {
          const value = raw[field]
          if (value === null || value === undefined) return null
          if (
            typeof value === 'number' &&
            Number.isInteger(value) &&
            value >= 1
          ) {
            return value
          }
          issues.push({
            key: `models.${index}.${field}`,
            code: 'schema.field_invalid',
            params: {
              key: `models.${index}.${field}`,
              reason: 'greater_than_equal',
              message: `${field} must be a positive integer`,
            },
          })
          return null
        }
        models.push({
          id,
          title:
            typeof raw.title === 'string' && raw.title.trim() !== ''
              ? raw.title.trim()
              : null,
          context: parseLimit('context'),
          output: parseLimit('output'),
        })
      }
    }
  }

  let defaultModel: string | null = null
  if (
    typeof document.defaultModel === 'string' &&
    document.defaultModel.trim() !== ''
  ) {
    defaultModel = document.defaultModel.trim()
    if (!models.some((model) => model.id === defaultModel)) {
      issues.push({
        key: 'defaultModel',
        code: 'provider.default_model_unknown',
        params: { value: defaultModel },
      })
    }
  }

  let agent: { opencode: { name: string | null; npm: string | null } } | null =
    null
  if (document.agent !== null && document.agent !== undefined) {
    if (typeof document.agent !== 'object') {
      issues.push({
        key: 'agent',
        code: 'schema.field_invalid',
        params: {
          key: 'agent',
          reason: 'model_type',
          message: 'agent must be an object',
        },
      })
    } else {
      const rawAgent = document.agent as Record<string, unknown>
      const opencode = rawAgent.opencode
      if (opencode !== null && opencode !== undefined) {
        if (typeof opencode !== 'object') {
          issues.push({
            key: 'agent.opencode',
            code: 'schema.field_invalid',
            params: {
              key: 'agent.opencode',
              reason: 'model_type',
              message: 'agent.opencode must be an object',
            },
          })
        } else {
          const raw = opencode as Record<string, unknown>
          const agentName =
            typeof raw.name === 'string' && raw.name.trim() !== ''
              ? raw.name.trim()
              : null
          const npm =
            typeof raw.npm === 'string' && raw.npm.trim() !== ''
              ? raw.npm.trim()
              : null
          if (agentName !== null || npm !== null) {
            agent = { opencode: { name: agentName, npm } }
          }
        }
      }
    }
  }

  const normalized: MockDocument = {
    schema: 1,
    title,
    endpoint,
    local,
    auth: { secret, header },
    network: { groups, hostServices },
    certificates,
    models,
    defaultModel,
    agent,
  }
  return { normalized, issues }
}

function validationFailedError(name: string, issues: MockIssue[]): ApiError {
  const file = `providers/${name}.yaml`
  const details = issues.map((issue) => ({
    file,
    key: issue.key,
    code: issue.code,
    params: issue.params,
  }))
  return new ApiError(400, {
    code: 'library.validation_failed',
    params: { file },
    technical: 'mock: provider validation failed',
    details,
    hints: [],
    output: '',
  })
}

export interface MockProvidersOptions {
  /** Ограниченный режим e2e: sbx не найден - маршруты песочницы отвечают 503 */
  noSbx?: boolean
  /** Редактируемая заглушка e2e: документы и переключение меняют память */
  interactive?: boolean
  /** Движок операций заглушки: шаги с задержкой и запись в хранилище */
  runOperation?: MockOperationRunner
}

/**
 * Модели «с сервера» в заглушке (контракт пакета 3.8): модели из документа
 * демо-провайдера плюс demo-model-a и demo-model-b; existing — записанные
 * идентификаторы провайдера, формат всегда openai.
 */
function demoFetchedModels(record: MockProviderRecord): ProviderModelsFetched {
  const existing = documentModels(record.document).map((model) => model.id)
  const fetched = [
    ...existing.map((id) => ({ id, ownedBy: null })),
    { id: 'demo-model-a', ownedBy: null },
    { id: 'demo-model-b', ownedBy: null },
  ]
  return {
    models: fetched,
    existing,
    format: 'openai',
    endpoint: stringField(record.document.endpoint),
  }
}

/** Домен провайдеров без ядра: демо-список, изменения недоступны */
export function createMockProvidersApi(
  options: MockProvidersOptions = {},
): ProvidersApi {
  const noSbx = options.noSbx ?? false
  const interactive = options.interactive === true && !noSbx
  const runOperation = options.runOperation ?? immediateMockOperation
  const store = seedProviders()
  const configBySandbox = new Map<string, string>()
  const sandboxEnv = new Map<string, Set<string>>([
    ['demo-provider-cert', new Set(['DEMO_CLOUD_API_KEY'])],
  ])
  const imageProviderOf = (sandbox: string): string | null =>
    sandbox === 'demo-provider-cert' ? 'demo-cloud' : null
  const candidates = () => [...store.keys()].sort()

  const fetchModels = async (
    name: string,
    sandbox: string,
  ): Promise<ProviderModelsFetched> => {
    void sandbox
    if (noSbx) throw noSbxError()
    const record = store.get(name)
    if (!record) throw mockProviderNotFound(name)
    return demoFetchedModels(record)
  }

  if (!interactive) {
    return {
      async listProviders() {
        return candidates().map((name) =>
          viewOf(name, store.get(name) as MockProviderRecord, noSbx),
        )
      },

      async readProvider(name) {
        const record = store.get(name)
        if (!record) throw mockProviderNotFound(name)
        return {
          document: cloneDocument(record.document),
          hash: record.hash,
          modifiedAt: record.modifiedAt,
        }
      },

      async saveProvider() {
        throw demoNoRecordError()
      },

      async sandboxProvider(sandbox) {
        if (noSbx) throw noSbxError()
        return {
          current: null,
          image: imageProviderOf(sandbox),
          keyEnv:
            imageProviderOf(sandbox) === 'demo-cloud'
              ? 'DEMO_CLOUD_API_KEY'
              : null,
          candidates: candidates(),
          agentSupported: true,
          configBroken: false,
        }
      },

      async switchProvider() {
        if (noSbx) throw noSbxError()
        throw demoNoRecordError()
      },

      fetchModels,
    }
  }

  const errorBody = (
    code: string,
    params: Record<string, string>,
    technical: string,
    hints: string[] = [],
  ): ErrorBody => ({
    code,
    params,
    technical,
    details: [],
    hints,
    output: '',
  })

  type StepDetail = Record<string, string | number | boolean | null>

  const stepList = (
    entries: Array<{
      id: string
      status?: 'succeeded' | 'skipped'
      detail?: StepDetail
    }>,
  ) =>
    entries.map((entry) => ({
      id: entry.id,
      title: `step.provider.${entry.id}`,
      ...(entry.status === undefined ? {} : { status: entry.status }),
      ...(entry.detail === undefined ? {} : { detail: entry.detail }),
    }))

  return {
    async listProviders() {
      return candidates().map((name) =>
        viewOf(name, store.get(name) as MockProviderRecord, noSbx),
      )
    },

    async readProvider(name) {
      const record = store.get(name)
      if (!record) throw mockProviderNotFound(name)
      return {
        document: cloneDocument(record.document),
        hash: record.hash,
        modifiedAt: record.modifiedAt,
      }
    },

    async saveProvider(name, document, baseHash) {
      if (!PROVIDER_NAME_RE.test(name)) {
        throw providerError(
          400,
          'provider.name_invalid',
          { name },
          'mock: provider name is invalid',
        )
      }
      const existing = store.get(name)
      if (existing && baseHash !== existing.hash) {
        throw providerError(
          409,
          'library.file_changed',
          { file: `providers/${name}.yaml` },
          'mock: base hash mismatch',
        )
      }
      const raw =
        document !== null && typeof document === 'object'
          ? (document as MockDocument)
          : {}
      const { normalized, issues } = validateProviderDocument(raw)
      if (issues.length > 0) throw validationFailedError(name, issues)
      const record: MockProviderRecord = {
        document: normalized,
        hash: hashOf(normalized),
        modifiedAt: new Date().toISOString(),
        images: existing?.images ?? [],
      }
      store.set(name, record)
      return {
        document: cloneDocument(record.document),
        hash: record.hash,
        modifiedAt: record.modifiedAt,
      }
    },

    async sandboxProvider(sandbox) {
      if (noSbx) throw noSbxError()
      const current = configBySandbox.get(sandbox) ?? null
      const image = imageProviderOf(sandbox)
      const activeName = current ?? image
      const activeRecord = activeName ? store.get(activeName) : undefined
      return {
        current,
        image,
        keyEnv: activeRecord ? secretEnvOf(activeRecord.document) : null,
        candidates: candidates(),
        agentSupported: sandbox !== 'dotnet10' && sandbox !== 'sbx-kit-builder',
        configBroken: false,
      }
    },

    async switchProvider(sandbox, name) {
      if (noSbx) throw noSbxError()
      const title = {
        code: 'op.provider.switch',
        params: { name: name ?? '', sandbox },
      }
      const base = {
        type: 'provider.switch',
        title,
        object: sandbox,
        queueClass: `sandbox:${sandbox}`,
      }
      const current = configBySandbox.get(sandbox) ?? null
      const image = imageProviderOf(sandbox)
      const targetName = name ?? image
      const targetRecord = targetName ? store.get(targetName) : undefined
      const configExists = current !== null

      if (name !== null && !targetRecord) {
        return runOperation({
          ...base,
          steps: stepList([
            {
              id: 'check',
              status: 'succeeded',
              detail: { changed: true, current },
            },
            { id: 'rules', status: 'skipped' },
            { id: 'key', status: 'skipped' },
            { id: 'config', status: 'skipped' },
            { id: 'verify', status: 'skipped' },
          ]),
          failure: {
            stepId: 'check',
            error: errorBody(
              'provider.not_found',
              { value: name },
              `mock: provider ${name} is not in the library`,
            ),
          },
        })
      }

      const same =
        name === null
          ? image === null
            ? !configExists
            : configExists && current === image
          : configExists && current === name
      if (same) {
        return runOperation({
          ...base,
          steps: stepList([
            {
              id: 'check',
              status: 'succeeded',
              detail: { changed: false, current },
            },
            { id: 'rules', status: 'skipped' },
            { id: 'key', status: 'skipped' },
            { id: 'config', status: 'skipped' },
            { id: 'verify', status: 'skipped' },
          ]),
        })
      }

      const targetEnv = targetRecord ? secretEnvOf(targetRecord.document) : null
      const hasEnv =
        targetEnv !== null && sandboxEnv.get(sandbox)?.has(targetEnv) === true
      const network = targetRecord?.document.network as
        Record<string, unknown> | undefined
      const networkCount =
        stringList(network?.groups).length +
        stringList(network?.hostServices).length

      if (targetEnv !== null && !hasEnv) {
        return runOperation({
          ...base,
          steps: stepList([
            {
              id: 'check',
              status: 'succeeded',
              detail: { changed: true, current },
            },
            {
              id: 'rules',
              status: networkCount > 0 ? 'succeeded' : 'skipped',
              detail: { added: 0, total: networkCount },
            },
            {
              id: 'key',
              status: 'succeeded',
              detail: { provider: targetName ?? '', env: targetEnv },
            },
            { id: 'config', status: 'skipped' },
            { id: 'verify', status: 'skipped' },
          ]),
          failure: {
            stepId: 'key',
            error: errorBody(
              'provider.key_missing',
              { provider: targetName ?? '', env: targetEnv },
              `mock: sandbox ${sandbox} has no variable ${targetEnv}`,
              ['provider.hint.recreate_sandbox'],
            ),
          },
        })
      }

      const modelCount = targetRecord
        ? documentModels(targetRecord.document).length
        : 0
      const hasDefault =
        targetRecord !== undefined &&
        typeof targetRecord.document.defaultModel === 'string' &&
        targetRecord.document.defaultModel !== ''
      const verify: { status: 'skipped' | 'succeeded'; detail: StepDetail } =
        targetName === null || targetRecord === undefined
          ? {
              status: 'skipped',
              detail: { reason: 'no_provider' },
            }
          : modelCount === 0 && !hasDefault
            ? { status: 'skipped', detail: { reason: 'no_models' } }
            : {
                status: 'succeeded',
                detail: { provider: targetName },
              }

      if (name === null) {
        configBySandbox.delete(sandbox)
      } else {
        configBySandbox.set(sandbox, name)
      }
      return runOperation({
        ...base,
        steps: stepList([
          {
            id: 'check',
            status: 'succeeded',
            detail: { changed: true, current },
          },
          {
            id: 'rules',
            status: networkCount > 0 ? 'succeeded' : 'skipped',
            detail: { added: 0, total: networkCount },
          },
          {
            id: 'key',
            status: targetEnv === null ? 'skipped' : 'succeeded',
          },
          {
            id: 'config',
            status: 'succeeded',
            detail:
              targetRecord === undefined
                ? { removed: true }
                : { provider: targetName ?? '' },
          },
          { id: 'verify', ...verify },
        ]),
      })
    },

    fetchModels,
  }
}
