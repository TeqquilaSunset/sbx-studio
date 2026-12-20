// Домен сети (T-2.6, FR-NET-01…07, FR-NET-10): эффективные хосты образа,
// правила песочницы, журнал отсечённых, глобальная политика. Один интерфейс —
// две реализации: HTTP (клиент openapi-fetch передаётся из client.ts) и
// режим-заглушка по записям policy-ls.json и policy-log.json.

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type {
  GlobalPolicyView,
  HostEntry,
  Operation,
  PolicyLogView,
  RuleCreateRequest,
  RuleView,
} from '../contracts'
import type { paths } from '../schema'

export type {
  GlobalPolicyView,
  HostEntry,
  HostSource,
  LogEntry,
  PolicyLogView,
  RuleCreateRequest,
  RuleSource,
  RuleView,
} from '../contracts'

export interface NetworkLogQuery {
  sandbox?: string
  limit?: number
  showHidden?: boolean
}

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface NetworkRulesApi {
  /** Эффективный список разрешённых хостов образа (FR-NET-01) */
  listImageHosts(imageId: string): Promise<HostEntry[]>
  /** Локальные правила сети песочницы с источником (FR-NET-04) */
  listSandboxRules(sandbox: string): Promise<RuleView[]>
  /** Добавить правило операцией `policy.rule` */
  createSandboxRule(
    sandbox: string,
    request: RuleCreateRequest,
  ): Promise<Operation>
  /** Удалить локальное правило операцией `policy.rule.remove` */
  removeSandboxRule(sandbox: string, ruleId: string): Promise<Operation>
  /** Журнал отсечённых за окно (FR-NET-05/06) */
  getNetworkLog(query?: NetworkLogQuery): Promise<PolicyLogView>
  /** Режим глобальной политики (FR-NET-10) */
  getGlobalPolicy(): Promise<GlobalPolicyView>
}

export interface NetworkRulesHttpDeps {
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
export function createHttpNetworkRulesApi({
  client,
  unwrap,
}: NetworkRulesHttpDeps): NetworkRulesApi {
  return {
    listImageHosts(imageId) {
      return unwrap<HostEntry[]>(() =>
        client.GET('/api/v1/images/{image_id}/hosts', {
          params: { path: { image_id: imageId } },
        }),
      )
    },

    listSandboxRules(sandbox) {
      return unwrap<RuleView[]>(() =>
        client.GET('/api/v1/sandboxes/{name}/rules', {
          params: { path: { name: sandbox } },
        }),
      )
    },

    createSandboxRule(sandbox, request) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/sandboxes/{name}/rules', {
          params: { path: { name: sandbox } },
          body: request,
        }),
      )
    },

    removeSandboxRule(sandbox, ruleId) {
      return unwrap<Operation>(() =>
        client.DELETE('/api/v1/sandboxes/{name}/rules/{rule_id}', {
          params: { path: { name: sandbox, rule_id: ruleId } },
        }),
      )
    },

    getNetworkLog(query = {}) {
      return unwrap<PolicyLogView>(() =>
        client.GET('/api/v1/network/log', {
          params: {
            query: {
              ...(query.sandbox ? { sandbox: query.sandbox } : {}),
              ...(query.limit === undefined ? {} : { limit: query.limit }),
              ...(query.showHidden === undefined
                ? {}
                : { showHidden: query.showHidden }),
            },
          },
        }),
      )
    },

    getGlobalPolicy() {
      return unwrap<GlobalPolicyView>(() =>
        client.GET('/api/v1/network/policy'),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка без ядра: записи policy-ls.json, policy-log.json и хосты
// демо-образов мира-заглушки (world.ts).
// ---------------------------------------------------------------------------

const MOCK_HOSTS: Record<string, HostEntry[]> = {
  opencode: [
    { host: '*.opencode.ai', source: 'group', ref: 'opencode' },
    { host: 'opencode.ai', source: 'group', ref: 'opencode' },
    { host: 'registry.npmjs.org', source: 'group', ref: 'opencode' },
  ],
  dotnet10: [
    { host: '*.nuget.org:443', source: 'allow', ref: 'tool:dotnet' },
    { host: 'api.nuget.org', source: 'group', ref: 'nuget' },
    { host: 'files.pythonhosted.org:443', source: 'allow', ref: 'tool:python' },
    {
      host: 'localhost:4096',
      source: 'hostService',
      ref: 'network.hostServices',
    },
    { host: 'opencode.ai', source: 'group', ref: 'opencode' },
    { host: 'pypi.org:443', source: 'allow', ref: 'tool:python' },
    { host: 'www.nuget.org', source: 'group', ref: 'nuget' },
  ],
  legacy: [
    { host: '10.0.0.0/24', source: 'allow', ref: 'network.allow' },
    { host: '10.0.0.5', source: 'allow', ref: 'network.allow' },
    { host: 'old.example.com', source: 'allow', ref: 'network.allow' },
  ],
}

/** Демо-правила песочниц: их же использует заглушка проверки «что если»
 * и карточки правила (domains/network-inspect) */
export const DEMO_SANDBOX_RULES: Record<string, RuleView[]> = {
  dotnet10: [
    {
      id: '540d9247-af5f-4ad3-8707-b8433336fed4',
      decision: 'allow',
      resources: ['api.nuget.org:443'],
      source: 'local',
      editable: true,
      note: null,
    },
    {
      id: 'e5591ae6-7dfd-4574-8a9a-88b711aff001',
      decision: 'allow',
      resources: ['www.nuget.org:443'],
      source: 'local',
      editable: true,
      note: null,
    },
    {
      id: '34a0edd4-2433-4f8e-8779-0cf09fe813dc',
      decision: 'allow',
      resources: ['*.nuget.org:443'],
      source: 'local',
      editable: true,
      note: null,
    },
  ],
  'sbx-kit-builder': [
    {
      id: 'kit:sbx-kit-builder',
      decision: 'allow',
      resources: ['**'],
      source: 'kit',
      editable: false,
      note: { code: 'network.rule_immutable', params: {} },
    },
  ],
}

const MOCK_LOG = {
  allowed: [
    {
      sandboxId: 'sbxstudio-probe-net',
      host: 'example.com:443',
      proxyType: 'forward-bypass',
      rule: '',
      reason: '',
      count: 8,
      firstSeen: '2026-12-16T01:36:45.1165922+07:00',
      lastSeen: '2026-12-16T01:37:09.7020942+07:00',
    },
    {
      sandboxId: 'sbx-kit-builder',
      host: 'tuf-repo-cdn.sigstore.dev:443',
      proxyType: 'forward-bypass',
      rule: '',
      reason: '',
      count: 1,
      firstSeen: '2026-12-16T01:33:58.0689848+07:00',
      lastSeen: '2026-12-16T01:33:58.0689848+07:00',
    },
  ],
  blocked: [
    {
      sandboxId: 'sbxstudio-probe-net',
      host: 'example.com:443',
      proxyType: 'forward',
      rule: 'no applicable policies for op(action=net:connect:tcp, resource=net:domain:example.com:443)',
      reason: 'No matching allow rule (default deny)',
      count: 2,
      firstSeen: '2026-12-16T01:36:39.4656295+07:00',
      lastSeen: '2026-12-16T01:37:27.3753374+07:00',
    },
    {
      sandboxId: 'sbxstudio-probe-ch17b-b1',
      host: '0.0.0.0:4096',
      proxyType: 'forward',
      rule: 'no applicable policies for op(action=net:connect:tcp, resource=net:domain:0.0.0.0:4096)',
      reason: 'No matching allow rule (default deny)',
      count: 7847,
      firstSeen: '2026-12-16T01:28:21.7026117+07:00',
      lastSeen: '2026-12-16T01:32:18.999892+07:00',
    },
    {
      sandboxId: 'sbxstudio-probe-ch17b-b1',
      host: 'default-deny.sbxstudio.invalid:443',
      proxyType: 'forward',
      rule: 'no applicable policies for op(action=net:connect:tcp, resource=net:domain:default-deny.sbxstudio.invalid:443)',
      reason: 'No matching allow rule (default deny)',
      count: 4,
      firstSeen: '2026-12-16T01:30:22.5334811+07:00',
      lastSeen: '2026-12-16T01:31:49.0046985+07:00',
    },
  ],
}

function isAgentNoise(host: string): boolean {
  return host === '0.0.0.0' || host.startsWith('0.0.0.0:')
}

function isHiddenHost(host: string, hidden: readonly string[]): boolean {
  if (isAgentNoise(host)) return true
  const normalized = host.trim().toLowerCase()
  return hidden.some((item) => {
    const key = item.trim().toLowerCase()
    return (
      key !== '' && (normalized === key || normalized.startsWith(`${key}:`))
    )
  })
}

function mockDemoError(): ApiError {
  return new ApiError(409, {
    code: 'sbx.demo_no_record',
    params: {},
    technical: 'mock: changing network rules is unavailable in demo',
    details: [],
    hints: [],
    output: '',
  })
}

export interface MockNetworkRulesOptions {
  /** Текущий список скрытых хостов из настроек приложения */
  hiddenHosts?: () => string[]
  /** Ограниченный режим e2e: sbx не найден — маршрутам правилам и журналу 503 */
  noSbx?: boolean
}

function mockNoSbxError(): ApiError {
  return new ApiError(503, {
    code: 'system.no_sbx',
    params: {},
    technical: 'sbx client is unavailable',
    details: [],
    hints: [],
    output: '',
  })
}

/** Домен сети без ядра: данные записей policy-ls/policy-log в памяти */
export function createMockNetworkRulesApi(
  options: MockNetworkRulesOptions = {},
): NetworkRulesApi {
  const noSbx = options.noSbx ?? false
  return {
    async listImageHosts(imageId) {
      return (MOCK_HOSTS[imageId] ?? []).map((entry) => ({ ...entry }))
    },

    async listSandboxRules(sandbox) {
      if (noSbx) throw mockNoSbxError()
      return (DEMO_SANDBOX_RULES[sandbox] ?? []).map((rule) => ({
        ...rule,
        resources: [...rule.resources],
        note: rule.note
          ? { ...rule.note, params: { ...rule.note.params } }
          : null,
      }))
    },

    async createSandboxRule() {
      if (noSbx) throw mockNoSbxError()
      throw mockDemoError()
    },

    async removeSandboxRule() {
      if (noSbx) throw mockNoSbxError()
      throw mockDemoError()
    },

    async getNetworkLog(query = {}) {
      if (noSbx) throw mockNoSbxError()
      const hidden = options.hiddenHosts?.() ?? []
      const sandbox = query.sandbox
      const showHidden = query.showHidden ?? false
      let hiddenCount = 0
      const keep = (entries: typeof MOCK_LOG.allowed) =>
        entries
          .filter((entry) => !sandbox || entry.sandboxId === sandbox)
          .flatMap((entry) => {
            const isHidden = isHiddenHost(entry.host, hidden)
            if (isHidden) hiddenCount += Math.max(entry.count, 0)
            if (isHidden && !showHidden) return []
            return [{ ...entry }]
          })
      const allowed = keep(MOCK_LOG.allowed)
      const blocked = keep(MOCK_LOG.blocked)
      return { allowed, blocked, hiddenCount }
    },

    async getGlobalPolicy() {
      if (noSbx) throw mockNoSbxError()
      return { mode: 'deny-all', source: 'diagnose' }
    },
  }
}
