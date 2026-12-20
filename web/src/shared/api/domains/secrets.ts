// Домен ключей (пакет 2.7, FR-SEC-01/02/04; пакет 3.8, FR-SEC-05…08): список,
// создание/обновление пользовательского ключа с выбором источника, удаление и
// проверка ключа запросом из песочницы, сервисные ключи и OAuth, обнаружение
// ключей в окружении хоста, пакетная настройка из файла. Один интерфейс — две
// реализации: HTTP поверх типизированного клиента ядра и режим-заглушка.

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type {
  BuiltInServicesView,
  CustomSecretView,
  EnvKeyCandidates,
  KeyCheckBody,
  Operation,
  SecretImportBody,
  SecretImportEntry,
  SecretImportEnvBody,
  SecretImportPreview,
  SecretRemoveRequest,
  SecretSetInput,
  SecretSource,
  SecretsView,
  ServiceOauthBody,
  ServiceSecretInput,
} from '../contracts'
import type { paths } from '../schema'
import {
  immediateMockOperation,
  type MockOperationRunner,
} from '../mock/mock-operation'

export type {
  BuiltInServiceView,
  BuiltInServicesView,
  CustomSecretView,
  EnvKeyCandidate,
  EnvKeyCandidates,
  KeyCheckBody,
  Operation,
  SecretImportBody,
  SecretImportEnvBody,
  SecretImportEnvItem,
  SecretImportEntry,
  SecretImportPreview,
  SecretRemoveRequest,
  SecretSetInput,
  SecretsView,
  ServiceOauthBody,
  ServiceSecretBody,
  ServiceSecretInput,
  ServiceSecretView,
} from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface SecretsApi {
  /** Список ключей; `sandbox` фильтрует по области песочницы (FR-SEC-01) */
  listSecrets(sandbox?: string): Promise<SecretsView>
  /**
   * Создать или обновить пользовательский ключ операцией `secret.set`;
   * источник — в теле запроса, значение (только для source=value) —
   * отдельным аргументом и только в теле запроса.
   */
  setSecret(request: SecretSetInput, value?: string): Promise<Operation>
  /** Удалить пользовательский ключ операцией `secret.remove` (FR-SEC-04) */
  removeSecret(request: SecretRemoveRequest): Promise<Operation>
  /**
   * Проверка ключа запросом из работающей песочницы (FR-SEC-05, T-3.8.1):
   * операция `secret.check` с шагами check → request → verdict; вердикт —
   * данные шага `verdict`, а не ошибка. В теле — ровно одно поле.
   */
  checkKey(sandbox: string, body: KeyCheckBody): Promise<Operation>
  /**
   * Сервисный ключ встроенного сервиса операцией `secret.set` (FR-SEC-07);
   * `force` разрешает заменить записанный ключ, иначе — 409 service_exists.
   */
  setServiceSecret(
    request: ServiceSecretInput,
    value?: string,
  ): Promise<Operation>
  /** Вход OAuth сервисного ключа операцией `secret.oauth` (только openai) */
  startServiceOauth(request: ServiceOauthBody): Promise<Operation>
  /** Каталог встроенных сервисов: OAuth, проверка, записан ли ключ (FR-SEC-07) */
  listServices(): Promise<BuiltInServicesView>
  /** Переменные окружения хоста, похожие на ключи, без значений (FR-SEC-08) */
  listEnvCandidates(): Promise<EnvKeyCandidates>
  /** Предпросмотр пакетной настройки из файла без значений (FR-SEC-06) */
  previewImport(content: string): Promise<SecretImportPreview>
  /** Пакетная настройка из файла операцией `secret.import` (FR-SEC-06) */
  importFromFile(request: SecretImportBody): Promise<Operation>
  /** Импорт выбранных переменных окружения операцией `secret.import` (FR-SEC-08) */
  importFromEnv(request: SecretImportEnvBody): Promise<Operation>
}

export interface SecretsHttpDeps {
  client: Client<paths>
  unwrap: <T>(
    call: () => Promise<{
      data?: unknown
      error?: unknown
      response: Response
    }>,
  ) => Promise<T>
}

/** HTTP-реализация домена: адреса и разбор ошибок — общие из client.ts */
export function createHttpSecretsApi({
  client,
  unwrap,
}: SecretsHttpDeps): SecretsApi {
  return {
    listSecrets(sandbox) {
      return unwrap<SecretsView>(() =>
        client.GET('/api/v1/secrets', {
          params: {
            query: sandbox === undefined || sandbox === '' ? {} : { sandbox },
          },
        }),
      )
    },

    setSecret(request, value) {
      // Без источника — значение, как в версии 0.1 (умолчание контракта).
      return unwrap<Operation>(() =>
        client.POST('/api/v1/secrets', {
          body: {
            ...request,
            source: request.source ?? 'value',
            ...(value !== undefined ? { value } : {}),
          },
        }),
      )
    },

    removeSecret(request) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/secrets/remove', { body: request }),
      )
    },

    checkKey(sandbox, body) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/sandboxes/{sandbox}/key-check', {
          params: { path: { sandbox } },
          body,
        }),
      )
    },

    setServiceSecret(request, value) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/secrets/service', {
          body: {
            ...request,
            source: request.source ?? 'value',
            ...(value !== undefined ? { value } : {}),
          },
        }),
      )
    },

    startServiceOauth(request) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/secrets/service/oauth', { body: request }),
      )
    },

    listServices() {
      return unwrap<BuiltInServicesView>(() =>
        client.GET('/api/v1/secrets/services', {}),
      )
    },

    listEnvCandidates() {
      return unwrap<EnvKeyCandidates>(() =>
        client.GET('/api/v1/secrets/env-candidates', {}),
      )
    },

    previewImport(content) {
      return unwrap<SecretImportPreview>(() =>
        client.POST('/api/v1/secrets/import/preview', { body: { content } }),
      )
    },

    importFromFile(request) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/secrets/import', { body: request }),
      )
    },

    importFromEnv(request) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/secrets/import/env', { body: request }),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка без ядра: запись secret-ls.json (один сервисный ключ)
// ---------------------------------------------------------------------------

const MOCK_SECRETS: SecretsView = {
  service: [
    {
      scope: 'global',
      type: 'service',
      name: 'sbxstudio-probe-ch03',
      maskedValue: '(stored)',
    },
  ],
  custom: [],
  shadowedServices: [],
  envOnlyCount: 0,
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
    technical: 'mock: changing secrets is unavailable in demo',
    details: [],
    hints: [],
    output: '',
  })
}

/** Ошибка маршрута по коду контракта (400/409 до подачи операции) */
function codeError(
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

const cloneSecrets = (view: SecretsView): SecretsView => ({
  service: view.service.map((item) => ({ ...item })),
  custom: view.custom.map((item) => ({
    ...item,
    targets: [...item.targets],
  })),
  shadowedServices: [...view.shadowedServices],
  envOnlyCount: view.envOnlyCount,
})

export interface MockSecretsOptions {
  /** Ограниченный режим e2e: sbx не найден — маршруты отвечают 503 */
  noSbx?: boolean
  /** Редактируемая заглушка e2e: ключи и операции меняют состояние в памяти */
  interactive?: boolean
  /** Движок операций заглушки: шаги с задержкой и запись в хранилище */
  runOperation?: MockOperationRunner
}

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const MOCK_CUSTOM_MASK = '••••••••'

// --- каталог встроенных сервисов: имена и возможности из справки
// sbx secret set 0.57.0 (core/sbx_studio/sbx/service_catalog.py) ---
const MOCK_SERVICES: Array<{
  name: string
  oauth: boolean
  checkable: boolean
}> = [
  { name: 'anthropic', oauth: false, checkable: true },
  { name: 'copilot', oauth: false, checkable: true },
  { name: 'cursor', oauth: false, checkable: true },
  { name: 'devin', oauth: false, checkable: false },
  { name: 'droid', oauth: false, checkable: false },
  { name: 'github', oauth: false, checkable: true },
  { name: 'google', oauth: false, checkable: true },
  { name: 'groq', oauth: false, checkable: true },
  { name: 'mistral', oauth: false, checkable: true },
  { name: 'nebius', oauth: false, checkable: true },
  { name: 'openai', oauth: true, checkable: true },
  { name: 'openrouter', oauth: false, checkable: true },
  { name: 'xai', oauth: false, checkable: true },
]

// --- демо-записи окружения хоста: несколько имён из каталога; в настоящем
// ядре это окружение процесса ядра, в заглушке — фиксированный перечень ---
const MOCK_ENV_CANDIDATES: Array<{ env: string; service: string }> = [
  { env: 'ANTHROPIC_API_KEY', service: 'anthropic' },
  { env: 'CURSOR_API_KEY', service: 'cursor' },
  { env: 'GITHUB_TOKEN', service: 'github' },
  { env: 'OPENAI_API_KEY', service: 'openai' },
]

/** Синтетическая ссылка входа OAuth для заглушки (деталь шага start) */
const MOCK_OAUTH_URL = 'https://auth.example.test/mock-login?ticket=demo'

/** Предел файла пакетной настройки — как в ядре (IMPORT_MAX_BYTES) */
const MOCK_IMPORT_MAX_BYTES = 64 * 1024

const findMockService = (
  name: string,
): { name: string; oauth: boolean; checkable: boolean } | undefined =>
  MOCK_SERVICES.find((service) => service.name === name)

const isGlobalScopeValue = (scope: string): boolean =>
  scope === '' || scope === 'global'

/** Одинаковый набор хостов без учёта порядка (статус update в предпросмотре) */
const sameHostSet = (a: string[], b: string[]): boolean =>
  [...a].sort().join('\n') === [...b].sort().join('\n')

/**
 * Какого поля источника не хватает: value — само значение, env — имя
 * переменной, command — команда, ref — ссылка. null — источник полный.
 */
function sourceMissingField(
  request: {
    source?: SecretSource
    sourceName?: string | null
    sourceCommand?: string | null
    sourceRef?: string | null
  },
  value: string | undefined,
): string | null {
  switch (request.source ?? 'value') {
    case 'value':
      return value === undefined || value === '' ? 'value' : null
    case 'env':
      return request.sourceName != null && request.sourceName !== ''
        ? null
        : 'sourceName'
    case 'command':
      return request.sourceCommand != null && request.sourceCommand !== ''
        ? null
        : 'sourceCommand'
    case 'ref':
      return request.sourceRef != null && request.sourceRef !== ''
        ? null
        : 'sourceRef'
  }
}

/** Хост не проходит проверку: пустой, с пробелом, со схемой или с путём */
function badImportHost(host: string): boolean {
  return (
    host === '' || /\s/.test(host) || host.includes('://') || host.includes('/')
  )
}

/** Запись предпросмотра, не разобравшаяся или не прошедшая проверку */
function invalidImportEntry(
  lineNumber: number,
  problem: 'secret.import_invalid' | 'secret.invalid_spec',
): SecretImportEntry {
  return {
    index: lineNumber,
    line: lineNumber,
    hosts: [],
    env: '',
    status: 'invalid',
    problem,
  }
}

/**
 * Разбор строки пакетной настройки `ХОСТЫ ИМЯ=ЗНАЧЕНИЕ` — тот же формат, что
 * в ядре: хосты через запятую без пробелов, затем пробел, ИМЯ=ЗНАЧЕНИЕ
 * (значение может содержать «=» и пробелы). Значение отбрасывается сразу:
 * в предпросмотре и ответе значений нет.
 */
function parseImportEntry(
  raw: string,
  lineNumber: number,
  existing: CustomSecretView[],
): SecretImportEntry {
  const firstSpace = raw.indexOf(' ')
  if (firstSpace === -1) {
    return invalidImportEntry(lineNumber, 'secret.import_invalid')
  }
  const hostsPart = raw.slice(0, firstSpace)
  const rest = raw.slice(firstSpace + 1)
  const eq = rest.indexOf('=')
  if (eq === -1) {
    return invalidImportEntry(lineNumber, 'secret.import_invalid')
  }
  const env = rest.slice(0, eq)
  const hosts = hostsPart.split(',').filter((host) => host !== '')
  if (
    hosts.length === 0 ||
    hosts.some(badImportHost) ||
    !ENV_NAME_RE.test(env)
  ) {
    return invalidImportEntry(lineNumber, 'secret.invalid_spec')
  }
  void rest.slice(eq + 1)
  // Статус по пользовательским ключам глобальной области: те же хосты и
  // переменная — обновление; переменная занята другими хостами — конфликт.
  let status: 'new' | 'update' | 'conflict' = 'new'
  for (const item of existing) {
    if (!isGlobalScopeValue(item.scope) || item.env !== env) continue
    if (sameHostSet(item.targets, hosts)) {
      status = 'update'
      break
    }
    status = 'conflict'
  }
  return {
    index: lineNumber,
    line: lineNumber,
    hosts: [...hosts],
    env,
    status,
    problem: null,
  }
}

/** Предпросмотр файла пакетной настройки: без значений, тот же разбор, что в ядре */
function mockImportPreview(
  content: string,
  existing: CustomSecretView[],
): SecretImportPreview {
  const entries: SecretImportEntry[] = []
  const lines = content.split(/\r?\n/)
  lines.forEach((raw, idx) => {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) return
    entries.push(parseImportEntry(line, idx + 1, existing))
  })
  const accepted = entries.filter(
    (entry) => entry.status === 'new' || entry.status === 'update',
  ).length
  return { entries, total: entries.length, accepted }
}

/** Записывает выбранные записи предпросмотра в список пользовательских ключей */
function applyImportEntries(
  list: CustomSecretView[],
  entries: SecretImportEntry[],
): void {
  for (const entry of entries) {
    const index = list.findIndex(
      (item) =>
        isGlobalScopeValue(item.scope) &&
        item.env === entry.env &&
        sameHostSet(item.targets, entry.hosts),
    )
    if (index !== -1) {
      const item = list[index]
      if (item) list[index] = { ...item, targets: [...entry.hosts] }
    } else {
      list.push({
        scope: 'global',
        targets: [...entry.hosts],
        env: entry.env,
        placeholder: '',
        maskedValue: MOCK_CUSTOM_MASK,
        headerBinding: null,
      })
    }
  }
}

/**
 * Синтетический вердикт демо-проверки по имени песочницы (контракт пакета 3.8):
 * badkey — ключ неверен (401), closednet — сеть закрыта (403),
 * nodns — имя не разрешается (000), остальные — ключ работает (200).
 */
function demoVerdictOf(sandbox: string): { verdict: string; httpCode: number } {
  const name = sandbox.toLowerCase()
  if (name.includes('badkey')) return { verdict: 'invalid', httpCode: 401 }
  if (name.includes('closednet')) return { verdict: 'network', httpCode: 403 }
  if (name.includes('nodns')) return { verdict: 'unresolved', httpCode: 0 }
  return { verdict: 'ok', httpCode: 200 }
}

/** Домен ключей без ядра: запись secret-ls.json, действия в демо недоступны */
export function createMockSecretsApi(
  options: MockSecretsOptions = {},
): SecretsApi {
  const noSbx = options.noSbx ?? false
  const interactive = options.interactive === true && !noSbx
  const runOperation = options.runOperation ?? immediateMockOperation
  const rejectUnavailable = (): Promise<never> =>
    Promise.reject(noSbx ? noSbxError() : demoNoRecordError())

  // Редактируемая заглушка: состояние списка живёт в памяти экземпляра;
  // значение ключа никуда не записывается — только маска.
  const state = cloneSecrets(MOCK_SECRETS)
  // Записанные сервисные ключи каталога: имя сервиса → true
  const serviceStored = new Map<string, boolean>()

  const listView = (sandbox?: string): SecretsView => {
    const view = cloneSecrets(state)
    if (sandbox === undefined || sandbox === '') return view
    return {
      service: view.service.filter((item) => item.scope === sandbox),
      custom: view.custom.filter((item) => item.scope === sandbox),
      shadowedServices: view.shadowedServices,
      envOnlyCount: view.envOnlyCount,
    }
  }

  const stored = (service: string): boolean =>
    serviceStored.get(service) === true

  return {
    async listSecrets(sandbox) {
      if (noSbx) throw noSbxError()
      return listView(sandbox)
    },

    async setSecret(request, value) {
      if (!interactive) return rejectUnavailable()
      const hosts = request.hosts
      const envName = request.env
      const badField =
        hosts.length === 0 || hosts.some((host) => host.includes('/'))
          ? 'hosts'
          : !ENV_NAME_RE.test(envName)
            ? 'env'
            : null
      if (badField !== null) {
        return runOperation({
          type: 'secret.set',
          title: { code: 'op.secret.set', params: { env: envName } },
          object: envName,
          steps: [
            {
              id: 'check',
              title: 'step.secret.check',
              detail: { field: badField },
            },
            { id: 'set', title: 'step.secret.set' },
            { id: 'verify', title: 'step.secret.verify' },
          ],
          failure: {
            stepId: 'check',
            error: {
              code: 'secret.invalid_spec',
              params: { field: badField },
              technical: 'mock: invalid secret spec',
              details: [],
              hints: [],
              output: '',
            },
          },
        })
      }
      const missing = sourceMissingField(request, value)
      if (missing !== null) {
        throw codeError(
          400,
          'secret.source_invalid',
          { source: request.source ?? 'value', field: missing },
          'mock: secret source is incomplete',
        )
      }
      const scope = request.sandbox ? request.sandbox : 'global'
      const header =
        request.headers !== undefined && request.headers.length > 0
          ? (request.headers[0] ?? null)
          : null
      // Значение не сохраняем даже в памяти заглушки: только маска
      void value
      state.custom.push({
        scope,
        targets: [...hosts],
        env: envName,
        placeholder: request.placeholder ?? '',
        maskedValue: MOCK_CUSTOM_MASK,
        headerBinding: header,
      })
      return runOperation({
        type: 'secret.set',
        title: { code: 'op.secret.set', params: { env: envName } },
        object: envName,
        steps: [
          {
            id: 'check',
            title: 'step.secret.check',
            detail: { hosts: hosts.length },
          },
          { id: 'set', title: 'step.secret.set' },
          {
            id: 'verify',
            title: 'step.secret.verify',
            detail: { verified: true },
          },
        ],
      })
    },

    async removeSecret(request) {
      if (!interactive) return rejectUnavailable()
      if (request.env == null && request.placeholder == null) {
        return runOperation({
          type: 'secret.remove',
          title: { code: 'op.secret.remove', params: {} },
          object: null,
          steps: [
            {
              id: 'check',
              title: 'step.secret.check',
              detail: { field: 'env' },
            },
            { id: 'remove', title: 'step.secret.remove' },
            { id: 'verify', title: 'step.secret.verify' },
          ],
          failure: {
            stepId: 'check',
            error: {
              code: 'secret.invalid_spec',
              params: { field: 'env' },
              technical: 'mock: secret removal needs env or placeholder',
              details: [],
              hints: [],
              output: '',
            },
          },
        })
      }
      const scopeMatches = (scope: string): boolean =>
        request.sandbox != null && request.sandbox !== ''
          ? scope === request.sandbox
          : scope === '' || scope === 'global'
      const index = state.custom.findIndex(
        (item) =>
          scopeMatches(item.scope) &&
          (request.env == null || item.env === request.env) &&
          (request.placeholder == null ||
            item.placeholder === request.placeholder),
      )
      const titleParams =
        request.env != null
          ? { env: request.env }
          : { placeholder: request.placeholder ?? '' }
      if (index === -1) {
        const errorParams: Record<string, string> = {}
        if (request.env != null) errorParams.env = request.env
        if (request.placeholder != null) {
          errorParams.placeholder = request.placeholder
        }
        return runOperation({
          type: 'secret.remove',
          title: { code: 'op.secret.remove', params: titleParams },
          object: request.env ?? request.placeholder ?? null,
          steps: [
            {
              id: 'check',
              title: 'step.secret.check',
              detail: { found: false },
            },
            { id: 'remove', title: 'step.secret.remove' },
            { id: 'verify', title: 'step.secret.verify' },
          ],
          failure: {
            stepId: 'check',
            error: {
              code: 'secret.not_found',
              params: errorParams,
              technical: 'mock: custom secret was not found',
              details: [],
              hints: [],
              output: '',
            },
          },
        })
      }
      state.custom.splice(index, 1)
      return runOperation({
        type: 'secret.remove',
        title: { code: 'op.secret.remove', params: titleParams },
        object: request.env ?? request.placeholder ?? null,
        steps: [
          { id: 'check', title: 'step.secret.check', detail: { found: true } },
          { id: 'remove', title: 'step.secret.remove' },
          {
            id: 'verify',
            title: 'step.secret.verify',
            detail: { removed: true },
          },
        ],
      })
    },

    async setServiceSecret(request, value) {
      if (!interactive) return rejectUnavailable()
      const service = request.service
      if (findMockService(service) === undefined) {
        throw codeError(
          400,
          'secret.service_unknown',
          { service },
          'mock: unknown builtin service',
        )
      }
      if (stored(service) && !request.force) {
        throw codeError(
          409,
          'secret.service_exists',
          { service },
          'mock: service secret is already stored',
        )
      }
      const missing = sourceMissingField(request, value)
      if (missing !== null) {
        throw codeError(
          400,
          'secret.source_invalid',
          { source: request.source ?? 'value', field: missing },
          'mock: secret source is incomplete',
        )
      }
      // Значение не сохраняем даже в памяти заглушки: только пометка «записан»
      void value
      serviceStored.set(service, true)
      return runOperation({
        type: 'secret.set',
        title: { code: 'op.secret.set_service', params: { service } },
        object: service,
        steps: [
          {
            id: 'check',
            title: 'step.secret.check',
            detail: { service },
          },
          { id: 'set', title: 'step.secret.set' },
          {
            id: 'verify',
            title: 'step.secret.verify',
            detail: { stored: true },
          },
        ],
      })
    },

    async startServiceOauth(request) {
      if (!interactive) return rejectUnavailable()
      const service = request.service
      const spec = findMockService(service)
      if (spec === undefined) {
        throw codeError(
          400,
          'secret.service_unknown',
          { service },
          'mock: unknown builtin service',
        )
      }
      if (!spec.oauth) {
        throw codeError(
          400,
          'secret.oauth_unsupported',
          { service },
          'mock: service has no oauth',
        )
      }
      serviceStored.set(service, true)
      return runOperation({
        type: 'secret.oauth',
        title: { code: 'op.secret.oauth', params: { service } },
        object: service,
        steps: [
          {
            id: 'start',
            title: 'step.secret_oauth.start',
            detail: { url: MOCK_OAUTH_URL },
          },
          { id: 'wait', title: 'step.secret_oauth.wait' },
          {
            id: 'verify',
            title: 'step.secret_oauth.verify',
            detail: { stored: true },
          },
        ],
      })
    },

    async listServices() {
      if (noSbx) throw noSbxError()
      return {
        services: MOCK_SERVICES.map((service) => ({
          ...service,
          stored: stored(service.name),
        })),
      }
    },

    async listEnvCandidates() {
      if (noSbx) throw noSbxError()
      return {
        entries: MOCK_ENV_CANDIDATES.map((candidate) => ({
          ...candidate,
          providers: [] as string[],
          stored: stored(candidate.service),
        })),
      }
    },

    async previewImport(content) {
      if (noSbx) throw noSbxError()
      const bytes = new TextEncoder().encode(content).length
      if (bytes > MOCK_IMPORT_MAX_BYTES) {
        throw codeError(
          400,
          'secret.import_too_large',
          {},
          'mock: import file is larger than 64 KiB',
        )
      }
      const preview = mockImportPreview(content, state.custom)
      if (preview.total === 0) {
        throw codeError(
          400,
          'secret.import_invalid',
          {},
          'mock: import file has no entries',
        )
      }
      return preview
    },

    async importFromFile(request) {
      if (!interactive) return rejectUnavailable()
      const preview = mockImportPreview(request.content, state.custom)
      const chosen = request.entries
        .map((index) =>
          preview.entries.find(
            (entry) =>
              entry.index === index &&
              (entry.status === 'new' || entry.status === 'update'),
          ),
        )
        .filter((entry) => entry !== undefined)
      if (chosen.length === 0) {
        throw codeError(
          400,
          'secret.import_nothing',
          {},
          'mock: no acceptable entries selected for import',
        )
      }
      applyImportEntries(state.custom, chosen)
      const count = String(chosen.length)
      return runOperation({
        type: 'secret.import',
        title: { code: 'op.secret.import', params: { count } },
        object: null,
        steps: [
          {
            id: 'check',
            title: 'step.secret.check',
            detail: { entries: chosen.length },
          },
          { id: 'set', title: 'step.secret.set' },
          {
            id: 'verify',
            title: 'step.secret.verify',
            detail: { written: chosen.length, failed: 0, skipped: 0 },
          },
        ],
      })
    },

    async importFromEnv(request) {
      if (!interactive) return rejectUnavailable()
      if (request.items.length === 0) {
        throw codeError(
          400,
          'secret.import_nothing',
          {},
          'mock: no environment variables selected for import',
        )
      }
      for (const item of request.items) {
        if (findMockService(item.service) === undefined) {
          throw codeError(
            400,
            'secret.service_unknown',
            { service: item.service },
            'mock: unknown builtin service',
          )
        }
      }
      if (!request.force) {
        const recorded = request.items.find((item) => stored(item.service))
        if (recorded !== undefined) {
          throw codeError(
            409,
            'secret.service_exists',
            { service: recorded.service },
            'mock: service secret is already stored',
          )
        }
      }
      for (const item of request.items) {
        serviceStored.set(item.service, true)
      }
      const count = String(request.items.length)
      return runOperation({
        type: 'secret.import',
        title: { code: 'op.secret.import_env', params: { count } },
        object: null,
        steps: [
          {
            id: 'check',
            title: 'step.secret.check',
            detail: { entries: request.items.length },
          },
          { id: 'set', title: 'step.secret.set' },
          {
            id: 'verify',
            title: 'step.secret.verify',
            detail: {
              written: request.items.length,
              failed: 0,
              skipped: 0,
            },
          },
        ],
      })
    },
    async checkKey(sandbox, body) {
      if (noSbx) throw noSbxError()
      // Ровно одно поле цели — иначе 400, как в контракте маршрута
      const fields = [
        ['provider', body.provider],
        ['service', body.service],
        ['env', body.env],
      ].filter(([, value]) => typeof value === 'string' && value !== '')
      if (fields.length === 0 || fields.length > 1) {
        throw new ApiError(400, {
          code:
            fields.length === 0
              ? 'secret.target_required'
              : 'secret.target_ambiguous',
          params: {},
          technical: 'mock: key check takes exactly one target field',
          details: [],
          hints: [],
          output: '',
        })
      }
      const [field, rawName] = fields[0] as [string, string]
      const kind = field === 'env' ? 'custom' : field
      const target: Record<string, string> = { kind, name: rawName }
      if (field === 'env') target.env = rawName
      const { verdict, httpCode } = demoVerdictOf(sandbox)
      return runOperation({
        type: 'secret.check',
        title: { code: 'op.secret.check', params: { target: rawName } },
        object: rawName,
        queueClass: `sandbox:${sandbox}`,
        steps: [
          { id: 'check', title: 'step.secret_check.check', detail: { target } },
          {
            id: 'request',
            title: 'step.secret_check.request',
            detail: { httpCode },
          },
          {
            id: 'verdict',
            title: 'step.secret_check.verdict',
            detail: { verdict, httpCode },
          },
        ],
      })
    },
  }
}
