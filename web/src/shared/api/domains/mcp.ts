// Домен MCP-серверов (T-3.7.8, FR-MCP-01…06): список, карточка, регистрация,
// удаление, подключение к песочнице и авторизация OAuth. Один интерфейс — две
// реализации: HTTP поверх типизированного клиента ядра и режим-заглушка (три
// демо-регистрации; в демо меняющие действия отказывают `sbx.demo_no_record`,
// в редактируемой заглушке e2e меняют состояние в памяти).

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type {
  McpAuthStatusView,
  McpHeaderView,
  McpServerBody,
  McpServerDetailView,
  McpServerView,
  Operation,
} from '../contracts'
import type { paths } from '../schema'
import {
  immediateMockOperation,
  type MockOperationRunner,
  type MockOperationStepSpec,
} from '../mock/mock-operation'

export type {
  McpAuthBody,
  McpAuthStatusView,
  McpHeaderView,
  McpSandboxBody,
  McpServerBody,
  McpServerDetailView,
  McpServerView,
} from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface McpApi {
  /** Список зарегистрированных серверов (FR-MCP-01) */
  listServers(): Promise<McpServerView[]>
  /** Карточка сервера; `sandbox` выбирает владельца при общем имени (FR-MCP-06) */
  readServer(name: string, sandbox?: string): Promise<McpServerDetailView>
  /** Зарегистрировать сервер операцией `mcp.add` (FR-MCP-02) */
  addServer(body: McpServerBody): Promise<Operation>
  /** Удалить регистрацию операцией `mcp.remove` (FR-MCP-05) */
  removeServer(name: string): Promise<Operation>
  /** Подключить сервер к песочнице операцией `mcp.load` (FR-MCP-04) */
  loadServer(name: string, sandbox: string): Promise<Operation>
  /** Отключить сервер от работающей песочницы операцией `mcp.unload` (FR-MCP-04) */
  unloadServer(name: string, sandbox: string): Promise<Operation>
  /** Состояние авторизации OAuth (FR-MCP-03) */
  readAuthStatus(name: string): Promise<McpAuthStatusView>
  /** Запустить авторизацию операцией `mcp.auth` (FR-MCP-03) */
  startAuth(
    name: string,
    scopes: string[],
    noScope?: boolean,
  ): Promise<Operation>
  /** Удалить сохранённую авторизацию операцией `mcp.auth_remove` (FR-MCP-03) */
  removeAuth(name: string): Promise<Operation>
}

export interface McpHttpDeps {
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
export function createHttpMcpApi({ client, unwrap }: McpHttpDeps): McpApi {
  return {
    listServers() {
      return unwrap<McpServerView[]>(() => client.GET('/api/v1/mcp/servers'))
    },

    readServer(name, sandbox) {
      return unwrap<McpServerDetailView>(() =>
        client.GET('/api/v1/mcp/servers/{name}', {
          params: {
            path: { name },
            query: sandbox === undefined || sandbox === '' ? {} : { sandbox },
          },
        }),
      )
    },

    addServer(body) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/mcp/servers', { body }),
      )
    },

    removeServer(name) {
      return unwrap<Operation>(() =>
        client.DELETE('/api/v1/mcp/servers/{name}', {
          params: { path: { name } },
        }),
      )
    },

    loadServer(name, sandbox) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/mcp/servers/{name}/load', {
          params: { path: { name } },
          body: { sandbox },
        }),
      )
    },

    unloadServer(name, sandbox) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/mcp/servers/{name}/unload', {
          params: { path: { name } },
          body: { sandbox },
        }),
      )
    },

    readAuthStatus(name) {
      return unwrap<McpAuthStatusView>(() =>
        client.GET('/api/v1/mcp/servers/{name}/auth', {
          params: { path: { name } },
        }),
      )
    },

    startAuth(name, scopes, noScope = false) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/mcp/servers/{name}/auth', {
          params: { path: { name } },
          body: { scopes, noScope },
        }),
      )
    },

    removeAuth(name) {
      return unwrap<Operation>(() =>
        client.DELETE('/api/v1/mcp/servers/{name}/auth', {
          params: { path: { name } },
        }),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка без ядра: три синтетические демо-регистрации (10.59) —
// те же, что у подделки ядра (`sbx/commands/mcp.py`), чтобы демо-режим
// заглушки и ядра показывал одно и то же. В обычном демо чтения отдают их,
// меняющие действия — отказом `sbx.demo_no_record` (ядро подаёт операцию,
// и она завершается этим же кодом); редактируемая заглушка e2e меняет список
// в памяти.
// ---------------------------------------------------------------------------

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const RESERVED_NAME = 'none'

const MOCK_SERVERS: readonly McpServerDetailView[] = [
  {
    name: 'demo-remote',
    transport: 'url',
    endpoint: 'https://mcp.example.test/mcp',
    url: 'https://mcp.example.test/mcp',
    args: [],
    requiresOauth: true,
    authStatus: 'unauthorized',
    usable: false,
    nextStep: 'sbx mcp auth demo-remote',
    headers: [],
    sandboxIdentityHeaders: false,
    sandbox: null,
    source: null,
    description: 'Remote MCP endpoint with OAuth',
    local: false,
    oauthAuthorizationServer: null,
    clientId: null,
    scopes: [],
    resource: null,
  },
  {
    name: 'demo-fetch',
    transport: 'url',
    endpoint:
      'https://registry.modelcontextprotocol.io/v0/servers/fetch-mcp/versions/latest',
    url: 'https://registry.modelcontextprotocol.io/v0/servers/fetch-mcp/versions/latest',
    args: [],
    requiresOauth: false,
    authStatus: 'not_required',
    usable: true,
    nextStep: null,
    headers: [],
    sandboxIdentityHeaders: false,
    sandbox: null,
    source: null,
    description: 'MCP registry server',
    local: false,
    oauthAuthorizationServer: null,
    clientId: null,
    scopes: [],
    resource: null,
  },
  {
    name: 'demo-local',
    transport: 'command',
    endpoint: 'npx @modelcontextprotocol/server-filesystem',
    command: 'npx',
    args: ['@modelcontextprotocol/server-filesystem'],
    workingDir: null,
    requiresOauth: false,
    authStatus: 'not_required',
    usable: null,
    nextStep: null,
    headers: [],
    sandboxIdentityHeaders: false,
    sandbox: null,
    source: null,
    description: 'Local filesystem MCP server',
    local: false,
    oauthAuthorizationServer: null,
    clientId: null,
    scopes: [],
    resource: null,
  },
]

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
    technical: 'mock: changing MCP servers is unavailable in demo',
    details: [],
    hints: [],
    output: '',
  })
}

function apiError(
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

function cloneServer(server: McpServerDetailView): McpServerDetailView {
  return {
    ...server,
    args: [...(server.args ?? [])],
    headers: (server.headers ?? []).map((header) => ({ ...header })),
    scopes: [...(server.scopes ?? [])],
  }
}

/** Заголовки `Name: value` из тела запроса — без значений секретов */
function parseHeaders(lines: string[] | undefined): McpHeaderView[] {
  return (lines ?? [])
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => {
      const separator = line.indexOf(':')
      if (separator === -1) {
        return { name: line, value: '', secretSet: null }
      }
      const name = line.slice(0, separator).trim()
      const value = line.slice(separator + 1).trim()
      return {
        name,
        value,
        secretSet: value.includes('${') ? false : null,
      }
    })
}

function isOauthBody(body: McpServerBody): boolean {
  const clientId = (body.clientId ?? '').trim()
  const server = (body.oauthAuthorizationServer ?? '').trim()
  const resource = (body.resource ?? '').trim()
  const scopes = body.scopes ?? []
  return (
    clientId !== '' ||
    server !== '' ||
    resource !== '' ||
    scopes.some((scope) => scope.trim() !== '')
  )
}

function validateAddBody(body: McpServerBody): ApiError | null {
  const name = body.name.trim()
  if (!NAME_PATTERN.test(name) || name === RESERVED_NAME) {
    return apiError(
      400,
      'mcp.name_invalid',
      { name },
      `mock: invalid MCP server name ${name}`,
    )
  }
  const url = (body.url ?? '').trim()
  const command = (body.command ?? '').trim()
  const workingDir = (body.workingDir ?? '').trim()
  if (url !== '' && command !== '') {
    return apiError(
      400,
      'mcp.target_ambiguous',
      {},
      'mock: both url and command are set',
    )
  }
  if (url === '' && command === '') {
    if (workingDir !== '') {
      return apiError(
        400,
        'mcp.dir_without_command',
        {},
        'mock: working directory without command',
      )
    }
    return apiError(
      400,
      'mcp.target_required',
      {},
      'mock: url or command is required',
    )
  }
  if (command === '' && workingDir !== '') {
    return apiError(
      400,
      'mcp.dir_without_command',
      {},
      'mock: working directory without command',
    )
  }
  return null
}

const STEPS: MockOperationStepSpec[] = [
  { id: 'check', title: 'step.mcp.check' },
  { id: 'command', title: 'step.mcp.command' },
  { id: 'verify', title: 'step.mcp.verify' },
]

function authSteps(name: string): MockOperationStepSpec[] {
  return [
    {
      id: 'start',
      title: 'step.mcp_auth.start',
      detail: { url: `https://auth.example.test/mcp/${name}` },
    },
    { id: 'wait', title: 'step.mcp_auth.wait' },
    { id: 'verify', title: 'step.mcp_auth.verify' },
  ]
}

export interface MockMcpOptions {
  /** Ограниченный режим e2e: sbx не найден — все маршруты отвечают 503 */
  noSbx?: boolean
  /** Редактируемая заглушка e2e: меняющие действия меняют список в памяти */
  interactive?: boolean
  /** Движок операций заглушки: шаги с задержкой и запись в хранилище */
  runOperation?: MockOperationRunner
  /** Свой набор серверов для тестов и сценариев */
  servers?: readonly McpServerDetailView[]
}

/** Домен MCP-серверов без ядра: три демо-регистрации, действия в демо недоступны */
export function createMockMcpApi(options: MockMcpOptions = {}): McpApi {
  const noSbx = options.noSbx ?? false
  const interactive = options.interactive === true && !noSbx
  const runOperation = options.runOperation ?? immediateMockOperation
  const servers = (options.servers ?? MOCK_SERVERS).map(cloneServer)
  const granted = new Map<string, string[]>()

  const rejectNoSbx = (): Promise<never> => Promise.reject(noSbxError())
  const rejectDemo = (): Promise<never> => Promise.reject(demoNoRecordError())
  const find = (name: string): McpServerDetailView | undefined =>
    servers.find((server) => server.name === name)
  const notFound = (name: string): ApiError =>
    apiError(
      404,
      'mcp.not_found',
      { name },
      `mock: MCP server ${name} is not registered`,
    )

  const operation = (
    type: string,
    titleCode: string,
    name: string,
    params: Record<string, string>,
    steps: MockOperationStepSpec[],
    queueClass: string,
  ): Operation =>
    runOperation({
      type,
      title: { code: titleCode, params },
      object: name,
      queueClass,
      steps,
    })

  const authStatusView = (server: McpServerDetailView): McpAuthStatusView => ({
    status: server.authStatus,
    scopesGranted: [
      ...(granted.get(server.name) ??
        (server.authStatus === 'authorized' ? (server.scopes ?? []) : [])),
    ],
    scopesRequested: [...(server.scopes ?? [])],
    scopesSupported: [...(server.scopes ?? [])],
    nextStep: server.nextStep ?? null,
  })

  return {
    async listServers() {
      if (noSbx) return rejectNoSbx()
      return servers.map(cloneServer)
    },

    async readServer(name) {
      if (noSbx) return rejectNoSbx()
      const server = find(name)
      if (!server) throw notFound(name)
      return cloneServer(server)
    },

    async addServer(body) {
      if (noSbx) return rejectNoSbx()
      if (!interactive) return rejectDemo()
      const invalid = validateAddBody(body)
      if (invalid) throw invalid
      const name = body.name.trim()
      const url = (body.url ?? '').trim()
      const command = (body.command ?? '').trim()
      const args = [...(body.args ?? [])]
      const workingDir = (body.workingDir ?? '').trim()
      const requiresOauth = isOauthBody(body)
      const endpoint =
        url !== ''
          ? url
          : [command, ...args].filter((part) => part !== '').join(' ')
      const detail: McpServerDetailView = {
        name,
        transport: url !== '' ? 'url' : 'command',
        endpoint,
        url: url !== '' ? url : null,
        command: command !== '' ? command : null,
        args,
        workingDir: workingDir !== '' ? workingDir : null,
        requiresOauth,
        authStatus: requiresOauth ? 'unauthorized' : 'not_required',
        usable: !requiresOauth,
        nextStep: requiresOauth ? `sbx mcp auth ${name}` : null,
        headers: parseHeaders(body.headers),
        sandboxIdentityHeaders: body.sandboxIdentityHeaders === true,
        sandbox: null,
        source: null,
        description: null,
        local: body.local === true,
        oauthAuthorizationServer:
          (body.oauthAuthorizationServer ?? '').trim() || null,
        clientId: (body.clientId ?? '').trim() || null,
        scopes: (body.scopes ?? [])
          .map((scope) => scope.trim())
          .filter(Boolean),
        resource: (body.resource ?? '').trim() || null,
      }
      const existing = servers.findIndex((server) => server.name === name)
      if (existing === -1) servers.push(detail)
      else servers.splice(existing, 1, detail)
      granted.delete(name)
      return operation('mcp.add', 'op.mcp.add', name, { name }, STEPS, 'mcp')
    },

    async removeServer(name) {
      if (noSbx) return rejectNoSbx()
      if (!interactive) return rejectDemo()
      const index = servers.findIndex((server) => server.name === name)
      if (index === -1) throw notFound(name)
      servers.splice(index, 1)
      granted.delete(name)
      return operation(
        'mcp.remove',
        'op.mcp.remove',
        name,
        { name },
        STEPS,
        'mcp',
      )
    },

    async loadServer(name, sandbox) {
      if (noSbx) return rejectNoSbx()
      if (!interactive) return rejectDemo()
      if (!find(name)) throw notFound(name)
      return operation(
        'mcp.load',
        'op.mcp.load',
        name,
        { name, sandbox },
        STEPS,
        `sandbox:${sandbox}`,
      )
    },

    async unloadServer(name, sandbox) {
      if (noSbx) return rejectNoSbx()
      if (!interactive) return rejectDemo()
      if (!find(name)) throw notFound(name)
      return operation(
        'mcp.unload',
        'op.mcp.unload',
        name,
        { name, sandbox },
        STEPS,
        `sandbox:${sandbox}`,
      )
    },

    async readAuthStatus(name) {
      if (noSbx) return rejectNoSbx()
      const server = find(name)
      if (!server) throw notFound(name)
      return authStatusView(server)
    },

    async startAuth(name, scopes, noScope = false) {
      if (noSbx) return rejectNoSbx()
      if (!interactive) return rejectDemo()
      const server = find(name)
      if (!server) throw notFound(name)
      const requested = noScope ? [] : scopes
      granted.set(name, [...requested])
      server.authStatus = 'authorized'
      server.usable = true
      server.nextStep = null
      return operation(
        'mcp.auth',
        'op.mcp.auth',
        name,
        { name },
        authSteps(name),
        'mcp',
      )
    },

    async removeAuth(name) {
      if (noSbx) return rejectNoSbx()
      if (!interactive) return rejectDemo()
      const server = find(name)
      if (!server) throw notFound(name)
      granted.delete(name)
      server.authStatus = server.requiresOauth ? 'unauthorized' : 'not_required'
      server.usable = !server.requiresOauth
      server.nextStep = server.requiresOauth ? `sbx mcp auth ${name}` : null
      return operation(
        'mcp.auth_remove',
        'op.mcp.auth_remove',
        name,
        { name },
        STEPS,
        'mcp',
      )
    },
  }
}
