// Тесты домена ресурсов машины (T-3.14.13): заглушка (обычная и
// редактируемая) и HTTP-реализация (путь и разбор ответа).

import type { Client } from 'openapi-fetch'
import { describe, expect, it } from 'vitest'

import type { paths } from '../schema'
import { createHttpSystemApi, createMockSystemApi } from './system'

const GIB = 1024 ** 3

describe('createMockSystemApi', () => {
  it('обычная заглушка отдаёт машину и неизвестную занятость', async () => {
    const api = createMockSystemApi()

    expect(await api.systemResources()).toEqual({
      machine: { cpus: 8, memoryBytes: 16 * GIB },
      used: null,
    })
  })

  it('редактируемая заглушка отдаёт занятость работающих песочниц', async () => {
    const api = createMockSystemApi({ editable: true })

    expect(await api.systemResources()).toEqual({
      machine: { cpus: 8, memoryBytes: 16 * GIB },
      used: { cpus: 4, memoryBytes: 8 * GIB, sandboxes: 1 },
    })
  })
})

describe('createHttpSystemApi', () => {
  it('читает GET /api/v1/system/resources', async () => {
    const calls: Array<{ method: string; path: string }> = []
    const payload = {
      machine: { cpus: 12, memoryBytes: 32 * GIB },
      used: { cpus: 2, memoryBytes: 4 * GIB, sandboxes: 2 },
    }
    const client = {
      GET: async (path: string, init?: unknown) => {
        calls.push({ method: 'GET', path })
        void init
        return { data: payload, response: new Response('{}') }
      },
    } as unknown as Client<paths>
    const api = createHttpSystemApi({
      client,
      unwrap: async <T>(call: () => Promise<{ data?: unknown }>) =>
        (await call()).data as T,
    })

    expect(await api.systemResources()).toEqual(payload)
    expect(calls).toEqual([{ method: 'GET', path: '/api/v1/system/resources' }])
  })
})
