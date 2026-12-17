// Тесты домена истории сборок (T-3.5.4/3.5.5): заглушка с демо-записями
// (список, запись, журнал, трассировка, экспорт, удаление, 404) и
// HTTP-реализация (пути, параметры, тела, журнал текстом).

import type { Client } from 'openapi-fetch'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../errors'
import type { ErrorBody } from '../contracts'
import type { paths } from '../schema'
import { createHttpBuildsApi, createMockBuildsApi } from './builds'

describe('createMockBuildsApi', () => {
  it('отдаёт демо-записи с ограничением и подробности записи', async () => {
    const api = createMockBuildsApi()

    const records = await api.listBuilds()
    expect(records.length).toBeGreaterThan(0)
    expect(records.map((item) => item.status)).toContain('completed')
    expect((await api.listBuilds(1)).length).toBe(1)

    const first = records[0]
    if (!first) throw new Error('no demo record')
    const detail = await api.buildRecord(first.ref)
    expect(detail.ref).toBe(first.ref)
    expect(detail.platform.length).toBeGreaterThan(0)
    expect(detail.materials.length).toBeGreaterThan(0)
  })

  it('отдаёт журнал, адрес трассировки, экспортирует и удаляет запись', async () => {
    const api = createMockBuildsApi()
    const records = await api.listBuilds()
    const ref = records[0]?.ref ?? ''

    expect(await api.buildLog(ref)).toContain('#1')
    expect(api.buildTraceUrl(ref)).toBe(`/api/v1/builds/${ref}/trace`)

    const result = await api.exportBuildRecord(ref, {
      destination: 'C:/exports',
    })
    expect(result.path).toBe(`C:/exports/build-${ref}.json`)

    await api.deleteBuildRecord(ref)
    const remaining = await api.listBuilds()
    expect(remaining.some((item) => item.ref === ref)).toBe(false)
    await expect(api.buildRecord(ref)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'build.not_found',
    )
  })

  it('экспорт и журнал неизвестной записи — 404 build.not_found', async () => {
    const api = createMockBuildsApi()
    await expect(
      api.exportBuildRecord('missing', { destination: 'C:/exports' }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError && error.body.code === 'build.not_found',
    )
    await expect(api.buildLog('missing')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError && error.body.code === 'build.not_found',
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

const DETAIL = {
  ref: 'build-1',
  image: 'demo',
  name: 'demo',
  status: 'completed' as const,
  startedAt: '2026-12-16T10:00:00.000Z',
  completedAt: '2026-12-16T10:01:00.000Z',
  durationSec: 60,
  stepsCompleted: 10,
  stepsTotal: 10,
  stepsCached: 2,
  platform: ['linux/amd64'],
  materials: [],
  attachments: [],
  context: 'builds/demo',
}

describe('createHttpBuildsApi', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function makeClient() {
    const calls: Call[] = []
    const client = {
      GET: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'GET', path, init })
        const data = path === '/api/v1/builds' ? { items: [DETAIL] } : DETAIL
        return { data, response: new Response() }
      },
      POST: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'POST', path, init })
        return {
          data: { path: 'C:/exports/build-1.json' },
          response: new Response(),
        }
      },
      DELETE: async (
        path: string,
        init?: Call['init'],
      ): Promise<CallResult> => {
        calls.push({ method: 'DELETE', path, init })
        return { data: null, response: new Response(null, { status: 204 }) }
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

  it('ходит в список, запись, экспорт и удаление; трассировка — адрес', async () => {
    const { client, calls, unwrap } = makeClient()
    const builds = createHttpBuildsApi({ client, unwrap })

    const list = await builds.listBuilds(5)
    const record = await builds.buildRecord('build-1')
    const exported = await builds.exportBuildRecord('build-1', {
      destination: 'C:/exports',
    })
    await builds.deleteBuildRecord('build-1')

    expect(list).toEqual([DETAIL])
    expect(record).toEqual(DETAIL)
    expect(exported).toEqual({ path: 'C:/exports/build-1.json' })
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /api/v1/builds',
      'GET /api/v1/builds/{ref}',
      'POST /api/v1/builds/{ref}/export',
      'DELETE /api/v1/builds/{ref}',
    ])
    expect(calls[0]?.init?.params).toEqual({ query: { limit: 5 } })
    expect(calls[1]?.init?.params).toEqual({ path: { ref: 'build-1' } })
    expect(calls[2]?.init?.params).toEqual({ path: { ref: 'build-1' } })
    expect(calls[2]?.init?.body).toEqual({ destination: 'C:/exports' })
    expect(builds.buildTraceUrl('build-1')).toBe('/api/v1/builds/build-1/trace')
  })

  it('читает журнал текстом и разбирает ошибку ответа', async () => {
    const fetchMock = vi.fn(async () =>
      Promise.resolve(
        new Response('#1 step done\n#2 step done', {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        }),
      ),
    )
    vi.stubGlobal('fetch', fetchMock)
    const { client, unwrap } = makeClient()
    const builds = createHttpBuildsApi({ client, unwrap })

    expect(await builds.buildLog('build 1')).toBe('#1 step done\n#2 step done')
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/builds/build%201/log', {
      credentials: 'same-origin',
    })

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: 'build.not_found',
            params: {},
            technical: 'missing',
            details: [],
            hints: [],
            output: '',
          },
        }),
        { status: 404, headers: { 'content-type': 'application/json' } },
      ),
    )
    await expect(builds.buildLog('missing')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'build.not_found',
    )
  })
})
