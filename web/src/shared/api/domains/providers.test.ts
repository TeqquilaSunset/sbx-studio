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
      () => api.fetchModels('demo-cloud', 'demo'),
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

  it('загрузка моделей отдаёт модели документа плюс демо-добавки и existing', async () => {
    const api = createMockProvidersApi()

    const fetched = await api.fetchModels('demo-cloud', 'probe')
    expect(fetched.format).toBe('openai')
    expect(fetched.endpoint).toBe('https://api.demo-cloud.test/v1')
    expect(fetched.existing).toEqual(['demo-large', 'demo-fast'])
    expect(fetched.models?.map((model) => model.id)).toEqual([
      'demo-large',
      'demo-fast',
      'demo-model-a',
      'demo-model-b',
    ])
    // unknown — 404 provider.not_found
    await expect(api.fetchModels('unknown', 'probe')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'provider.not_found',
    )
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
            : path === '/api/v1/providers/{name}'
              ? {
                  document: { schema: 1, title: 'Corp' },
                  hash: 'h1',
                  modifiedAt: '2026-12-16T10:00:00.000Z',
                }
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
      PUT: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'PUT', path, init })
        return {
          data: {
            document: { schema: 1, title: 'Corp' },
            hash: 'h2',
            modifiedAt: '2026-12-16T10:05:00.000Z',
          },
          response: new Response(),
        }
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
    await api.readProvider('corp')
    await api.saveProvider('corp', { schema: 1, title: 'Corp' }, 'h1')
    await api.saveProvider('fresh', { schema: 1, title: 'Fresh' })
    await api.sandboxProvider('demo')
    await api.switchProvider('demo', 'corp')
    await api.switchProvider('demo', null)

    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /api/v1/providers',
      'GET /api/v1/providers/{name}',
      'PUT /api/v1/providers/{name}',
      'PUT /api/v1/providers/{name}',
      'GET /api/v1/sandboxes/{name}/provider',
      'POST /api/v1/sandboxes/{name}/provider',
      'POST /api/v1/sandboxes/{name}/provider',
    ])
    expect(calls[1]?.init?.params).toEqual({ path: { name: 'corp' } })
    expect(calls[2]?.init?.params).toEqual({ path: { name: 'corp' } })
    expect(calls[2]?.init?.body).toEqual({
      document: { schema: 1, title: 'Corp' },
      baseHash: 'h1',
    })
    expect(calls[3]?.init?.params).toEqual({ path: { name: 'fresh' } })
    expect(calls[3]?.init?.body).toEqual({
      document: { schema: 1, title: 'Fresh' },
    })
    expect(calls[4]?.init?.params).toEqual({ path: { name: 'demo' } })
    expect(calls[5]?.init?.params).toEqual({ path: { name: 'demo' } })
    expect(calls[5]?.init?.body).toEqual({ name: 'corp' })
    expect(calls[6]?.init?.params).toEqual({ path: { name: 'demo' } })
    expect(calls[6]?.init?.body).toEqual({ name: null })
  })

  it('загрузка моделей идёт на models/fetch с телом {sandbox}', async () => {
    const calls: Call[] = []
    const fetched = {
      models: [{ id: 'm1', ownedBy: null }],
      existing: [],
      format: 'openai',
      endpoint: 'https://api.example.test/v1',
    }
    const client = {
      POST: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'POST', path, init })
        return { data: fetched, response: new Response() }
      },
    } as unknown as Client<paths>
    const unwrap = async <T>(call: () => Promise<CallResult>): Promise<T> => {
      const result = await call()
      if (result.error !== undefined) {
        throw new ApiError(result.response.status, result.error as ErrorBody)
      }
      return result.data as T
    }
    const api = createHttpProvidersApi({ client, unwrap })

    await expect(api.fetchModels('corp', 'demo')).resolves.toEqual(fetched)
    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/api/v1/providers/{name}/models/fetch',
        init: {
          credentials: 'same-origin',
          params: { path: { name: 'corp' } },
          body: { sandbox: 'demo' },
        },
      },
    ])
  })
})

describe('createMockProvidersApi — документы и переключение', () => {
  it('в демо читает документы, но сохранять не даёт', async () => {
    const api = createMockProvidersApi()
    const envelope = await api.readProvider('demo-cloud')
    const document = envelope.document as {
      title: string
      auth: { secret: { host: string; env: string } }
    }
    expect(document.title).toBe('Демо-облако')
    expect(document.auth.secret.host).toBe('api.demo-cloud.test')
    expect(document.auth.secret.env).toBe('DEMO_CLOUD_API_KEY')
    await expect(api.readProvider('ghost')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'provider.not_found',
    )
    await expect(
      api.saveProvider('demo-cloud', { schema: 1, title: 'X', endpoint: 'x' }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.body.code === 'sbx.demo_no_record',
    )
  })

  it('в редактируемой заглушке сохраняет с проверкой и хешем', async () => {
    const api = createMockProvidersApi({ interactive: true })
    const document = {
      schema: 1,
      title: 'E2E Provider',
      endpoint: 'https://api.e2e.test/v1',
      auth: { secret: { host: 'api.e2e.test', env: 'E2E_API_KEY' } },
      network: { groups: [], hostServices: ['localhost:11434'] },
      certificates: ['demo-ca'],
      models: [
        { id: 'model-a', title: 'Model A', context: 8192, output: 2048 },
      ],
      defaultModel: 'model-a',
      agent: { opencode: { name: 'E2E', npm: '@e2e/sdk' } },
    }
    const created = await api.saveProvider('e2e-provider', document)
    expect(created.hash).toMatch(/^mock-/)
    const listed = await api.listProviders()
    expect(listed.map((item) => item.name)).toEqual([
      'demo-cloud',
      'demo-local',
      'e2e-provider',
    ])
    const e2e = listed.find((item) => item.name === 'e2e-provider')
    expect(e2e).toMatchObject({
      title: 'E2E Provider',
      endpoint: 'https://api.e2e.test/v1',
      secretEnv: 'E2E_API_KEY',
      defaultModel: 'model-a',
      images: [],
      certificates: ['demo-ca'],
    })
    expect(e2e?.models).toEqual([
      { id: 'model-a', title: 'Model A', context: 8192, output: 2048 },
    ])

    await expect(
      api.saveProvider('e2e-provider', { ...document, title: 'Changed' }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.body.code === 'library.file_changed',
    )
    const updated = await api.saveProvider(
      'e2e-provider',
      { ...document, title: 'Changed' },
      created.hash,
    )
    expect((updated.document as { title: string }).title).toBe('Changed')

    await expect(api.saveProvider('bad_name', document)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.body.code === 'provider.name_invalid',
    )
    await expect(
      api.saveProvider('missing-title', { ...document, title: '' }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.body.code === 'library.validation_failed' &&
        (error.body.details ?? []).some((detail) => detail.key === 'title'),
    )
    await expect(
      api.saveProvider('unknown-default', {
        ...document,
        defaultModel: 'ghost',
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.body.code === 'library.validation_failed' &&
        (error.body.details ?? []).some(
          (detail) => detail.code === 'provider.default_model_unknown',
        ),
    )
  })

  it('переключение имитирует шаги операции и отказ provider.key_missing', async () => {
    const api = createMockProvidersApi({ interactive: true })
    const initial = await api.sandboxProvider('demo-provider-cert')
    expect(initial).toMatchObject({
      current: null,
      image: 'demo-cloud',
      keyEnv: 'DEMO_CLOUD_API_KEY',
    })

    const switched = await api.switchProvider(
      'demo-provider-cert',
      'demo-local',
    )
    expect(switched.type).toBe('provider.switch')
    expect(switched.status).toBe('succeeded')
    expect(switched.title).toEqual({
      code: 'op.provider.switch',
      params: { name: 'demo-local', sandbox: 'demo-provider-cert' },
    })
    expect((switched.steps ?? []).map((step) => step.id)).toEqual([
      'check',
      'rules',
      'key',
      'config',
      'verify',
    ])
    expect(
      (switched.steps ?? []).every((step) => step.status !== 'failed'),
    ).toBe(true)
    const after = await api.sandboxProvider('demo-provider-cert')
    expect(after.current).toBe('demo-local')
    expect(after.keyEnv).toBeNull()

    const reverted = await api.switchProvider('demo-provider-cert', null)
    expect(reverted.status).toBe('succeeded')
    expect((await api.sandboxProvider('demo-provider-cert')).current).toBeNull()

    const failed = await api.switchProvider('fresh-sandbox', 'demo-cloud')
    expect(failed.status).toBe('failed')
    expect(failed.error).toMatchObject({
      code: 'provider.key_missing',
      params: { provider: 'demo-cloud', env: 'DEMO_CLOUD_API_KEY' },
      hints: ['provider.hint.recreate_sandbox'],
    })
    const failedStep = (failed.steps ?? []).find((step) => step.id === 'key')
    expect(failedStep?.status).toBe('failed')

    const missing = await api.switchProvider('fresh-sandbox', 'ghost')
    expect(missing.status).toBe('failed')
    expect(missing.error?.code).toBe('provider.not_found')

    const unknownSandbox = await api.sandboxProvider('fresh-sandbox')
    expect(unknownSandbox.agentSupported).toBe(true)
  })
})
