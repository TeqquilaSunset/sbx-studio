// Тесты домена оповещений обзора (FR-DASH-04, T-3.6.13): заглушка
// (демо-оповещения в памяти и текущий момент расчёта) и HTTP-реализация
// (путь, credentials, разбор ответа и ошибки).

import type { Client } from 'openapi-fetch'
import { describe, expect, it } from 'vitest'

import { ApiError } from '../errors'
import type { AlertsView, ErrorBody } from '../contracts'
import type { paths } from '../schema'
import { createHttpAlertsApi, createMockAlertsApi } from './alerts'

const VIEW: AlertsView = {
  items: [
    {
      kind: 'provider_key_missing',
      severity: 'warn',
      message: {
        code: 'alert.provider_key_missing',
        params: { provider: 'demo-cloud', env: 'DEMO_CLOUD_API_KEY' },
      },
      action: {
        code: 'alert.action.add_key',
        params: { env: 'DEMO_CLOUD_API_KEY' },
      },
    },
  ],
  unchecked: ['build_sandbox_left'],
  checkedAt: '2026-12-18T12:00:00.000Z',
}

describe('createMockAlertsApi', () => {
  it('отдаёт по одному демо-оповещению на вид и пустой список непроверенных', async () => {
    const api = createMockAlertsApi()

    const view = await api.alerts()

    expect(view.unchecked).toEqual([])
    expect(view.items.map((item) => item.kind)).toEqual([
      'profile_without_artifact',
      'image_outdated',
      'provider_key_missing',
      'certificate_expiring',
      'build_sandbox_left',
    ])
    const cert = view.items.find((item) => item.kind === 'certificate_expiring')
    expect(cert?.message.params).toEqual({ file: 'corp.pem', count: 12 })
    expect(Number.isNaN(Date.parse(view.checkedAt))).toBe(false)

    const first = view.items[0]
    if (!first) throw new Error('no demo alert')
    first.action.params.image = 'changed'
    const again = await api.alerts()
    expect(again.items[0]?.action.params.image).toBe('demo-shell')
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
  init?: Record<string, unknown>
}

describe('createHttpAlertsApi', () => {
  function makeClient(result: CallResult) {
    const calls: Call[] = []
    const client = {
      GET: async (
        path: string,
        init?: Record<string, unknown>,
      ): Promise<CallResult> => {
        calls.push({ method: 'GET', path, init })
        return result
      },
    } as unknown as Client<paths>
    const unwrap = async <T>(call: () => Promise<CallResult>): Promise<T> => {
      const response = await call()
      if (response.error !== undefined || !response.response.ok) {
        throw new ApiError(
          response.response.status,
          response.error as ErrorBody,
        )
      }
      return response.data as T
    }
    return { client, calls, unwrap }
  }

  it('читает GET /api/v1/alerts с кукой сессии', async () => {
    const { client, calls, unwrap } = makeClient({
      data: VIEW,
      response: new Response(),
    })
    const alerts = createHttpAlertsApi({ client, unwrap })

    const view = await alerts.alerts()

    expect(view).toEqual(VIEW)
    expect(calls).toEqual([
      {
        method: 'GET',
        path: '/api/v1/alerts',
        init: { credentials: 'same-origin' },
      },
    ])
  })

  it('пробрасывает ошибку ядра как ApiError', async () => {
    const body: ErrorBody = {
      code: 'internal.error',
      params: {},
      technical: 'boom',
      details: [],
      hints: [],
      output: '',
    }
    const { client, unwrap } = makeClient({
      error: body,
      response: new Response(null, { status: 500 }),
    })
    const alerts = createHttpAlertsApi({ client, unwrap })

    await expect(alerts.alerts()).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 500 &&
        error.body.code === 'internal.error',
    )
  })
})
