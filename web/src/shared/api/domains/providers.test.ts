// Тесты домена провайдеров: заглушка (демо-список, переключение недоступно)
// и HTTP-реализация (пути, тела, параметры).

import type { Client } from 'openapi-fetch'
import { describe, expect, it } from 'vitest'

import { ApiError } from '../errors'
import type { ErrorBody, Operation } from '../contracts'
import type { paths } from '../schema'
import { createHttpProvidersApi, createMockProvidersApi } from './providers'

const OPERATION: Operation = {
  id: 'op_1',
  type: 'provider.switch',
  status: 'queued',
  title: {
    code: 'op.provider.switch',
    params: { name: 'corp', sandbox: 'demo' },
  },
  object: 'demo',
  queueClass: 'sandbox:demo',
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

describe('createMockProvidersApi', () => {
  it('отдаёт демо-провайдеров и активного провайдера песочницы', async () => {
    const api = createMockProvidersApi()

    const providers = await api.listProviders()
    expect(providers.map((provider) => provider.name)).toEqual([
      'demo-cloud',
      'demo-local',
    ])
    expect(providers[0]?.secretEnv).toBe('DEMO_CLOUD_API_KEY')
    expect(providers[0]?.keyPresent).toBe(false)
    expect(providers[1]?.local).toBe(true)

    const view = await api.sandboxProvider('demo-provider-cert')
    expect(view.image).toBe('demo-cloud')
    expect(view.keyEnv).toBe('DEMO_CLOUD_API_KEY')
    expect(view.candidates).toEqual(['demo-cloud', 'demo-local'])
    expect(view.agentSupported).toBe(true)
    await expect(api.switchProvider('demo', 'demo-cloud')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.body.code === 'sbx.demo_no_record',
    )
  })

  it('в ограниченном режиме список без ключей, песочница — 503', async () => {
    const api = createMockProvidersApi({ noSbx: true })

    const providers = await api.listProviders()
    expect(providers.every((provider) => provider.keyPresent === null)).toBe(
      true,
    )
    const calls: Array<() => Promise<unknown>> = [
      () => api.sandboxProvider('demo'),
      () => api.switchProvider('demo', null),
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

describe('createHttpProvidersApi', () => {
  function makeClient() {
    const calls: Call[] = []
    const client = {
      GET: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'GET', path, init })
        const data =
          path === '/api/v1/providers'
            ? []
            : {
                current: null,
                image: null,
                keyEnv: null,
                candidates: [],
                agentSupported: true,
                configBroken: false,
              }
        return { data, response: new Response() }
      },
      POST: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'POST', path, init })
        return { data: OPERATION, response: new Response() }
      },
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

  it('ходит в список, состояние песочницы и переключение', async () => {
    const { client, calls, unwrap } = makeClient()
    const api = createHttpProvidersApi({ client, unwrap })

    await api.listProviders()
    await api.sandboxProvider('demo')
    await api.switchProvider('demo', 'corp')
    await api.switchProvider('demo', null)

    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /api/v1/providers',
      'GET /api/v1/sandboxes/{name}/provider',
      'POST /api/v1/sandboxes/{name}/provider',
      'POST /api/v1/sandboxes/{name}/provider',
    ])
    expect(calls[1]?.init?.params).toEqual({ path: { name: 'demo' } })
    expect(calls[2]?.init?.params).toEqual({ path: { name: 'demo' } })
    expect(calls[2]?.init?.body).toEqual({ name: 'corp' })
    expect(calls[3]?.init?.params).toEqual({ path: { name: 'demo' } })
    expect(calls[3]?.init?.body).toEqual({ name: null })
  })
})
