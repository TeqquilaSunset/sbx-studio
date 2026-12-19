// Тесты домена «Настройки sbx» (T-3.6.9…T-3.6.11, FR-SET-01…05):
// HTTP-реализация — маршруты, тела запросов, разворачивание ошибок.

import { describe, expect, it } from 'vitest'

import { ApiError } from '../errors'
import type { Operation } from '../contracts'
import type { SbxSettingsTable } from './sbx-settings'
import { createHttpSbxSettingsApi } from './sbx-settings'

const OPERATION: Operation = {
  id: 'op-setting-1',
  type: 'settings.apply',
  status: 'running',
  title: { code: 'op.settings.apply', params: { key: 'proxy' } },
  object: 'proxy',
  queueClass: 'settings',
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

const TABLE: SbxSettingsTable = {
  checkedAt: '2026-12-19T10:00:00.000Z',
  cards: [{ id: 'telemetry', keys: ['telemetry.disabled'] }],
  entries: [
    {
      key: 'telemetry.disabled',
      value: true,
      defaultValue: false,
      source: 'override',
      type: 'bool',
      description: 'Disable telemetry',
      requiresRestart: false,
      envVar: null,
      masked: false,
      locked: false,
      overridden: true,
      cards: ['telemetry'],
    },
  ],
}

interface Call {
  method: 'GET' | 'POST' | 'DELETE'
  path: string
  init?: { body?: unknown; params?: { path?: { key?: string } } }
}

interface CallResult {
  data?: unknown
  error?: unknown
  response: Response
}

describe('createHttpSbxSettingsApi', () => {
  function makeClient(response?: { status: number; body: unknown }) {
    const calls: Call[] = []
    const client = {
      GET: async (path: string): Promise<CallResult> => {
        calls.push({ method: 'GET', path })
        if (response) {
          return {
            error: response.body,
            response: new Response(null, { status: response.status }),
          }
        }
        return {
          data: TABLE,
          response: new Response(null, { status: 200 }),
        }
      },
      POST: async (
        path: string,
        init?: { body?: unknown; params?: { path?: { key?: string } } },
      ): Promise<CallResult> => {
        calls.push({ method: 'POST', path, init })
        if (response) {
          return {
            error: response.body,
            response: new Response(null, { status: response.status }),
          }
        }
        const data =
          path === '/api/v1/system/registry-path'
            ? {
                checkedAt: '2026-12-19T10:00:01.000Z',
                status: 'healthy',
                httpStatus: 401,
                elapsedMs: 123,
                url: 'https://registry.example.com/v2/',
              }
            : OPERATION
        return { data, response: new Response(null, { status: 202 }) }
      },
      DELETE: async (
        path: string,
        init?: { params?: { path?: { key?: string } } },
      ): Promise<CallResult> => {
        calls.push({ method: 'DELETE', path, init })
        if (response) {
          return {
            error: response.body,
            response: new Response(null, { status: response.status }),
          }
        }
        return {
          data: { ...OPERATION, type: 'settings.unset' },
          response: new Response(null, { status: 202 }),
        }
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

  it('читает таблицу настроек маршрутом GET /sbx/settings', async () => {
    const { calls, client } = makeClient()
    const api = createHttpSbxSettingsApi(client, unwrap)

    const table = await api.getSbxSettingsTable()

    expect(table).toEqual(TABLE)
    expect(calls).toEqual([{ method: 'GET', path: '/api/v1/sbx/settings' }])
  })

  it('подаёт изменение POST /sbx/settings/{key} с телом {value}', async () => {
    const { calls, client } = makeClient()
    const api = createHttpSbxSettingsApi(client, unwrap)

    const operation = await api.setSbxSetting('proxy', 'http://proxy:3128')

    expect(operation).toEqual(OPERATION)
    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/api/v1/sbx/settings/{key}',
        init: {
          params: { path: { key: 'proxy' } },
          body: { value: 'http://proxy:3128' },
        },
      },
    ])
  })

  it('подаёт сброс DELETE /sbx/settings/{key} с ключом в пути', async () => {
    const { calls, client } = makeClient()
    const api = createHttpSbxSettingsApi(client, unwrap)

    const operation = await api.unsetSbxSetting('telemetry.disabled')

    expect(operation.type).toBe('settings.unset')
    expect(calls).toEqual([
      {
        method: 'DELETE',
        path: '/api/v1/sbx/settings/{key}',
        init: { params: { path: { key: 'telemetry.disabled' } } },
      },
    ])
  })

  it('проба пути к реестру — POST /system/registry-path', async () => {
    const { calls, client } = makeClient()
    const api = createHttpSbxSettingsApi(client, unwrap)

    const result = await api.checkRegistryPath()

    expect(result.status).toBe('healthy')
    expect(result.httpStatus).toBe(401)
    expect(calls).toEqual([
      { method: 'POST', path: '/api/v1/system/registry-path', init: undefined },
    ])
  })

  it('ошибки на подаче разворачиваются: 400 sbx_setting.type_mismatch', async () => {
    const { client } = makeClient({
      status: 400,
      body: {
        code: 'sbx_setting.type_mismatch',
        params: { key: 'proxy', expected: 'string', got: 'bool' },
      },
    })
    const api = createHttpSbxSettingsApi(client, unwrap)

    await expect(api.setSbxSetting('proxy', true)).rejects.toMatchObject({
      status: 400,
      body: { code: 'sbx_setting.type_mismatch' },
    })
  })

  it('без демона ядро отвечает 503 daemon.not_running', async () => {
    const { client } = makeClient({
      status: 503,
      body: { code: 'daemon.not_running', params: {} },
    })
    const api = createHttpSbxSettingsApi(client, unwrap)

    await expect(api.getSbxSettingsTable()).rejects.toMatchObject({
      status: 503,
      body: { code: 'daemon.not_running' },
    })
  })
})
