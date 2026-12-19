// Тесты домена «Доктор»: действие над демоном (T-3.6.1, FR-DIA-07) —
// HTTP-реализация (маршрут и тело запроса, конверт ошибки) и заглушка
// (сценарий daemon_down, смена состояния действием, шаги операции).

import { describe, expect, it } from 'vitest'

import { ApiError } from '../errors'
import type { Operation } from '../contracts'
import { createHttpDiagnosticsApi } from './diagnostics'
import { createMockDiagnosticsApi } from '../mock/diagnostics'

const OPERATION: Operation = {
  id: 'op-daemon-1',
  type: 'system.daemon.start',
  status: 'running',
  title: { code: 'op.system.daemon.start', params: {} },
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
  method: 'GET' | 'POST' | 'PUT'
  path: string
  init?: { body?: unknown }
}

interface CallResult {
  data?: unknown
  error?: unknown
  response: Response
}

describe('createHttpDiagnosticsApi — daemonAction', () => {
  function makeClient(response?: { status: number; body: unknown }) {
    const calls: Call[] = []
    const client = {
      GET: async (path: string): Promise<CallResult> => {
        calls.push({ method: 'GET', path })
        return { data: {}, response: new Response(null, { status: 200 }) }
      },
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
          data: OPERATION,
          response: new Response(null, { status: 202 }),
        }
      },
      // --- пакет 3.6: место, скорость, журнал, архив ---
      PUT: async (
        path: string,
        init?: { body?: unknown },
      ): Promise<CallResult> => {
        calls.push({ method: 'PUT', path, init })
        return { data: {}, response: new Response(null, { status: 200 }) }
      },
    }
    return { calls, client }
  }

  const unwrap = async <T>(call: () => Promise<CallResult>): Promise<T> => {
    const { data, error, response } = await call()
    if (error !== undefined || !response.ok) {
      throw new ApiError(response.status, error as never)
    }
    return data as T
  }

  it('подаёт действие маршрутом POST /system/daemon с телом {action}', async () => {
    const { calls, client } = makeClient()
    const api = createHttpDiagnosticsApi(client, unwrap)

    const operation = await api.daemonAction('restart')

    expect(operation).toEqual(OPERATION)
    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/api/v1/system/daemon',
        init: { body: { action: 'restart' } },
      },
    ])
  })

  it('без sbx ядро отвечает 503 system.no_sbx — ошибка разворачивается', async () => {
    const { client } = makeClient({
      status: 503,
      body: { code: 'system.no_sbx', params: {} },
    })
    const api = createHttpDiagnosticsApi(client, unwrap)

    await expect(api.daemonAction('start')).rejects.toMatchObject({
      status: 503,
      body: { code: 'system.no_sbx' },
    })
  })
})

describe('createMockDiagnosticsApi — сценарий daemon_down', () => {
  function makeApi(noSbx = false) {
    let daemonDown = true
    const operations: Operation[] = []
    return {
      api: createMockDiagnosticsApi({
        noSbx,
        daemonDown: () => daemonDown,
        onDaemonAction: (action) => {
          daemonDown = action === 'stop'
        },
        runOperation: (spec) => {
          const operation: Operation = {
            id: `op-${operations.length + 1}`,
            type: spec.type,
            status: 'succeeded',
            title: { code: spec.title.code, params: {} },
            object: null,
            queueClass: null,
            createdAt: '2026-12-19T10:00:00.000Z',
            startedAt: '2026-12-19T10:00:00.000Z',
            finishedAt: '2026-12-19T10:00:00.000Z',
            steps: spec.steps.map((step) => ({
              id: step.id,
              title: { code: step.title, params: {} },
              status: 'succeeded',
              detail: {},
              startedAt: '2026-12-19T10:00:00.000Z',
              finishedAt: '2026-12-19T10:00:00.000Z',
            })),
            progress: null,
            cancellable: false,
            logSize: 0,
            logLines: 0,
            error: null,
          }
          operations.push(operation)
          return operation
        },
      }),
      operations,
    }
  }

  function daemonCheck(api: Awaited<ReturnType<typeof makeApi>['api']>) {
    return api.getHealth().then((health) => {
      const check = health.checks.find((item) => item.id === 'daemon')
      if (!check) throw new Error('no daemon check')
      return { check, sbx: health.sbx }
    })
  }

  it('остановленный демон: строка проверки не в норме с действием запуска', async () => {
    const { api } = makeApi()
    const { check, sbx } = await daemonCheck(api)

    expect(check.status).toBe('fail')
    expect(check.detail.code).toBe('health.detail.daemon_down')
    expect(check.problem?.code).toBe('health.problem.daemon_down')
    expect(check.action?.code).toBe('health.action.start_daemon')
    expect(sbx?.daemonState).toBe('stopped')
  })

  it('start и restart поднимают демона, stop снова останавливает', async () => {
    const { api } = makeApi()

    await api.daemonAction('start')
    const afterStart = await daemonCheck(api)
    expect(afterStart.check.status).toBe('ok')
    expect(afterStart.check.detail.code).toBe('health.detail.daemon_up')
    expect(afterStart.sbx?.daemonState).toBe('running')

    await api.daemonAction('restart')
    expect((await daemonCheck(api)).check.status).toBe('ok')

    await api.daemonAction('stop')
    const afterStop = await daemonCheck(api)
    expect(afterStop.check.status).toBe('fail')
    expect(afterStop.sbx?.daemonState).toBe('stopped')
  })

  it('операция несёт тип system.daemon.<action> и шаги контракта', async () => {
    const { api, operations } = makeApi()

    const started = await api.daemonAction('start')
    expect(started.type).toBe('system.daemon.start')
    expect(started.title.code).toBe('op.system.daemon.start')
    expect(started.steps?.map((step) => step.id)).toEqual([
      'command',
      'wait',
      'verify',
    ])
    expect(started.steps?.map((step) => step.title.code)).toEqual([
      'step.daemon.command',
      'step.daemon.wait',
      'step.daemon.verify',
    ])

    const stopped = await api.daemonAction('stop')
    expect(stopped.type).toBe('system.daemon.stop')
    // У stop шага wait нет
    expect(stopped.steps?.map((step) => step.id)).toEqual(['command', 'verify'])
    expect(operations).toHaveLength(2)
  })

  it('без sbx действие отвечает 503 system.no_sbx', async () => {
    const { api } = makeApi(true)
    await expect(api.daemonAction('start')).rejects.toMatchObject({
      status: 503,
      body: { code: 'system.no_sbx' },
    })
  })
})
