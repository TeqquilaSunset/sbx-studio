// Тесты домена переменных окружения: заглушка (демо-переменные образов и
// песочницы, ограниченный режим) и HTTP-реализация (пути и параметры).

import type { Client } from 'openapi-fetch'
import { describe, expect, it } from 'vitest'

import { ApiError } from '../errors'
import type { EnvEntry, ErrorBody, SandboxEnv } from '../contracts'
import type { paths } from '../schema'
import {
  createHttpEnvironmentApi,
  createMockEnvironmentApi,
} from './environment'

const ENTRY: EnvEntry = {
  name: 'HTTP_PROXY',
  value: 'http://proxy:3128',
  source: 'sbx',
  secretLike: false,
}

const SANDBOX_ENV: SandboxEnv = {
  name: 'demo',
  entries: [ENTRY],
}

describe('createMockEnvironmentApi', () => {
  it('отдаёт эффективные переменные демо-образов и остаётся доступным без sbx', async () => {
    const env = createMockEnvironmentApi({ noSbx: true })

    const entries = await env.imageEnv('dotnet10')
    expect(entries.map((item) => [item.name, item.source])).toEqual([
      ['DOTNET_CLI_TELEMETRY_OPTOUT', 'image'],
      ['DOTNET_GENERATE_ASPNET_CERTIFICATE', 'tool:dotnet'],
      ['DOTNET_NOLOGO', 'tool:dotnet'],
      ['DOTNET_SYSTEM_GLOBALIZATION_INVARIANT', 'tool:dotnet'],
      ['PATH', 'tool:dotnet'],
    ])
    expect(await env.imageEnv('opencode')).toEqual([])
    await expect(env.imageEnv('ghost')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'render.image_not_found' &&
        error.body.params?.name === 'ghost',
    )
  })

  it('отдаёт переменные песочницы, маску секретов, показ и ошибки', async () => {
    const env = createMockEnvironmentApi()

    const result = await env.sandboxEnv('dotnet10')
    expect(result.name).toBe('dotnet10')
    const proxy = result.entries.find((item) => item.name === 'HTTP_PROXY')
    expect(proxy).toEqual(ENTRY)
    const token = result.entries.find((item) => item.name === 'GITHUB_TOKEN')
    expect(token?.source).toBe('sandbox')
    expect(token?.secretLike).toBe(true)
    // Секретоподобное значение в списке — под маской, настоящее — по показу
    expect(token?.value).toBe('••••••••')
    expect(await env.revealSandboxEnv('dotnet10', 'GITHUB_TOKEN')).toEqual({
      name: 'GITHUB_TOKEN',
      value: 'ghp_placeholder_demo',
    })
    expect(await env.revealSandboxEnv('dotnet10', 'PLAIN_VAR')).toEqual({
      name: 'PLAIN_VAR',
      value: 'value',
    })
    await expect(
      env.revealSandboxEnv('dotnet10', 'MISSING_VAR'),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'env.var_not_found' &&
        error.body.params?.name === 'MISSING_VAR',
    )
    // Возвращённые записи — копии: правка не меняет заглушку.
    result.entries[0] = { ...ENTRY, value: 'changed' }
    expect((await env.sandboxEnv('dotnet10')).entries[0]?.value).toBe(
      'http://proxy:3128',
    )

    await expect(env.sandboxEnv('sbx-kit-builder')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.body.code === 'env.sandbox_stopped' &&
        error.body.params?.name === 'sbx-kit-builder',
    )
    await expect(env.sandboxEnv('ghost')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'sandbox.not_found',
    )
    await expect(env.revealSandboxEnv('ghost', 'ANY')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'sandbox.not_found',
    )
    await expect(
      env.revealSandboxEnv('sbx-kit-builder', 'ANY'),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.body.code === 'env.sandbox_stopped',
    )
  })

  it('в ограниченном режиме переменные песочницы отвечают 503 system.no_sbx', async () => {
    const env = createMockEnvironmentApi({ noSbx: true })

    await expect(env.sandboxEnv('dotnet10')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 503 &&
        error.body.code === 'system.no_sbx',
    )
    await expect(
      env.revealSandboxEnv('dotnet10', 'GITHUB_TOKEN'),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 503 &&
        error.body.code === 'system.no_sbx',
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
  init?: { params?: unknown }
}

describe('createHttpEnvironmentApi', () => {
  it('вызывает маршруты переменных образа, песочницы и показа значения', async () => {
    const calls: Call[] = []
    const client = {
      GET: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'GET', path, init })
        if (path.endsWith('/env') && path.startsWith('/api/v1/images/')) {
          return { data: [ENTRY], response: new Response() }
        }
        return { data: SANDBOX_ENV, response: new Response() }
      },
      POST: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'POST', path, init })
        return {
          data: { name: 'GITHUB_TOKEN', value: 'ghp_placeholder_demo' },
          response: new Response(),
        }
      },
    } as unknown as Client<paths>
    const unwrap = async <T>(call: () => Promise<CallResult>): Promise<T> => {
      const result = await call()
      if (result.error !== undefined) {
        throw new ApiError(result.response.status, result.error as ErrorBody)
      }
      return result.data as T
    }
    const env = createHttpEnvironmentApi({ client, unwrap })

    expect(await env.imageEnv('dotnet10')).toEqual([ENTRY])
    expect(await env.sandboxEnv('demo')).toEqual(SANDBOX_ENV)
    expect(await env.revealSandboxEnv('demo', 'GITHUB_TOKEN')).toEqual({
      name: 'GITHUB_TOKEN',
      value: 'ghp_placeholder_demo',
    })
    expect(calls).toEqual([
      {
        method: 'GET',
        path: '/api/v1/images/{image_id}/env',
        init: { params: { path: { image_id: 'dotnet10' } } },
      },
      {
        method: 'GET',
        path: '/api/v1/sandboxes/{name}/env',
        init: { params: { path: { name: 'demo' } } },
      },
      {
        method: 'POST',
        path: '/api/v1/sandboxes/{name}/env/reveal',
        init: {
          credentials: 'same-origin',
          params: { path: { name: 'demo' } },
          body: { name: 'GITHUB_TOKEN' },
        },
      },
    ])
  })

  it('передаёт ошибку ядра как ApiError', async () => {
    const error: ErrorBody = {
      code: 'env.sandbox_stopped',
      params: { name: 'stopped' },
      technical: 'stopped',
      details: [],
      hints: [],
      output: '',
    }
    const client = {
      GET: async (): Promise<CallResult> => ({
        error,
        response: new Response(null, { status: 409 }),
      }),
    } as unknown as Client<paths>
    const unwrap = async <T>(call: () => Promise<CallResult>): Promise<T> => {
      const result = await call()
      if (result.error !== undefined) {
        throw new ApiError(result.response.status, result.error as ErrorBody)
      }
      return result.data as T
    }
    const env = createHttpEnvironmentApi({ client, unwrap })

    await expect(env.sandboxEnv('stopped')).rejects.toSatisfy(
      (caught: unknown) =>
        caught instanceof ApiError &&
        caught.status === 409 &&
        caught.body.code === 'env.sandbox_stopped' &&
        caught.body.params?.name === 'stopped',
    )
  })
})
