// Тесты домена входящих разрешений (FR-NET-08, T-3.2.1): заглушка
// (демо-запросы, отказ ответа в демо, изменяемый сценарий e2e) и
// HTTP-реализация (пути, тело ответа, разбор ошибок).

import type { Client } from 'openapi-fetch'
import { describe, expect, it, vi } from 'vitest'

import { ApiError } from '../errors'
import type { ErrorBody } from '../contracts'
import type { paths } from '../schema'
import {
  createHttpNetworkApprovalsApi,
  createMockNetworkApprovalsApi,
} from './network-approvals'

describe('createMockNetworkApprovalsApi — демо-режим', () => {
  it('отдаёт два демо-запроса с вариантами allow и dismiss', async () => {
    const api = createMockNetworkApprovalsApi({ demo: true })

    const approvals = await api.listApprovals()

    expect(approvals.map((item) => item.id)).toEqual([
      'network:demo-1',
      'network:demo-2',
    ])
    expect(approvals[0]?.sandbox).toBe('demo-tls')
    expect(approvals[0]?.title).toBe('api.example.com:443')
    expect(approvals[0]?.options.map((option) => option.id)).toEqual([
      'allow',
      'dismiss',
    ])
    expect(approvals[1]?.title).toBe('GET blocked.example.com:443/v1/data')
  })

  it('копия списка: изменение ответа не меняет данные заглушки', async () => {
    const api = createMockNetworkApprovalsApi({ demo: true })

    const first = await api.listApprovals()
    first[0]!.title = 'changed'
    first[0]!.options.push({ id: 'extra', label: 'Extra' })

    const second = await api.listApprovals()
    expect(second[0]?.title).toBe('api.example.com:443')
    expect(second[0]?.options.map((option) => option.id)).toEqual([
      'allow',
      'dismiss',
    ])
  })

  it('карточка отдаёт подробности, неизвестный запрос — 404 approval_not_found', async () => {
    const api = createMockNetworkApprovalsApi({ demo: true })

    const detail = await api.readApproval('network:demo-2')
    expect(detail.method).toBe('GET')
    expect(detail.path).toBe('/v1/data')
    expect(detail.resourceType).toBe('http')

    await expect(api.readApproval('network:missing')).rejects.toMatchObject({
      status: 404,
      body: { code: 'network.approval_not_found' },
    } satisfies { status: number; body: Partial<ErrorBody> })
  })

  it('ответ в демо отказом sbx.demo_no_record', async () => {
    const api = createMockNetworkApprovalsApi({ demo: true })

    await expect(
      api.respondApproval('network:demo-1', 'allow'),
    ).rejects.toMatchObject({
      status: 409,
      body: { code: 'sbx.demo_no_record' },
    } satisfies { status: number; body: Partial<ErrorBody> })
  })
})

describe('createMockNetworkApprovalsApi — ограниченный режим', () => {
  it('без sbx все три маршрута отвечают 503 system.no_sbx', async () => {
    const api = createMockNetworkApprovalsApi({ noSbx: true })

    await expect(api.listApprovals()).rejects.toMatchObject({
      status: 503,
      body: { code: 'system.no_sbx' },
    } satisfies { status: number; body: Partial<ErrorBody> })
    await expect(api.readApproval('network:demo-1')).rejects.toMatchObject({
      status: 503,
      body: { code: 'system.no_sbx' },
    } satisfies { status: number; body: Partial<ErrorBody> })
    await expect(
      api.respondApproval('network:demo-1', 'allow'),
    ).rejects.toMatchObject({
      status: 503,
      body: { code: 'system.no_sbx' },
    } satisfies { status: number; body: Partial<ErrorBody> })
  })
})

describe('createMockNetworkApprovalsApi — сценарий e2e «approvals»', () => {
  it('список стартует пустым, pushDemoApproval добавляет запрос и оповещает', async () => {
    const notify = vi.fn()
    const api = createMockNetworkApprovalsApi({ mutable: true, notify })

    expect(await api.listApprovals()).toEqual([])

    const pushed = api.pushDemoApproval('network:demo-1')
    expect(pushed.sandbox).toBe('demo-tls')
    expect(notify).toHaveBeenCalledTimes(1)
    expect((await api.listApprovals()).map((item) => item.id)).toEqual([
      'network:demo-1',
    ])
    // Повторный push тот же запрос не дублирует
    api.pushDemoApproval('network:demo-1')
    expect(await api.listApprovals()).toHaveLength(1)
  })

  it('ответ удаляет запрос, рассылает событие и играет операцию policy.approval', async () => {
    const notify = vi.fn()
    const api = createMockNetworkApprovalsApi({ mutable: true, notify })
    api.pushDemoApproval('network:demo-1')
    notify.mockClear()

    const operation = await api.respondApproval('network:demo-1', 'allow')

    expect(operation.type).toBe('policy.approval')
    expect(operation.status).toBe('succeeded')
    expect(operation.steps?.map((step) => step.id)).toEqual([
      'respond',
      'verify',
    ])
    expect(notify).toHaveBeenCalledTimes(1)
    expect(await api.listApprovals()).toEqual([])

    // Повторный ответ на снятый запрос — 409 network.approval_expired
    await expect(
      api.respondApproval('network:demo-1', 'allow'),
    ).rejects.toMatchObject({
      status: 409,
      body: { code: 'network.approval_expired' },
    } satisfies { status: number; body: Partial<ErrorBody> })
  })

  it('неизвестный вариант ответа — 400 approval_option_unknown', async () => {
    const api = createMockNetworkApprovalsApi({ mutable: true })
    api.pushDemoApproval('network:demo-1')

    await expect(
      api.respondApproval('network:demo-1', 'sudo'),
    ).rejects.toMatchObject({
      status: 400,
      body: { code: 'network.approval_option_unknown' },
    } satisfies { status: number; body: Partial<ErrorBody> })
    // Запрос остался в списке
    expect(await api.listApprovals()).toHaveLength(1)
  })
})

// ——— HTTP-реализация: пути, тело ответа, разбор ошибок ——————————————————————

interface CallResult {
  data?: unknown
  error?: unknown
  response: Response
}

interface Call {
  method: string
  path: string
  init?: Record<string, unknown>
}

const VIEW = {
  id: 'network:abc',
  sandbox: 'dotnet10',
  title: 'api.example.com:443',
  detail: 'approval required by policy',
  options: [{ id: 'allow', label: 'Allow' }],
}

function makeClient(result: CallResult) {
  const calls: Call[] = []
  const client = {
    GET: async (path: string, init?: Record<string, unknown>) => {
      calls.push({ method: 'GET', path, init })
      return result
    },
    POST: async (path: string, init?: Record<string, unknown>) => {
      calls.push({ method: 'POST', path, init })
      return result
    },
  }
  const unwrap = async <T>(call: () => Promise<CallResult>): Promise<T> => {
    const { data, error, response } = await call()
    if (error !== undefined || !response.ok) {
      throw new ApiError(response.status, error as ErrorBody)
    }
    return data as T
  }
  return {
    client: client as unknown as Client<paths>,
    unwrap,
    calls,
  }
}

describe('createHttpNetworkApprovalsApi', () => {
  it('список — GET /network/approvals', async () => {
    const { client, unwrap, calls } = makeClient({
      data: [VIEW],
      response: new Response('{}', { status: 200 }),
    })
    const api = createHttpNetworkApprovalsApi({ client, unwrap })

    const approvals = await api.listApprovals()

    expect(approvals).toEqual([VIEW])
    expect(calls).toEqual([
      { method: 'GET', path: '/api/v1/network/approvals', init: undefined },
    ])
  })

  it('карточка — GET /network/approvals/{id} с параметром пути', async () => {
    const { client, unwrap, calls } = makeClient({
      data: VIEW,
      response: new Response('{}', { status: 200 }),
    })
    const api = createHttpNetworkApprovalsApi({ client, unwrap })

    const detail = await api.readApproval('network:abc')

    expect(detail).toEqual(VIEW)
    expect(calls).toEqual([
      {
        method: 'GET',
        path: '/api/v1/network/approvals/{approval_id}',
        init: { params: { path: { approval_id: 'network:abc' } } },
      },
    ])
  })

  it('ответ — POST respond с телом {option}', async () => {
    const operation = { id: 'op-1', type: 'policy.approval' }
    const { client, unwrap, calls } = makeClient({
      data: operation,
      response: new Response('{}', { status: 202 }),
    })
    const api = createHttpNetworkApprovalsApi({ client, unwrap })

    const result = await api.respondApproval('network:abc', 'allow')

    expect(result).toEqual(operation)
    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/api/v1/network/approvals/{approval_id}/respond',
        init: {
          body: { option: 'allow' },
          params: { path: { approval_id: 'network:abc' } },
        },
      },
    ])
  })

  it('ошибка ядра превращается в ApiError со статусом и телом', async () => {
    const body = { code: 'network.approval_expired', params: {} }
    const { client, unwrap } = makeClient({
      error: body,
      response: new Response('error', { status: 409 }),
    })
    const api = createHttpNetworkApprovalsApi({ client, unwrap })

    const error = await api
      .respondApproval('network:abc', 'allow')
      .catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(409)
    expect((error as ApiError).body.code).toBe('network.approval_expired')
  })
})
