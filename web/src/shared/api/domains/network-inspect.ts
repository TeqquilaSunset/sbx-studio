// Домен проверки сети (пакет 3.2, T-3.2.2, T-3.2.3, T-3.2.5): проверка
// «что если» (FR-NET-09), подробности правила (FR-NET-04) и профили
// управления (FR-NET-11). Один интерфейс — две реализации: HTTP (клиент
// openapi-fetch передаётся из client.ts) и режим-заглушка по демо-правилам
// policy-ls.json и записям policy-check-*.json.

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type { components, paths } from '../schema'
import { DEMO_SANDBOX_RULES, type RuleView } from './network-rules'

export type PolicyCheckBody = components['schemas']['PolicyCheckBody']
export type PolicyCheckView = components['schemas']['PolicyCheckView']
export type RuleDetailView = components['schemas']['RuleDetailView']
export type PolicyProfilesView = components['schemas']['PolicyProfilesView']
export type PolicyProfileView = components['schemas']['PolicyProfileView']
export type ProfilePolicyView = components['schemas']['ProfilePolicyView']

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface NetworkInspectApi {
  /** «Что если»: оценка тем же авторизатором демона, без запроса (FR-NET-09) */
  checkPolicy(request: PolicyCheckBody): Promise<PolicyCheckView>
  /** Подробности правила: источник, область, изменяемость (FR-NET-04) */
  readRuleDetails(ruleId: string): Promise<RuleDetailView>
  /** Профили управления с пометкой источника; без удалённого управления — пусто (FR-NET-11) */
  readPolicyProfiles(): Promise<PolicyProfilesView>
}

export interface NetworkInspectHttpDeps {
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
export function createHttpNetworkInspectApi({
  client,
  unwrap,
}: NetworkInspectHttpDeps): NetworkInspectApi {
  return {
    checkPolicy(request) {
      return unwrap<PolicyCheckView>(() =>
        client.POST('/api/v1/network/check', { body: request }),
      )
    },

    readRuleDetails(ruleId) {
      return unwrap<RuleDetailView>(() =>
        client.GET('/api/v1/network/rules/{rule_id}', {
          params: { path: { rule_id: ruleId } },
        }),
      )
    },

    readPolicyProfiles() {
      return unwrap<PolicyProfilesView>(() =>
        client.GET('/api/v1/network/profiles'),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка: ответы по записям policy-check-*.json; разрешение — цель
// из списка правил демо-песочницы, прочие цели — отказ по умолчанию;
// карточка правила собирается из демо-правил; профили — пусто (запись
// policy-profile-ls.json).
// ---------------------------------------------------------------------------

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

function mockRuleNotFoundError(ruleId: string): ApiError {
  return new ApiError(404, {
    code: 'network.rule_not_found',
    params: { ruleId, sandbox: '' },
    technical: `mock: rule ${ruleId} is not in demo policy-ls.json`,
    details: [],
    hints: [],
    output: '',
  })
}

/** Порт по умолчанию для записи вида host:port — как в записях CLI (443) */
const DEFAULT_PORT = 443

/** Хост и порт цели: URL разбирается по схеме, адрес — по двоеточию */
function targetHostPort(target: string): { host: string; port: number } {
  const trimmed = target.trim()
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed)
      const port =
        url.port !== ''
          ? Number(url.port)
          : url.protocol === 'http:'
            ? 80
            : DEFAULT_PORT
      return { host: url.hostname, port }
    } catch {
      // Неразбираемый URL — как адрес без порта
    }
  }
  const withoutPath = trimmed.replace(/\/.*$/, '')
  const parts = withoutPath.split(':')
  if (parts.length === 2 && /^\d+$/.test(parts[1] ?? '')) {
    return { host: parts[0] ?? '', port: Number(parts[1]) }
  }
  return { host: withoutPath, port: DEFAULT_PORT }
}

/** Цель покрывает ресурс правила: точное совпадение, маска *.домен или ** */
function resourceCovers(resource: string, hostPort: string): boolean {
  if (resource === '**') return true
  if (resource === hostPort) return true
  const mask = resource.split(':')
  const target = hostPort.split(':')
  if (mask.length === 2 && target.length === 2) {
    const pattern = mask[0] ?? ''
    const host = target[0] ?? ''
    const hostMasked = pattern.startsWith('*.')
      ? host.endsWith(pattern.slice(1)) || host === pattern.slice(2)
      : pattern === host
    return hostMasked && mask[1] === target[1]
  }
  return false
}

function findDemoRule(
  sandbox: string | undefined,
  hostPort: string,
): { rule: RuleView; sandbox: string } | null {
  // Без песочницы проверка идёт в контексте глобальной политики — как в
  // записях policy-check-*: разрешение отвечает только запрос с `--sandbox`;
  // в заглушке глобальный контекст всегда запрещён по умолчанию
  if (sandbox === undefined || sandbox === '') return null
  const rules = DEMO_SANDBOX_RULES[sandbox] ?? []
  for (const rule of rules) {
    if (rule.decision !== 'allow') continue
    if (rule.resources.some((resource) => resourceCovers(resource, hostPort))) {
      return { rule, sandbox }
    }
  }
  return null
}

function mockCheck(request: PolicyCheckBody): PolicyCheckView {
  const hostPort = targetHostPort(request.target)
  const value = `${hostPort.host}:${hostPort.port}`
  const match = findDemoRule(request.sandbox ?? undefined, value)
  const context =
    request.sandbox !== undefined && request.sandbox !== ''
      ? `sandbox:${request.sandbox}`
      : 'global'
  // Форма ответа — по записям policy-check-network-global.json (отказ) и
  // policy-check-network-allowed.json (разрешение с идентификатором правила)
  if (match === null) {
    return {
      kind: request.kind,
      allowed: false,
      action: 'net:connect:tcp',
      context,
      denyKind: 'implicit',
      reason: 'No matching allow rule (default deny)',
      ruleId: null,
      resourceType: 'net:domain',
      resourceValue: value,
      target: request.target,
      method: request.kind === 'http' ? (request.method ?? 'GET') : null,
      governanceActive: false,
    }
  }
  return {
    kind: request.kind,
    allowed: true,
    action: 'net:connect:tcp',
    context,
    denyKind: null,
    reason: null,
    ruleId: match.rule.id,
    resourceType: 'net:domain',
    resourceValue: value,
    target: request.target,
    method: request.kind === 'http' ? (request.method ?? 'GET') : null,
    governanceActive: false,
  }
}

/** Карточка правила из демо-правила: те же поля, что отдаёт policy inspect */
function ruleDetailFromDemo(rule: RuleView, sandbox: string): RuleDetailView {
  const createdVia = rule.source === 'kit' ? 'provisioned' : 'added'
  return {
    id: rule.id,
    name: rule.id,
    policyId: 'ca781def-6df9-46fd-bc6b-f4ffea29e0df',
    policyName: null,
    scope: `sandbox:${sandbox}`,
    appliesTo: `sandbox:${sandbox}`,
    resourceType: 'network',
    decision: rule.decision,
    resources: [...rule.resources],
    origin: 'scoped',
    layer: 'local',
    status: 'active',
    editable: rule.editable,
    sandboxId: sandbox,
    source: rule.source,
    createdVia,
    actions: ['net:connect:tcp'],
    removeCommand: rule.editable
      ? `sbx policy rm network --id ${rule.id} --sandbox ${sandbox}`
      : null,
    note: rule.editable ? null : 'network.rule_immutable',
    httpMethod: null,
    httpPath: null,
    httpQuery: [],
  }
}

export interface MockNetworkInspectOptions {
  /** Ограниченный режим e2e: sbx не найден — все чтения 503 */
  noSbx?: boolean
}

/** Домен проверки без ядра: демо-правила и записи policy-check в памяти */
export function createMockNetworkInspectApi(
  options: MockNetworkInspectOptions = {},
): NetworkInspectApi {
  const noSbx = options.noSbx ?? false
  return {
    async checkPolicy(request) {
      if (noSbx) throw mockNoSbxError()
      return mockCheck(request)
    },

    async readRuleDetails(ruleId) {
      if (noSbx) throw mockNoSbxError()
      for (const [sandbox, rules] of Object.entries(DEMO_SANDBOX_RULES)) {
        const rule = rules.find((item) => item.id === ruleId)
        if (rule) return ruleDetailFromDemo(rule, sandbox)
      }
      throw mockRuleNotFoundError(ruleId)
    },

    async readPolicyProfiles() {
      if (noSbx) throw mockNoSbxError()
      // Запись policy-profile-ls.json: удалённое управление не настроено
      return { profiles: [], rulesUnavailable: false }
    },
  }
}
