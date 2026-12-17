// Тесты домена конвейера сборки: заглушка (сборка, отчёт с проверками,
// предпроверка) и HTTP-реализация (пути, 404 отчёта → null).

import type { Client } from 'openapi-fetch'
import { describe, expect, it } from 'vitest'

import { ApiError } from '../errors'
import type { BuildReport, ErrorBody, Operation } from '../contracts'
import type { paths } from '../schema'
import {
  MOCK_BUILD_CHECKS,
  createHttpPipelineApi,
  createMockPipelineApi,
} from './pipeline'

const NOW = new Date('2026-12-16T10:00:00.000Z')

describe('createMockPipelineApi', () => {
  it('сборка возвращает операцию, отчёт — демо-проверки, предпроверка готова', async () => {
    const pipeline = createMockPipelineApi({ now: () => NOW })

    const operation = await pipeline.buildImage('demo')
    expect(operation.type).toBe('image.build')
    expect(operation.object).toBe('demo')
    expect(operation.title).toEqual({
      code: 'op.image.build',
      params: { name: 'demo' },
    })
    expect(operation.steps?.map((step) => step.id)).toEqual([
      'builder',
      'load',
      'resolve',
      'render',
      'assets',
      'write',
      'verify',
      'build',
      'checks',
      'template',
    ])

    const report = await pipeline.imageReport('demo')
    expect(report?.image).toBe('demo')
    expect(report?.version).toBe('1.0.0')
    expect(report?.operationId).toBe(operation.id)
    expect(report?.builtAt).toBe('2026-12-16T10:00:00.000Z')
    expect(report?.template).toBe('docker.io/library/demo:1.0.0')
    expect(report?.kitTag).toBe('kit-demo0000demo')
    expect(report?.checks).toHaveLength(MOCK_BUILD_CHECKS.length)
    expect(report?.passed).toBe(8)
    expect(report?.failed).toBe(0)
    expect(report?.skipped).toBe(3)

    const preflight = await pipeline.preflightImage('demo')
    expect(preflight.rendered).toBe(true)
    expect(preflight.checksScript).toBe(true)
    expect(preflight.ready).toBe(true)
    expect(preflight.downloadCount).toBe(0)
    expect(preflight.downloadBytes).toBe(0)
    expect(preflight.problems).toEqual([])
  })

  it('отчёт без сборки — готовый демо-отчёт для образа', async () => {
    const pipeline = createMockPipelineApi({ now: () => NOW })

    const report = await pipeline.imageReport('other')

    expect(report?.image).toBe('other')
    expect(report?.checks.length).toBeGreaterThan(0)
  })

  it('использует операцию из хранилища заглушки', async () => {
    const stored: Operation = {
      id: 'op-build-42',
      type: 'image.build',
      status: 'succeeded',
      title: { code: 'op.image.build', params: { name: 'demo' } },
      object: 'demo',
      queueClass: 'build',
      createdAt: '2026-12-16T09:00:00.000Z',
      startedAt: '2026-12-16T09:00:00.000Z',
      finishedAt: '2026-12-16T09:00:06.000Z',
      steps: [],
      progress: null,
      cancellable: false,
      logSize: 0,
      logLines: 0,
      error: null,
    }
    const pipeline = createMockPipelineApi({
      createBuildOperation: () => stored,
      now: () => NOW,
    })

    const operation = await pipeline.buildImage('demo')
    const report = await pipeline.imageReport('demo')

    expect(operation.id).toBe('op-build-42')
    expect(report?.operationId).toBe('op-build-42')
  })

  it('сборка без шаблона и с подменой версий попадает в отчёт (T-3.9.7/8)', async () => {
    const built: string[] = []
    const pipeline = createMockPipelineApi({
      now: () => NOW,
      onBuilt: (imageId) => {
        built.push(imageId)
      },
    })

    const operation = await pipeline.buildImage('demo', {
      template: false,
      toolOverrides: { dotnet: '10.0.404' },
    })
    const report = await pipeline.imageReport('demo')

    expect(
      operation.steps?.find((step) => step.id === 'template')?.status,
    ).toBe('skipped')
    expect(report?.templateSkipped).toBe(true)
    expect(report?.template).toBeNull()
    expect(report?.toolOverrides).toEqual({ dotnet: '10.0.404' })
    expect(built).toEqual(['demo'])
  })

  it('повтор проверок без сборки — операция image.check и отметка в отчёте (T-3.9.9)', async () => {
    const pipeline = createMockPipelineApi({ now: () => NOW })

    const operation = await pipeline.checkImage('demo')
    const report = await pipeline.imageReport('demo')

    expect(operation.type).toBe('image.check')
    expect(operation.title).toEqual({
      code: 'op.image.check',
      params: { name: 'demo' },
    })
    expect(operation.object).toBe('demo')
    expect(operation.status).toBe('succeeded')
    expect(report?.checkedAt).toBe(NOW.toISOString())
    expect(report?.checkedBy).toBe(operation.id)
  })
})

interface CallResult {
  data?: unknown
  error?: unknown
  response: Response
}

describe('createHttpPipelineApi', () => {
  function makeClient(error?: unknown) {
    const calls: Array<{
      method: string
      path: string
      params?: unknown
      body?: unknown
    }> = []
    const report: BuildReport = {
      image: 'demo',
      version: '1.0.0',
      builtAt: '2026-12-16T10:00:00.000Z',
      operationId: 'op-1',
      durationSec: 1,
      kitTag: null,
      template: null,
      checks: [],
      passed: 0,
      failed: 0,
      skipped: 0,
      sandbox: 'sbxstudio-build-demo-000000',
      toolOverrides: {},
      templateSkipped: false,
      checkedAt: null,
      checkedBy: null,
      sourceInputs: null,
    }
    const client = {
      POST: async (
        path: string,
        init?: { params?: unknown; body?: unknown },
      ): Promise<CallResult> => {
        calls.push({
          method: 'POST',
          path,
          params: init?.params,
          body: init?.body,
        })
        return { data: report, response: new Response() }
      },
      GET: async (
        path: string,
        init?: { params?: unknown },
      ): Promise<CallResult> => {
        calls.push({ method: 'GET', path, params: init?.params })
        if (error !== undefined) {
          return { error, response: new Response(null, { status: 404 }) }
        }
        return { data: report, response: new Response() }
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

  it('ходит в build, report и preflight с путём image_id', async () => {
    const { client, calls, unwrap } = makeClient()
    const pipeline = createHttpPipelineApi({ client, unwrap })

    await pipeline.buildImage('demo')
    const report = await pipeline.imageReport('demo')
    await pipeline.preflightImage('demo')

    expect(report?.image).toBe('demo')
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /api/v1/images/{image_id}/build',
      'GET /api/v1/images/{image_id}/report',
      'POST /api/v1/images/{image_id}/preflight',
    ])
    expect(
      calls.every((call) => JSON.stringify(call.params).includes('demo')),
    ).toBe(true)
  })

  it('передаёт тело сборки и вызывает повтор проверок', async () => {
    const { client, calls, unwrap } = makeClient()
    const pipeline = createHttpPipelineApi({ client, unwrap })

    await pipeline.buildImage('demo', {
      template: false,
      toolOverrides: { dotnet: '10.0.404' },
    })
    await pipeline.checkImage('demo')

    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /api/v1/images/{image_id}/build',
      'POST /api/v1/images/{image_id}/check',
    ])
    expect(calls[0]?.body).toEqual({
      template: false,
      toolOverrides: { dotnet: '10.0.404' },
    })
  })

  it('404 pipeline.report_not_found превращает в null', async () => {
    const error = {
      code: 'pipeline.report_not_found',
      params: { id: 'demo' },
      technical: 'missing',
      details: [],
      hints: [],
      output: '',
    }
    const { client, unwrap } = makeClient(error)
    const pipeline = createHttpPipelineApi({ client, unwrap })

    await expect(pipeline.imageReport('demo')).resolves.toBeNull()
  })
})
