// Тесты домена обслуживания (T-3.6.5, T-3.6.8, T-3.6.6): HTTP-реализация —
// маршруты и тела запросов, разворачивание ошибки; заглушка — шаги операций,
// сценарий «обновления нет» с выводом CLI и отказ без демона.

import type { Client } from 'openapi-fetch'
import { describe, expect, it } from 'vitest'

import { ApiError } from '../errors'
import type { Operation } from '../contracts'
import type { paths } from '../schema'
import { createHttpMaintenanceApi, type ResetBody } from './maintenance'
import { createMockMaintenanceApi } from '../mock/maintenance'

const OPERATION: Operation = {
  id: 'op-maint-1',
  type: 'system.logout',
  status: 'running',
  title: { code: 'op.system.logout', params: {} },
  object: null,
  queueClass: null,
  createdAt: '2026-12-19T10:00:00.000Z',
  startedAt: '2026-12-19T10:00:00.000Z',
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

function operationOfType(type: string): Operation {
  return { ...OPERATION, id: `op-${type}`, type }
}

describe('createHttpMaintenanceApi', () => {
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
        const type = String(
          (path.split('/').at(-1) ?? '').toUpperCase(),
        ).toLowerCase()
        return {
          data: operationOfType(`system.${type}`),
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

  it('выход подаётся маршрутом POST /system/logout без тела', async () => {
    const { calls, client } = makeClient()
    const api = createHttpMaintenanceApi({ client, unwrap })

    const operation = await api.submitLogout()

    expect(operation.type).toBe('system.logout')
    expect(calls).toEqual([{ method: 'POST', path: '/api/v1/system/logout' }])
  })

  it('обновление подаётся маршрутом POST /system/update', async () => {
    const { calls, client } = makeClient()
    const api = createHttpMaintenanceApi({ client, unwrap })

    const operation = await api.submitUpdate()

    expect(operation.type).toBe('system.update')
    expect(calls).toEqual([{ method: 'POST', path: '/api/v1/system/update' }])
  })

  it('сброс подаётся маршрутом POST /system/reset с телом {preserveSecrets}', async () => {
    const { calls, client } = makeClient()
    const api = createHttpMaintenanceApi({ client, unwrap })
    const body: ResetBody = { preserveSecrets: true }

    const operation = await api.submitReset(body)

    expect(operation.type).toBe('system.reset')
    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/api/v1/system/reset',
        init: { body: { preserveSecrets: true } },
      },
    ])
  })

  it('обновление без демона — 503 daemon.not_running разворачивается в ApiError', async () => {
    const { client } = makeClient({
      status: 503,
      body: { code: 'daemon.not_running', params: {} },
    })
    const api = createHttpMaintenanceApi({ client, unwrap })

    await expect(api.submitUpdate()).rejects.toMatchObject({
      status: 503,
      body: { code: 'daemon.not_running' },
    })
  })
})

describe('createMockMaintenanceApi', () => {
  function makeApi(
    options: {
      daemonDown?: () => boolean
      updateAvailable?: () => boolean
    } = {},
  ) {
    const operations: Operation[] = []
    const api = createMockMaintenanceApi({
      daemonDown: options.daemonDown ?? (() => false),
      updateAvailable: options.updateAvailable ?? (() => true),
      runOperation: (spec) => {
        const operation: Operation = {
          id: `op-${operations.length + 1}`,
          type: spec.type,
          status: spec.failure !== undefined ? 'failed' : 'succeeded',
          title: { code: spec.title.code, params: spec.title.params ?? {} },
          object: spec.object,
          queueClass: spec.queueClass ?? null,
          createdAt: '2026-12-19T10:00:00.000Z',
          startedAt: '2026-12-19T10:00:00.000Z',
          finishedAt: '2026-12-19T10:00:00.000Z',
          steps: spec.steps.map((step) => ({
            id: step.id,
            title: { code: step.title, params: {} },
            status: spec.failure?.stepId === step.id ? 'failed' : 'succeeded',
            detail: step.detail ?? {},
            startedAt: '2026-12-19T10:00:00.000Z',
            finishedAt: '2026-12-19T10:00:00.000Z',
          })),
          progress: null,
          cancellable: spec.cancellable ?? false,
          logSize: 0,
          logLines: 0,
          error: spec.failure?.error ?? null,
        }
        operations.push(operation)
        return operation
      },
    })
    return { api, operations }
  }

  it('выход: операция system.logout с шагами command и verify', async () => {
    const { api, operations } = makeApi()

    const operation = await api.submitLogout()

    expect(operation.type).toBe('system.logout')
    expect(operation.title.code).toBe('op.system.logout')
    expect(operation.steps?.map((step) => step.id)).toEqual([
      'command',
      'verify',
    ])
    expect(operation.steps?.map((step) => step.title.code)).toEqual([
      'step.logout.command',
      'step.logout.verify',
    ])
    expect(operations).toHaveLength(1)
  })

  it('обновление: шаги command, wait, verify и версии в detail шага verify', async () => {
    const { api } = makeApi()

    const operation = await api.submitUpdate()

    expect(operation.type).toBe('system.update')
    expect(operation.steps?.map((step) => step.id)).toEqual([
      'command',
      'wait',
      'verify',
    ])
    const verify = operation.steps?.at(-1)
    expect(verify?.detail).toMatchObject({
      clientVersion: expect.any(String),
      serverVersion: expect.any(String),
    })
  })

  it('обновления нет: операция падает кодом update.failed с выводом CLI', async () => {
    const { api } = makeApi({ updateAvailable: () => false })

    const operation = await api.submitUpdate()

    expect(operation.status).toBe('failed')
    expect(operation.error?.code).toBe('update.failed')
    expect(operation.error?.output).toContain('no update')
    const failed = operation.steps?.find((step) => step.status === 'failed')
    expect(failed?.id).toBe('command')
  })

  it('без демона обновление отвечает 503 daemon.not_running', async () => {
    const { api } = makeApi({ daemonDown: () => true })

    await expect(api.submitUpdate()).rejects.toMatchObject({
      status: 503,
      body: { code: 'daemon.not_running' },
    })
  })

  it('сброс: шаги command, verify, refresh, без отмены и шаги мастера в detail', async () => {
    const { api } = makeApi()

    const operation = await api.submitReset({ preserveSecrets: true })

    expect(operation.type).toBe('system.reset')
    expect(operation.cancellable).toBe(false)
    expect(operation.steps?.map((step) => step.id)).toEqual([
      'command',
      'verify',
      'refresh',
    ])
    const refresh = operation.steps?.at(-1)
    expect(refresh?.detail?.stepsReset).toEqual([
      'login',
      'policy',
      'telemetry',
      'ssh',
    ])
    expect(typeof refresh?.detail?.daemonStarted).toBe('boolean')
  })
})
