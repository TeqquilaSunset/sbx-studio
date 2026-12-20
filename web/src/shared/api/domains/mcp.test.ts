// Тесты домена MCP-серверов: заглушка (три демо-регистрации, отказ в демо,
// редактируемый режим e2e) и HTTP-реализация (пути, тела, параметры).

import type { Client } from 'openapi-fetch'
import { describe, expect, it } from 'vitest'

import { ApiError } from '../errors'
import type { ErrorBody, McpServerBody, Operation } from '../contracts'
import type { paths } from '../schema'
import { createHttpMcpApi, createMockMcpApi } from './mcp'

const OPERATION: Operation = {
  id: 'op_1',
  type: 'mcp.add',
  status: 'queued',
  title: { code: 'op.mcp.add', params: { name: 'demo' } },
  object: 'demo',
  queueClass: 'mcp',
  createdAt: '2026-12-20T10:00:00.000Z',
  startedAt: null,
  finishedAt: null,
  steps: [],
  progress: null,
  cancellable: true,
  logSize: 0,
  logLines: 0,
  error: null,
}

function body(overrides: Partial<McpServerBody> = {}): McpServerBody {
  return {
    name: 'demo-server',
    url: 'https://mcp.example.test/mcp',
    args: [],
    headers: [],
    sandboxIdentityHeaders: false,
    local: false,
    scopes: [],
    skipSsrfCheck: false,
    ...overrides,
  }
}

describe('createMockMcpApi', () => {
  it('отдаёт три демо-регистрации, карточку и состояние авторизации', async () => {
    const api = createMockMcpApi()

    const servers = await api.listServers()
    expect(servers.map((server) => server.name)).toEqual([
      'demo-remote',
      'demo-fetch',
      'demo-local',
    ])
    const remote = servers.find((server) => server.name === 'demo-remote')
    expect(remote?.endpoint).toBe('https://mcp.example.test/mcp')
    expect(remote?.requiresOauth).toBe(true)
    expect(remote?.authStatus).toBe('unauthorized')
    expect(remote?.nextStep).toBe('sbx mcp auth demo-remote')
    const fetch = servers.find((server) => server.name === 'demo-fetch')
    expect(fetch?.authStatus).toBe('not_required')
    expect(fetch?.usable).toBe(true)
    const local = servers.find((server) => server.name === 'demo-local')
    expect(local?.transport).toBe('command')
    expect(local?.command).toBe('npx')
    expect(local?.args).toEqual(['@modelcontextprotocol/server-filesystem'])

    const detail = await api.readServer('demo-local')
    expect(detail.name).toBe('demo-local')
    expect(detail.transport).toBe('command')

    const remoteStatus = await api.readAuthStatus('demo-remote')
    expect(remoteStatus.status).toBe('unauthorized')
    expect(remoteStatus.scopesRequested).toEqual([])
    expect(remoteStatus.scopesGranted).toEqual([])
    expect(remoteStatus.scopesSupported).toEqual([])
    const fetchStatus = await api.readAuthStatus('demo-fetch')
    expect(fetchStatus.status).toBe('not_required')

    await expect(api.readServer('nosuch')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'mcp.not_found',
    )
  })

  it('в демо меняющие действия отвечают 409 sbx.demo_no_record', async () => {
    const api = createMockMcpApi()
    const calls: Array<() => Promise<unknown>> = [
      () => api.addServer(body()),
      () => api.removeServer('demo-fetch'),
      () => api.loadServer('demo-fetch', 'dotnet10'),
      () => api.unloadServer('demo-fetch', 'dotnet10'),
      () => api.startAuth('demo-remote', [], false),
      () => api.removeAuth('demo-remote'),
    ]
    for (const call of calls) {
      await expect(call()).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiError &&
          error.status === 409 &&
          error.body.code === 'sbx.demo_no_record',
      )
    }
  })

  it('в редактируемом режиме регистрация, подключение, авторизация и удаление меняют состояние', async () => {
    const api = createMockMcpApi({ interactive: true })

    const added = await api.addServer(body({ name: 'e2e-server' }))
    expect(added.status).toBe('succeeded')
    expect(added.type).toBe('mcp.add')
    expect(added.steps?.map((step) => step.id)).toEqual([
      'check',
      'command',
      'verify',
    ])
    const list = await api.listServers()
    const server = list.find((item) => item.name === 'e2e-server')
    expect(server?.endpoint).toBe('https://mcp.example.test/mcp')
    expect(server?.transport).toBe('url')
    expect(server?.authStatus).toBe('not_required')

    const detail = await api.readServer('e2e-server')
    expect(detail.name).toBe('e2e-server')
    expect(detail.url).toBe('https://mcp.example.test/mcp')

    const loaded = await api.loadServer('e2e-server', 'dotnet10')
    expect(loaded.type).toBe('mcp.load')
    expect(loaded.title.params).toEqual({
      name: 'e2e-server',
      sandbox: 'dotnet10',
    })
    expect(loaded.queueClass).toBe('sandbox:dotnet10')

    const unloaded = await api.unloadServer('e2e-server', 'dotnet10')
    expect(unloaded.type).toBe('mcp.unload')
    expect(unloaded.title.params).toEqual({
      name: 'e2e-server',
      sandbox: 'dotnet10',
    })

    const oauthAdded = await api.addServer(
      body({
        name: 'e2e-oauth',
        scopes: ['read'],
        oauthAuthorizationServer: 'https://auth.example.test',
      }),
    )
    expect(oauthAdded.status).toBe('succeeded')
    const oauthDetail = await api.readServer('e2e-oauth')
    expect(oauthDetail.requiresOauth).toBe(true)
    expect(oauthDetail.authStatus).toBe('unauthorized')
    const started = await api.startAuth('e2e-oauth', ['read'], false)
    expect(started.type).toBe('mcp.auth')
    expect(started.steps?.map((step) => step.id)).toEqual([
      'start',
      'wait',
      'verify',
    ])
    const startStep = started.steps?.find((step) => step.id === 'start')
    expect(startStep?.detail?.url).toContain('e2e-oauth')
    const authorized = await api.readAuthStatus('e2e-oauth')
    expect(authorized.status).toBe('authorized')
    expect(authorized.scopesGranted).toEqual(['read'])

    const removedAuth = await api.removeAuth('e2e-oauth')
    expect(removedAuth.type).toBe('mcp.auth_remove')
    const unauthorized = await api.readAuthStatus('e2e-oauth')
    expect(unauthorized.status).toBe('unauthorized')
    expect(unauthorized.scopesGranted).toEqual([])

    const removed = await api.removeServer('e2e-server')
    expect(removed.type).toBe('mcp.remove')
    expect(
      (await api.listServers()).some((item) => item.name === 'e2e-server'),
    ).toBe(false)
    await expect(api.removeServer('e2e-server')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'mcp.not_found',
    )
  })

  it('в редактируемом режиме проверяет тело регистрации кодами ядра', async () => {
    const api = createMockMcpApi({ interactive: true })
    const cases: Array<{
      input: Partial<McpServerBody>
      code: string
    }> = [
      { input: { name: 'none' }, code: 'mcp.name_invalid' },
      { input: { name: 'bad name' }, code: 'mcp.name_invalid' },
      { input: { url: '', command: '' }, code: 'mcp.target_required' },
      {
        input: { url: 'https://a.test', command: 'npx' },
        code: 'mcp.target_ambiguous',
      },
      {
        input: { url: 'https://a.test', workingDir: '/tmp' },
        code: 'mcp.dir_without_command',
      },
    ]
    for (const item of cases) {
      await expect(api.addServer(body(item.input))).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiError &&
          error.status === 400 &&
          error.body.code === item.code,
      )
    }
  })

  it('в ограниченном режиме все маршруты отвечают 503 system.no_sbx', async () => {
    const api = createMockMcpApi({ noSbx: true })
    const calls: Array<() => Promise<unknown>> = [
      () => api.listServers(),
      () => api.readServer('demo-remote'),
      () => api.addServer(body()),
      () => api.removeServer('demo-remote'),
      () => api.loadServer('demo-remote', 'dotnet10'),
      () => api.unloadServer('demo-remote', 'dotnet10'),
      () => api.readAuthStatus('demo-remote'),
      () => api.startAuth('demo-remote', [], false),
      () => api.removeAuth('demo-remote'),
    ]
    for (const call of calls) {
      await expect(call()).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiError &&
          error.status === 503 &&
          error.body.code === 'system.no_sbx',
      )
    }
  })
})

interface CallResult {
  data?: unknown
  error?: unknown
  response: Response
}

interface Call {
  method: string
  path: string
  init?: { body?: unknown; params?: unknown }
}

describe('createHttpMcpApi', () => {
  it('вызывает маршруты MCP-серверов с телами и именем в пути', async () => {
    const calls: Call[] = []
    const respond = (method: string, path: string, init?: Call['init']) => {
      calls.push({ method, path, init })
      if (path === '/api/v1/mcp/servers' && method === 'GET') {
        return {
          data: [
            {
              name: 'demo-remote',
              transport: 'url',
              endpoint: 'https://mcp.example.test/mcp',
              requiresOauth: true,
              authStatus: 'unauthorized',
              sandboxIdentityHeaders: false,
            },
          ],
          response: new Response(),
        }
      }
      if (path === '/api/v1/mcp/servers/{name}' && method === 'GET') {
        return {
          data: {
            name: 'demo-remote',
            transport: 'url',
            endpoint: 'https://mcp.example.test/mcp',
            requiresOauth: true,
            authStatus: 'unauthorized',
            sandboxIdentityHeaders: false,
            local: false,
          },
          response: new Response(),
        }
      }
      if (path === '/api/v1/mcp/servers/{name}/auth' && method === 'GET') {
        return {
          data: { status: 'unauthorized', scopesRequested: [] },
          response: new Response(),
        }
      }
      return { data: OPERATION, response: new Response() }
    }
    const client = {
      GET: async (path: string, init?: Call['init']): Promise<CallResult> =>
        respond('GET', path, init),
      POST: async (path: string, init?: Call['init']): Promise<CallResult> =>
        respond('POST', path, init),
      DELETE: async (path: string, init?: Call['init']): Promise<CallResult> =>
        respond('DELETE', path, init),
    } as unknown as Client<paths>
    const unwrap = async <T>(call: () => Promise<CallResult>): Promise<T> => {
      const result = await call()
      if (result.error !== undefined) {
        throw new ApiError(result.response.status, result.error as ErrorBody)
      }
      return result.data as T
    }
    const api = createHttpMcpApi({ client, unwrap })

    expect((await api.listServers()).map((server) => server.name)).toEqual([
      'demo-remote',
    ])
    await api.readServer('demo-remote')
    await api.readServer('demo-remote', 'dotnet10')
    await api.addServer(body())
    await api.removeServer('demo-remote')
    await api.loadServer('demo-remote', 'dotnet10')
    await api.unloadServer('demo-remote', 'dotnet10')
    await api.readAuthStatus('demo-remote')
    await api.startAuth('demo-remote', ['read'], true)
    await api.removeAuth('demo-remote')

    expect(calls).toEqual([
      { method: 'GET', path: '/api/v1/mcp/servers', init: undefined },
      {
        method: 'GET',
        path: '/api/v1/mcp/servers/{name}',
        init: { params: { path: { name: 'demo-remote' }, query: {} } },
      },
      {
        method: 'GET',
        path: '/api/v1/mcp/servers/{name}',
        init: {
          params: {
            path: { name: 'demo-remote' },
            query: { sandbox: 'dotnet10' },
          },
        },
      },
      {
        method: 'POST',
        path: '/api/v1/mcp/servers',
        init: { body: body() },
      },
      {
        method: 'DELETE',
        path: '/api/v1/mcp/servers/{name}',
        init: { params: { path: { name: 'demo-remote' } } },
      },
      {
        method: 'POST',
        path: '/api/v1/mcp/servers/{name}/load',
        init: {
          params: { path: { name: 'demo-remote' } },
          body: { sandbox: 'dotnet10' },
        },
      },
      {
        method: 'POST',
        path: '/api/v1/mcp/servers/{name}/unload',
        init: {
          params: { path: { name: 'demo-remote' } },
          body: { sandbox: 'dotnet10' },
        },
      },
      {
        method: 'GET',
        path: '/api/v1/mcp/servers/{name}/auth',
        init: { params: { path: { name: 'demo-remote' } } },
      },
      {
        method: 'POST',
        path: '/api/v1/mcp/servers/{name}/auth',
        init: {
          params: { path: { name: 'demo-remote' } },
          body: { scopes: ['read'], noScope: true },
        },
      },
      {
        method: 'DELETE',
        path: '/api/v1/mcp/servers/{name}/auth',
        init: { params: { path: { name: 'demo-remote' } } },
      },
    ])
  })
})
