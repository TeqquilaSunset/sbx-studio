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

// Тесты домена шаблонов и таров: заглушка (записи template-ls.json, пустые
// тары, действия недоступны) и HTTP-реализация (пути, тела, параметры,
// методы раздачи этапа 3: копирование, публикация, статус gh, zip кита).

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
      () =>
        dist.copyTar('demo-1.0.0.tar', {
          destination: 'C:/dist',
          confirmed: false,
        }),
      () =>
        dist.publishTars({
          names: ['demo-1.0.0.tar'],
          repository: 'owner/repo',
          tag: 'vdemo-1.0.0',
          title: '',
          notes: '',
          replace: false,
        }),
      () => dist.zipKit('demo'),
      () => dist.publishKit('demo', { store: 'corp', replace: false }),
      () => dist.removeTars(['demo-1.0.0.tar']),
    ]
    for (const call of calls) {
      await expect(call()).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiError &&
          error.status === 409 &&
          error.body.code === 'sbx.demo_no_record',
      )
    }
    expect(await dist.releaseStatus()).toEqual({
      available: true,
      loggedIn: true,
      account: 'demo',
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

describe('createHttpDistributionApi', () => {
  function makeClient() {
    const calls: Call[] = []
    const client = {
      GET: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'GET', path, init })
        const data =
          path === '/api/v1/templates'
            ? []
            : path === '/api/v1/release/status'
              ? { available: true, loggedIn: true, account: 'gh' }
              : []
        return { data, response: new Response() }
      },
      POST: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'POST', path, init })
        const data =
          path === '/api/v1/tars/remove'
            ? [
                { name: 'demo-1.0.0.tar', removed: true, error: null },
                {
                  name: 'ghost.tar',
                  removed: false,
                  error: {
                    code: 'tar.not_found',
                    params: { path: 'ghost.tar' },
                    technical: '',
                    output: '',
                  },
                },
              ]
            : path === '/api/v1/images/{image_id}/kit/zip'
              ? {
                  name: 'demo-1.0.0-kit.zip',
                  path: 'C:/lib/.studio/dist/demo-1.0.0-kit.zip',
                  size: 2048,
                  sha256: 'a'.repeat(64),
                  createdAt: '2026-12-16T10:00:00.000Z',
                  image: 'demo',
                  version: '1.0.0',
                  files: ['kit.yaml', 'Dockerfile'],
                }
              : OPERATION
        return { data, response: new Response() }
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
    expect(calls[3]?.init?.body).toEqual({
      path: 'C:/tars/demo-1.0.0.tar',
      replace: false,
    })
  })

  it('импорт тара с заменой образа передаёт replace: true', async () => {
    const { client, calls, unwrap } = makeClient()
    const dist = createHttpDistributionApi({ client, unwrap })

    await dist.importTemplate('C:/tars/demo-1.0.0.tar', true)

    expect(calls[0]?.init?.body).toEqual({
      path: 'C:/tars/demo-1.0.0.tar',
      replace: true,
    })
  })

  it('копирование, публикация, статус gh и zip кита — новые маршруты', async () => {
    const { client, calls, unwrap } = makeClient()
    const dist = createHttpDistributionApi({ client, unwrap })

    await dist.copyTar('demo-1.0.0.tar', {
      destination: 'C:/dist',
      confirmed: true,
    })
    await dist.publishTars({
      names: ['demo-1.0.0.tar'],
      repository: 'owner/repo',
      tag: 'vdemo-1.0.0',
      title: 'Demo',
      notes: 'Notes',
      replace: true,
      confirmedTag: 'vdemo-1.0.0',
    })
    const status = await dist.releaseStatus()
    const zip = await dist.zipKit('demo')
    const publish = await dist.publishKit('demo', {
      store: 'corp',
      replace: true,
      confirmedTag: '1.0.0',
    })

    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /api/v1/tars/{name}/copy',
      'POST /api/v1/tars/publish',
      'GET /api/v1/release/status',
      'POST /api/v1/images/{image_id}/kit/zip',
      'POST /api/v1/images/{image_id}/kit/publish',
    ])
    expect(calls[0]?.init?.params).toEqual({
      path: { name: 'demo-1.0.0.tar' },
    })
    expect(calls[0]?.init?.body).toEqual({
      destination: 'C:/dist',
      confirmed: true,
    })
    expect(calls[1]?.init?.body).toEqual({
      names: ['demo-1.0.0.tar'],
      repository: 'owner/repo',
      tag: 'vdemo-1.0.0',
      title: 'Demo',
      notes: 'Notes',
      replace: true,
      confirmedTag: 'vdemo-1.0.0',
    })
    expect(calls[3]?.init?.params).toEqual({ path: { image_id: 'demo' } })
    expect(calls[4]?.init?.params).toEqual({ path: { image_id: 'demo' } })
    expect(calls[4]?.init?.body).toEqual({
      store: 'corp',
      replace: true,
      confirmedTag: '1.0.0',
    })
    expect(status).toEqual({ available: true, loggedIn: true, account: 'gh' })
    expect(zip).toMatchObject({
      name: 'demo-1.0.0-kit.zip',
      image: 'demo',
    })
    expect(publish.id).toBe('op_1')
    expect(publish.type).toBe('template.remove')
  })

  it('удаление таров шлёт POST /tars/remove и возвращает результаты', async () => {
    const { client, calls, unwrap } = makeClient()
    const dist = createHttpDistributionApi({ client, unwrap })

    const results = await dist.removeTars(['demo-1.0.0.tar', 'ghost.tar'])

    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /api/v1/tars/remove',
    ])
    expect(calls[0]?.init?.body).toEqual({
      names: ['demo-1.0.0.tar', 'ghost.tar'],
    })
    expect(results).toEqual([
      { name: 'demo-1.0.0.tar', removed: true, error: null },
      {
        name: 'ghost.tar',
        removed: false,
        error: {
          code: 'tar.not_found',
          params: { path: 'ghost.tar' },
          technical: '',
          output: '',
        },
      },
    ])
  })
})
