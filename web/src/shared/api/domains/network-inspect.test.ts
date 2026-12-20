// Тесты домена проверки сети (T-3.2.2, T-3.2.3, T-3.2.5): HTTP-реализация —
// маршруты и тела запросов, разворачивание ошибки; заглушка — разрешение для
// цели из демо-правил, отказ по умолчанию для прочих, карточка правила из
// демо-правил, пустые профили и ограниченный режим (system.no_sbx).

import type { Client } from 'openapi-fetch'
import { describe, expect, it } from 'vitest'

import { ApiError } from '../errors'
import type { paths } from '../schema'
import {
  createHttpNetworkInspectApi,
  createMockNetworkInspectApi,
  type PolicyCheckBody,
} from './network-inspect'

interface Call {
  method: 'GET' | 'POST'
  path: string
  init?: { body?: unknown; params?: { path?: Record<string, string> } }
}

interface CallResult {
  data?: unknown
  error?: unknown
  response: Response
}

describe('createHttpNetworkInspectApi', () => {
  function makeClient(response?: { status: number; body: unknown }) {
    const calls: Call[] = []
    const client = {
      POST: async (
        path: string,
        init?: { body?: unknown },
      ): Promise<CallResult> => {
        calls.push({ method: 'POST', path, init })
        return respond(response, { allowed: true, target: 'x' })
      },
      GET: async (
        path: string,
        init?: { params?: { path?: Record<string, string> } },
      ): Promise<CallResult> => {
        calls.push({ method: 'GET', path, init })
        const body = path.includes('/profiles')
          ? { profiles: [], rulesUnavailable: false }
          : {
              id: 'rule-1',
              editable: false,
              resources: [],
              httpQuery: [],
            }
        return respond(response, body)
      },
    } as unknown as Client<paths>
    return { calls, client }
  }

  function respond(
    response: { status: number; body: unknown } | undefined,
    okBody: unknown,
  ): CallResult {
    if (response) {
      return {
        error: response.body,
        response: new Response(null, { status: response.status }),
      }
    }
    return { data: okBody, response: new Response(null, { status: 200 }) }
  }

  const unwrap = async <T>(call: () => Promise<CallResult>): Promise<T> => {
    const { data, error, response } = await call()
    if (error !== undefined || !response.ok) {
      throw new ApiError(response.status, error as never)
    }
    return data as T
  }

  it('проверка подаётся маршрутом POST /network/check с телом запроса', async () => {
    const { calls, client } = makeClient()
    const api = createHttpNetworkInspectApi({ client, unwrap })
    const body: PolicyCheckBody = {
      kind: 'http',
      target: 'https://api.example.com/v1/models',
      sandbox: 'dotnet10',
      method: 'POST',
    }

    const view = await api.checkPolicy(body)

    expect(view).toMatchObject({ allowed: true })
    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/api/v1/network/check',
        init: { body },
      },
    ])
  })

  it('подробности правила читаются маршрутом GET /network/rules/{rule_id}', async () => {
    const { calls, client } = makeClient()
    const api = createHttpNetworkInspectApi({ client, unwrap })

    const detail = await api.readRuleDetails('rule-1')

    expect(detail).toMatchObject({ id: 'rule-1' })
    expect(calls).toEqual([
      {
        method: 'GET',
        path: '/api/v1/network/rules/{rule_id}',
        init: { params: { path: { rule_id: 'rule-1' } } },
      },
    ])
  })

  it('профили читаются маршрутом GET /network/profiles', async () => {
    const { calls, client } = makeClient()
    const api = createHttpNetworkInspectApi({ client, unwrap })

    const view = await api.readPolicyProfiles()

    expect(view).toEqual({ profiles: [], rulesUnavailable: false })
    expect(calls).toEqual([{ method: 'GET', path: '/api/v1/network/profiles' }])
  })

  it('отказ службы разворачивается в ApiError с кодом тела', async () => {
    const { client } = makeClient({
      status: 503,
      body: { code: 'network.check_failed', params: { exitCode: 1 } },
    })
    const api = createHttpNetworkInspectApi({ client, unwrap })

    await expect(
      api.checkPolicy({ kind: 'network', target: 'example.com' }),
    ).rejects.toMatchObject({
      status: 503,
      body: { code: 'network.check_failed' },
    })
  })
})

describe('createMockNetworkInspectApi', () => {
  function makeApi(noSbx = false) {
    return createMockNetworkInspectApi({ noSbx })
  }

  it('цель из правил демо-песочницы разрешена с идентификатором правила', async () => {
    const api = makeApi()

    const view = await api.checkPolicy({
      kind: 'network',
      target: 'api.nuget.org',
      sandbox: 'dotnet10',
    })

    expect(view.allowed).toBe(true)
    expect(view.ruleId).toBe('540d9247-af5f-4ad3-8707-b8433336fed4')
    expect(view.context).toBe('sandbox:dotnet10')
    expect(view.resourceValue).toBe('api.nuget.org:443')
    expect(view.denyKind).toBeNull()
  })

  it('прочая цель — отказ по умолчанию (denyKind: implicit) с причиной', async () => {
    const api = makeApi()

    const view = await api.checkPolicy({
      kind: 'network',
      target: 'blocked.example.com:443',
    })

    expect(view.allowed).toBe(false)
    expect(view.denyKind).toBe('implicit')
    expect(view.reason).toContain('default deny')
    expect(view.ruleId).toBeNull()
    expect(view.context).toBe('global')
  })

  it('URL-цель проверяется как HTTP с методом по умолчанию GET', async () => {
    const api = makeApi()

    const view = await api.checkPolicy({
      kind: 'http',
      target: 'https://api.openai.com/v1/models',
    })

    expect(view.kind).toBe('http')
    expect(view.method).toBe('GET')
    expect(view.allowed).toBe(false)
    expect(view.resourceValue).toBe('api.openai.com:443')
  })

  it('карточка правила собирается из демо-правил с командой удаления', async () => {
    const api = makeApi()

    const detail = await api.readRuleDetails(
      '540d9247-af5f-4ad3-8707-b8433336fed4',
    )

    expect(detail).toMatchObject({
      id: '540d9247-af5f-4ad3-8707-b8433336fed4',
      decision: 'allow',
      editable: true,
      sandboxId: 'dotnet10',
      source: 'local',
      scope: 'sandbox:dotnet10',
      status: 'active',
    })
    expect(detail.removeCommand).toContain(
      '--id 540d9247-af5f-4ad3-8707-b8433336fed4',
    )
  })

  it('неизвестное правило — 404 network.rule_not_found', async () => {
    const api = makeApi()

    await expect(api.readRuleDetails('no-such-rule')).rejects.toMatchObject({
      status: 404,
      body: { code: 'network.rule_not_found' },
    })
  })

  it('профили без удалённого управления — пустой список', async () => {
    const api = makeApi()

    const view = await api.readPolicyProfiles()

    expect(view.profiles).toEqual([])
    expect(view.rulesUnavailable).toBe(false)
  })

  it('в ограниченном режиме все чтения — 503 system.no_sbx', async () => {
    const api = makeApi(true)

    await expect(
      api.checkPolicy({ kind: 'network', target: 'example.com' }),
    ).rejects.toMatchObject({ status: 503, body: { code: 'system.no_sbx' } })
    await expect(api.readRuleDetails('rule-1')).rejects.toMatchObject({
      status: 503,
    })
    await expect(api.readPolicyProfiles()).rejects.toMatchObject({
      status: 503,
    })
  })
})
