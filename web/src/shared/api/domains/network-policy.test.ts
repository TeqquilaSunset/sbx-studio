// Тесты домена глобальной политики (T-3.2.4): HTTP-реализация — маршруты
// и тела запросов, разворачивание ошибки; заглушка — отказ `sbx.demo_no_record`
// в демо и 503 `system.no_sbx` в ограниченном режиме.

import type { Client } from 'openapi-fetch'
import { describe, expect, it } from 'vitest'

import { ApiError } from '../errors'
import type { Operation } from '../contracts'
import type { paths } from '../schema'
import {
  createHttpNetworkPolicyApi,
  createMockNetworkPolicyApi,
} from './network-policy'
import type { PolicyMode } from './network-policy'

const OPERATION: Operation = {
  id: 'op-policy',
  type: 'policy.init',
  status: 'running',
  title: { code: 'op.policy.init', params: { mode: 'balanced' } },
  object: null,
  queueClass: 'policy',
  createdAt: '2026-12-20T10:00:00.000Z',
  startedAt: '2026-12-20T10:00:00.000Z',
  finishedAt: null,
  steps: [],
  progress: null,
  cancellable: false,
  logSize: 0,
  logLines: 0,
  error: null,
}

interface Call {
  method: 'GET' | 'POST'
  path: string
  init?: { body?: unknown }
}

interface CallResult {
  data?: unknown
  error?: unknown
  response: Response
}

const REFRESH_OPERATION: Operation = {
  ...OPERATION,
  id: 'op-policy-refresh',
  type: 'policy.refresh',
  title: { code: 'op.policy.refresh', params: {} },
}

describe('createHttpNetworkPolicyApi', () => {
  function makeClient(response?: { status: number; body: unknown }) {
    const calls: Call[] = []
    const client = {
      POST: async (
        path: string,
        init?: { body?: unknown },
      ): Promise<CallResult> => {
        calls.push({ method: 'POST', path, init })
        if (response) {
          return {
            error: response.body,
            response: new Response(null, { status: response.status }),
          }
        }
        return {
          data: path.endsWith('/mode') ? OPERATION : REFRESH_OPERATION,
          response: new Response(null, { status: 202 }),
        }
      },
    } as unknown as Client<paths>
    return { calls, client }
  }

  const unwrap = async <T>(call: () => Promise<CallResult>): Promise<T> => {
    const { data, error, response } = await call()
    if (error !== undefined || !response.ok) {
      throw new ApiError(response.status, error as never)
    }
    return data as T
  }

  it('смена режима подаётся маршрутом POST /network/policy/mode с телом {mode}', async () => {
    const { calls, client } = makeClient()
    const api = createHttpNetworkPolicyApi({ client, unwrap })

    const operation = await api.changePolicyMode('balanced')

    expect(operation.type).toBe('policy.init')
    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/api/v1/network/policy/mode',
        init: { body: { mode: 'balanced' } },
      },
    ])
  })

  it('применение правил подаётся маршрутом POST /network/policy/refresh без тела', async () => {
    const { calls, client } = makeClient()
    const api = createHttpNetworkPolicyApi({ client, unwrap })

    const operation = await api.refreshPolicy()

    expect(operation.type).toBe('policy.refresh')
    expect(calls).toEqual([
      { method: 'POST', path: '/api/v1/network/policy/refresh' },
    ])
  })

  it('недопустимый режим — 400 network.policy_mode_invalid разворачивается в ApiError', async () => {
    const { client } = makeClient({
      status: 400,
      body: { code: 'network.policy_mode_invalid', params: { mode: 'x' } },
    })
    const api = createHttpNetworkPolicyApi({ client, unwrap })

    await expect(
      api.changePolicyMode('balanced' as PolicyMode),
    ).rejects.toMatchObject({
      status: 400,
      body: { code: 'network.policy_mode_invalid' },
    })
  })
})

describe('createMockNetworkPolicyApi', () => {
  it('в демо оба действия отказывают sbx.demo_no_record', async () => {
    const api = createMockNetworkPolicyApi()

    await expect(api.changePolicyMode('deny-all')).rejects.toMatchObject({
      status: 409,
      body: { code: 'sbx.demo_no_record' },
    })
    await expect(api.refreshPolicy()).rejects.toMatchObject({
      body: { code: 'sbx.demo_no_record' },
    })
  })

  it('в ограниченном режиме — 503 system.no_sbx', async () => {
    const api = createMockNetworkPolicyApi({ noSbx: true })

    await expect(api.changePolicyMode('deny-all')).rejects.toMatchObject({
      status: 503,
      body: { code: 'system.no_sbx' },
    })
    await expect(api.refreshPolicy()).rejects.toMatchObject({
      status: 503,
      body: { code: 'system.no_sbx' },
    })
  })
})
