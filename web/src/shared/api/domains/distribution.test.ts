// Тесты домена шаблонов и таров: заглушка (записи template-ls.json, пустые
// тары, действия недоступны) и HTTP-реализация (пути, тела, параметры).

import type { Client } from 'openapi-fetch'
import { describe, expect, it } from 'vitest'

import { ApiError } from '../errors'
import type { ErrorBody, Operation } from '../contracts'
import type { paths } from '../schema'
import {
  createHttpDistributionApi,
  createMockDistributionApi,
} from './distribution'

const OPERATION: Operation = {
  id: 'op_1',
  type: 'template.remove',
  status: 'queued',
  title: { code: 'op.template.remove', params: { reference: 'ref' } },
  object: 'ref',
  queueClass: 'template',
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

describe('createMockDistributionApi', () => {
  it('отдаёт шаблоны из записей template-ls.json без служебных образов', async () => {
    const dist = createMockDistributionApi()

    const templates = await dist.listTemplates()

    expect(templates).toHaveLength(6)
    expect(
      templates.some(
        (item) =>
          item.reference.includes('sandbox-kit-assembled') ||
          item.reference.includes('sbx-kit-src'),
      ),
    ).toBe(false)
    const dotnet = templates.find(
      (item) => item.reference === 'docker.io/library/dotnet10:1.0.0',
    )
    expect(dotnet?.images).toEqual(['dotnet10'])
    expect(dotnet?.sandboxes).toEqual(['dotnet10'])
    expect(dotnet?.size).toBe(1539819044)
    expect(dotnet?.flavor).toBe('opencode')
    expect(dotnet?.createdAt).toBe('2026-12-13T14:19:12Z')
    const registry = templates.find(
      (item) => item.reference === '127.0.0.1:8083/bigclean:2',
    )
    expect(registry?.images).toEqual([])
    expect(registry?.sandboxes).toEqual([])
    expect(
      templates.find((item) => item.reference === 'docker.io/library/bare:1'),
    ).toBeUndefined()
  })

  it('тары пусты, действия недоступны в демо', async () => {
    const dist = createMockDistributionApi()

    expect(await dist.listTars()).toEqual([])
    const calls: Array<() => Promise<unknown>> = [
      () => dist.removeTemplate('docker.io/library/demo:1.0.0'),
      () => dist.exportImage('demo'),
      () => dist.importTemplate('C:/tmp/demo-1.0.0.tar'),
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

describe('createHttpDistributionApi', () => {
  function makeClient() {
    const calls: Call[] = []
    const client = {
      GET: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'GET', path, init })
        return {
          data: path === '/api/v1/templates' ? [] : [],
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
    return { client, calls, unwrap }
  }

  it('ходит в списки, удаление, экспорт и импорт', async () => {
    const { client, calls, unwrap } = makeClient()
    const dist = createHttpDistributionApi({ client, unwrap })

    await dist.listTemplates()
    await dist.removeTemplate('docker.io/library/demo:1.0.0')
    await dist.exportImage('demo')
    await dist.importTemplate('C:/tars/demo-1.0.0.tar')
    await dist.listTars()

    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /api/v1/templates',
      'POST /api/v1/templates/remove',
      'POST /api/v1/images/{image_id}/export',
      'POST /api/v1/templates/import',
      'GET /api/v1/tars',
    ])
    expect(calls[1]?.init?.body).toEqual({
      reference: 'docker.io/library/demo:1.0.0',
    })
    expect(calls[2]?.init?.params).toEqual({ path: { image_id: 'demo' } })
    expect(calls[3]?.init?.body).toEqual({ path: 'C:/tars/demo-1.0.0.tar' })
  })
})
