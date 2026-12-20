// Тесты домена ключей: заглушка (запись secret-ls.json, действия недоступны)
// и HTTP-реализация (пути, тела, отдельное поле value).

import type { Client } from 'openapi-fetch'
import { describe, expect, it } from 'vitest'

import { ApiError } from '../errors'
import type { ErrorBody, Operation } from '../contracts'
import type { paths } from '../schema'
import { createHttpSecretsApi, createMockSecretsApi } from './secrets'

const OPERATION: Operation = {
  id: 'op_1',
  type: 'secret.set',
  status: 'queued',
  title: { code: 'op.secret.set', params: { env: 'API_KEY' } },
  object: 'API_KEY',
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

const VALUE = 'sk-secret-MARKER-web-1234567890'

describe('createMockSecretsApi', () => {
  it('отдаёт список из записи secret-ls.json и фильтрует по песочнице', async () => {
    const secrets = createMockSecretsApi()

    const view = await secrets.listSecrets()
    expect(view.service).toEqual([
      {
        scope: 'global',
        type: 'service',
        name: 'sbxstudio-probe-ch03',
        maskedValue: '(stored)',
      },
    ])
    expect(view.custom).toEqual([])
    expect(view.shadowedServices).toEqual([])
    expect(view.envOnlyCount).toBe(0)
    const filtered = await secrets.listSecrets('demo')
    expect(filtered.service).toEqual([])
    expect(filtered.custom).toEqual([])
  })

  it('меняющие действия в демо недоступны', async () => {
    const secrets = createMockSecretsApi()
    const calls: Array<() => Promise<unknown>> = [
      () =>
        secrets.setSecret(
          { hosts: ['api.example.com'], env: 'API_KEY' },
          VALUE,
        ),
      () => secrets.removeSecret({ env: 'API_KEY' }),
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

  it('в ограниченном режиме все маршруты отвечают 503 system.no_sbx', async () => {
    const secrets = createMockSecretsApi({ noSbx: true })
    const calls: Array<() => Promise<unknown>> = [
      () => secrets.listSecrets(),
      () => secrets.setSecret({ hosts: ['a.example.com'], env: 'A' }, VALUE),
      () => secrets.removeSecret({ env: 'A' }),
      () => secrets.checkKey('demo', { env: 'A' }),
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

  it('проверка ключа требует ровно одно поле цели', async () => {
    const secrets = createMockSecretsApi()
    await expect(secrets.checkKey('demo', {})).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.body.code === 'secret.target_required',
    )
    await expect(
      secrets.checkKey('demo', { provider: 'corp', env: 'API_KEY' }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.body.code === 'secret.target_ambiguous',
    )
  })

  it('демо-вердикт по имени песочницы: шаги и данные вердикта', async () => {
    const secrets = createMockSecretsApi()
    const cases: Array<{
      sandbox: string
      verdict: string
      httpCode: number
    }> = [
      { sandbox: 'probe-badkey', verdict: 'invalid', httpCode: 401 },
      { sandbox: 'probe-closednet', verdict: 'network', httpCode: 403 },
      { sandbox: 'probe-nodns', verdict: 'unresolved', httpCode: 0 },
      { sandbox: 'probe-fine', verdict: 'ok', httpCode: 200 },
    ]
    for (const item of cases) {
      const operation = await secrets.checkKey(item.sandbox, {
        env: 'API_KEY',
      })
      expect(operation.type).toBe('secret.check')
      expect(operation.title).toEqual({
        code: 'op.secret.check',
        params: { target: 'API_KEY' },
      })
      expect(operation.steps?.map((step) => step.id)).toEqual([
        'check',
        'request',
        'verdict',
      ])
      const checkDetail = (operation.steps?.[0]?.detail ?? {}) as {
        target?: Record<string, string>
      }
      expect(checkDetail.target).toEqual({
        kind: 'custom',
        name: 'API_KEY',
        env: 'API_KEY',
      })
      expect(operation.steps?.[1]?.detail).toEqual({
        httpCode: item.httpCode,
      })
      expect(operation.steps?.[2]?.detail).toEqual({
        verdict: item.verdict,
        httpCode: item.httpCode,
      })
    }
    // Цель-провайдер попадает в шаг check с видом provider
    const providerCheck = await secrets.checkKey('probe-fine', {
      provider: 'corp',
    })
    expect((providerCheck.steps?.[0]?.detail ?? {})['target']).toEqual({
      kind: 'provider',
      name: 'corp',
    })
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

describe('createHttpSecretsApi', () => {
  it('получает список и отправляет ключ отдельным полем value', async () => {
    const calls: Call[] = []
    const client = {
      GET: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'GET', path, init })
        return {
          data: {
            service: [],
            custom: [],
            shadowedServices: [],
            envOnlyCount: 0,
          },
          response: new Response(),
        }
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
    const secrets = createHttpSecretsApi({ client, unwrap })

    await secrets.listSecrets()
    await secrets.listSecrets('demo')
    const request = {
      hosts: ['api.example.com', '*.example.org'],
      env: 'API_KEY',
      headers: ['X-Api-Key'],
      sandbox: 'demo',
      placeholder: 'ph-1',
    }
    expect(await secrets.setSecret(request, VALUE)).toEqual(OPERATION)
    expect(
      await secrets.removeSecret({ env: 'API_KEY', sandbox: 'demo' }),
    ).toEqual(OPERATION)
    // Проверка ключа (FR-SEC-05): тело — ровно одно поле цели
    expect(await secrets.checkKey('demo', { env: 'API_KEY' })).toEqual(
      OPERATION,
    )

    expect(calls).toEqual([
      {
        method: 'GET',
        path: '/api/v1/secrets',
        init: { params: { query: {} } },
      },
      {
        method: 'GET',
        path: '/api/v1/secrets',
        init: { params: { query: { sandbox: 'demo' } } },
      },
      {
        method: 'POST',
        path: '/api/v1/secrets',
        // Без источника в запросе ядро получает умолчание контракта — `value`.
        init: { body: { ...request, source: 'value', value: VALUE } },
      },
      {
        method: 'POST',
        path: '/api/v1/secrets/remove',
        init: { body: { env: 'API_KEY', sandbox: 'demo' } },
      },
      {
        method: 'POST',
        path: '/api/v1/sandboxes/{sandbox}/key-check',
        init: {
          params: { path: { sandbox: 'demo' } },
          body: { env: 'API_KEY' },
        },
      },
    ])
  })

  it('передаёт ошибку ядра как ApiError', async () => {
    const error: ErrorBody = {
      code: 'system.no_sbx',
      params: {},
      technical: 'no sbx',
      details: [],
      hints: [],
      output: '',
    }
    const client = {
      GET: async (): Promise<CallResult> => ({
        error,
        response: new Response(null, { status: 503 }),
      }),
    } as unknown as Client<paths>
    const unwrap = async <T>(call: () => Promise<CallResult>): Promise<T> => {
      const result = await call()
      if (result.error !== undefined) {
        throw new ApiError(result.response.status, result.error as ErrorBody)
      }
      return result.data as T
    }
    const secrets = createHttpSecretsApi({ client, unwrap })

    await expect(secrets.listSecrets()).rejects.toSatisfy(
      (caught: unknown) =>
        caught instanceof ApiError &&
        caught.status === 503 &&
        caught.body.code === 'system.no_sbx',
    )
  })
})
