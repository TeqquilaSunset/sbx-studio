// Тесты домена песочниц: заглушка (записи, действия недоступны) и HTTP-реализация
// (пути, тела, параметры).

import type { Client } from 'openapi-fetch'
import { describe, expect, it } from 'vitest'

import { ApiError } from '../errors'
import type { ErrorBody, Operation, PortCheck, PortMapping } from '../contracts'
import type { paths } from '../schema'
import { createHttpSandboxesApi, createMockSandboxesApi } from './sandboxes'

const OPERATION: Operation = {
  id: 'op_1',
  type: 'sandbox.create',
  status: 'queued',
  title: { code: 'op.sandbox.create', params: { name: 'demo' } },
  object: 'demo',
  queueClass: null,
  createdAt: '2026-12-16T10:00:00.000Z',
  startedAt: null,
  finishedAt: null,
  steps: [],
  progress: null,
  cancellable: true,
  logSize: 0,
  logLines: 0,
  error: null,
}

const PORT: PortMapping = {
  hostIp: '127.0.0.1',
  hostPort: 14096,
  sandboxPort: 4096,
  protocol: 'tcp4',
  inactive: false,
}

const PORT_CHECK: PortCheck = {
  reachable: true,
  statusCode: 200,
  error: null,
}

describe('createMockSandboxesApi', () => {
  it('читает список, карточку и порты из записей, действия недоступны', async () => {
    const api = createMockSandboxesApi()

    expect((await api.listSandboxes()).map((item) => item.name)).toEqual([
      'dotnet10',
      'sbx-kit-builder',
    ])
    expect((await api.getSandbox('dotnet10')).state).toBe('stopped')
    expect(await api.listSandboxPorts('dotnet10')).toEqual([
      {
        hostIp: '127.0.0.1',
        hostPort: 4096,
        sandboxPort: 4096,
        protocol: 'tcp4',
        inactive: true,
      },
    ])
    await expect(api.getSandbox('ghost')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'sandbox.not_found',
    )

    const actions: Array<() => Promise<unknown>> = [
      () => api.createSandbox({ name: 'demo' }),
      () => api.startSandbox('demo'),
      () => api.stopSandbox('demo'),
      () => api.restartSandbox('demo'),
      () => api.removeSandbox('demo', { confirmName: 'demo' }),
      () => api.publishPort('demo', { sandboxPort: 4096 }),
      () => api.unpublishPort('demo', 14096),
      () => api.checkPort('demo', 14096),
      () => api.submitCleanup({ names: ['dotnet10'] }),
    ]
    for (const action of actions) {
      await expect(action()).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiError &&
          error.status === 409 &&
          error.body.code === 'sbx.demo_no_record',
      )
    }
  })

  it('в ограниченном режиме все маршруты отвечают 503 system.no_sbx', async () => {
    const api = createMockSandboxesApi({ noSbx: true })

    const calls: Array<() => Promise<unknown>> = [
      () => api.listSandboxes(),
      () => api.getSandbox('dotnet10'),
      () => api.listSandboxPorts('dotnet10'),
      () => api.createSandbox({ name: 'demo' }),
      () => api.startSandbox('demo'),
      () => api.stopSandbox('demo'),
      () => api.restartSandbox('demo'),
      () => api.removeSandbox('demo', {}),
      () => api.publishPort('demo', { sandboxPort: 4096 }),
      () => api.unpublishPort('demo', 14096),
      () => api.checkPort('demo', 14096),
      () => api.cleanupPreview(),
      () => api.submitCleanup({ names: ['dotnet10'] }),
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

  it('очистка остановленных: предпросмотр с защищённой системной и удаление выбранных (T-3.9.10)', async () => {
    const recorded: Operation[] = []
    const api = createMockSandboxesApi({
      interactive: true,
      recordOperation: (operation) => recorded.push(operation),
    })

    const preview = await api.cleanupPreview()
    const dotnet = preview.items.find((item) => item.name === 'dotnet10')
    const builder = preview.items.find(
      (item) => item.name === 'sbx-kit-builder',
    )
    expect(dotnet).toMatchObject({
      name: 'dotnet10',
      system: false,
      removable: true,
    })
    expect(builder).toMatchObject({
      name: 'sbx-kit-builder',
      system: true,
      removable: false,
    })

    const operation = await api.submitCleanup({ names: ['dotnet10'] })
    expect(operation.type).toBe('sandbox.cleanup')
    expect(operation.title).toEqual({ code: 'op.sandbox.cleanup', params: {} })
    expect(operation.status).toBe('succeeded')
    expect(recorded.map((item) => item.type)).toEqual(['sandbox.cleanup'])
    expect((await api.listSandboxes()).map((item) => item.name)).toEqual([
      'sbx-kit-builder',
    ])

    const failed = await api.submitCleanup({ names: ['sbx-kit-builder'] })
    expect(failed.status).toBe('failed')
    expect(failed.error?.code).toBe('sandbox.cleanup_failed')
    expect(failed.error?.params).toEqual({ failed: 1, total: 1 })
  })

  it('редактируемая заглушка e2e меняет состояние и записывает операции', async () => {
    const recorded: Operation[] = []
    const api = createMockSandboxesApi({
      interactive: true,
      recordOperation: (operation) => recorded.push(operation),
    })

    const created = await api.createSandbox({
      name: 'demo',
      template: 'docker.io/library/dotnet10:1.0.0',
      workspaces: ['C:/work'],
    })
    expect(created.status).toBe('succeeded')
    expect(recorded.map((item) => item.type)).toEqual(['sandbox.create'])
    expect((await api.listSandboxes()).map((item) => item.name)).toContain(
      'demo',
    )
    const info = await api.getSandbox('demo')
    expect(info.state).toBe('running')
    expect(info.workspace).toBe('C:/work')

    const stopped = await api.stopSandbox('demo')
    expect(stopped.status).toBe('succeeded')
    expect((await api.getSandbox('demo')).state).toBe('stopped')
    await api.startSandbox('demo')
    await api.restartSandbox('demo')
    expect((await api.getSandbox('demo')).state).toBe('running')

    const published = await api.publishPort('demo', {
      sandboxPort: 4096,
      hostPort: 14096,
    })
    expect(published).toEqual([
      {
        hostIp: '127.0.0.1',
        hostPort: 14096,
        sandboxPort: 4096,
        protocol: 'tcp4',
        inactive: false,
      },
    ])
    expect(await api.checkPort('demo', 14096)).toEqual({
      reachable: true,
      statusCode: 200,
      error: null,
    })
    expect(await api.unpublishPort('demo', 14096)).toEqual([])
    expect(await api.checkPort('demo', 14096)).toMatchObject({
      reachable: false,
    })

    const mismatch = await api.removeSandbox('demo', {
      confirmName: 'other',
    })
    expect(mismatch.status).toBe('failed')
    expect(mismatch.error?.code).toBe('sandbox.name_mismatch')
    const removed = await api.removeSandbox('demo', { confirmName: 'demo' })
    expect(removed.status).toBe('succeeded')
    expect((await api.listSandboxes()).map((item) => item.name)).not.toContain(
      'demo',
    )
    expect(recorded.length).toBeGreaterThanOrEqual(6)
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

describe('createHttpSandboxesApi', () => {
  function makeClient() {
    const calls: Call[] = []
    const post = async (
      path: string,
      init?: Call['init'],
    ): Promise<CallResult> => {
      calls.push({ method: 'POST', path, init })
      if (path === '/api/v1/sandboxes/{name}/ports') {
        return { data: [PORT], response: new Response() }
      }
      return { data: OPERATION, response: new Response() }
    }
    const del = async (
      path: string,
      init?: Call['init'],
    ): Promise<CallResult> => {
      calls.push({ method: 'DELETE', path, init })
      return { data: [PORT], response: new Response() }
    }
    const get = async (
      path: string,
      init?: Call['init'],
    ): Promise<CallResult> => {
      calls.push({ method: 'GET', path, init })
      if (path.endsWith('/check')) {
        return { data: PORT_CHECK, response: new Response() }
      }
      if (path === '/api/v1/sandboxes/cleanup') {
        return { data: { items: [] }, response: new Response() }
      }
      return { data: [], response: new Response() }
    }
    const client = {
      GET: get,
      POST: post,
      DELETE: del,
    } as unknown as Client<paths>
    const unwrap = async <T>(call: () => Promise<CallResult>): Promise<T> => {
      const result = await call()
      if (result.error !== undefined) {
        throw new ApiError(result.response.status, result.error as ErrorBody)
      }
      return result.data as T
    }
    return { client, calls, unwrap }
  }

  it('ходит в создание, действия и порты с путями и телами', async () => {
    const { client, calls, unwrap } = makeClient()
    const api = createHttpSandboxesApi({ client, unwrap })

    await api.createSandbox({
      name: 'demo',
      workspaces: ['C:/work'],
      env: { A: '1' },
    })
    await api.startSandbox('demo')
    await api.stopSandbox('demo')
    await api.restartSandbox('demo')
    await api.removeSandbox('demo', { confirmName: 'demo', force: true })
    await api.publishPort('demo', {
      sandboxPort: 4096,
      hostPort: 14096,
      protocol: 'tcp',
    })
    await api.unpublishPort('demo', 14096)
    const check = await api.checkPort('demo', 14096)

    expect(check).toEqual(PORT_CHECK)
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /api/v1/sandboxes',
      'POST /api/v1/sandboxes/{name}/start',
      'POST /api/v1/sandboxes/{name}/stop',
      'POST /api/v1/sandboxes/{name}/restart',
      'POST /api/v1/sandboxes/{name}/remove',
      'POST /api/v1/sandboxes/{name}/ports',
      'DELETE /api/v1/sandboxes/{name}/ports/{host_port}',
      'GET /api/v1/sandboxes/{name}/ports/{host_port}/check',
    ])
    expect(calls[0]?.init?.body).toEqual({
      name: 'demo',
      workspaces: ['C:/work'],
      env: { A: '1' },
    })
    expect(calls[1]?.init?.params).toEqual({ path: { name: 'demo' } })
    expect(calls[4]?.init?.body).toEqual({ confirmName: 'demo', force: true })
    expect(calls[5]?.init?.body).toEqual({
      sandboxPort: 4096,
      hostPort: 14096,
      protocol: 'tcp',
    })
    expect(calls[6]?.init?.params).toEqual({
      path: { name: 'demo', host_port: 14096 },
    })
    expect(calls[7]?.init?.params).toEqual({
      path: { name: 'demo', host_port: 14096 },
    })
  })

  it('очистка: предпросмотр и подача операции с именами песочниц', async () => {
    const { client, calls, unwrap } = makeClient()
    const api = createHttpSandboxesApi({ client, unwrap })

    expect(await api.cleanupPreview()).toEqual({ items: [] })
    const operation = await api.submitCleanup({ names: ['a', 'b'] })

    expect(operation).toEqual(OPERATION)
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /api/v1/sandboxes/cleanup',
      'POST /api/v1/sandboxes/cleanup',
    ])
    expect(calls[1]?.init?.body).toEqual({ names: ['a', 'b'] })
  })
})
