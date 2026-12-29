// Список операций: HTTP-клиент и заглушка отдают операции и число
// нечитаемых записей истории (СИСТ-6, T-3.13.98).

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createHttpApi } from './client'
import type { Operation } from './contracts'
import { createMockApi } from './mock/mock-api'

const NOW = '2026-12-28T10:00:00.000Z'

function operation(id: string): Operation {
  return {
    id,
    type: 'image.render',
    status: 'succeeded',
    title: { code: 'op.image.render', params: { name: 'demo' } },
    object: 'demo',
    queueClass: 'render',
    createdAt: NOW,
    startedAt: NOW,
    finishedAt: NOW,
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

describe('listOperationsWithMeta — HTTP-клиент', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('возвращает операции и число нечитаемых записей истории', async () => {
    const calls: string[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      calls.push(input instanceof Request ? input.url : String(input))
      return new Response(
        JSON.stringify({ items: [operation('op_1')], unreadable: 3 }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal(
      'Request',
      class extends Request {
        constructor(input: RequestInfo | URL, init?: RequestInit) {
          super(new URL(String(input), 'http://127.0.0.1:1'), init)
        }
      },
    )

    const api = createHttpApi()
    const list = await api.listOperationsWithMeta(7)

    expect(list.items.map((item) => item.id)).toEqual(['op_1'])
    expect(list.unreadable).toBe(3)
    expect(calls.at(-1)).toContain('/api/v1/operations')
    expect(calls.at(-1)).toContain('limit=7')

    const items = await api.listOperations(7)
    expect(items.map((item) => item.id)).toEqual(['op_1'])
  })
})

describe('listOperationsWithMeta — заглушка', () => {
  it('отдаёт те же операции и unreadable: 0', async () => {
    const api = createMockApi()
    const items = await api.listOperations(50)
    const meta = await api.listOperationsWithMeta(50)

    expect(meta.items.map((item) => item.id)).toEqual(
      items.map((item) => item.id),
    )
    expect(meta.unreadable).toBe(0)
  })
})
