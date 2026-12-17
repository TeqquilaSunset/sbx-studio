// Заглушка повтора операции: новые параметры и ошибки те же, что у ядра (FR-OPS-05).

import { describe, expect, it } from 'vitest'

import { ApiError } from '../client'
import type { Operation } from '../contracts'
import { createMockApi } from './mock-api'

const now = '2026-12-17T10:00:00.000Z'

function operation(overrides: Partial<Operation>): Operation {
  return {
    id: 'op-seed',
    type: 'image.render',
    status: 'succeeded',
    title: { code: 'op.image.render', params: { name: 'demo' } },
    object: 'demo',
    params: { name: 'demo' },
    queueClass: 'render',
    createdAt: now,
    startedAt: now,
    finishedAt: now,
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
    ...overrides,
  }
}

describe('mock repeatOperation', () => {
  it('создаёт новую операцию того же типа с теми же параметрами', async () => {
    const api = createMockApi()
    const operations = await api.listOperations(50)
    const source = operations.find((item) => item.id === 'img-nginx-build')
    expect(source?.params).toEqual({ name: 'nginx-base:1.0' })

    const repeated = await api.repeatOperation(source?.id ?? '')

    expect(repeated.id).not.toBe(source?.id)
    expect(repeated.type).toBe('image.render')
    expect(repeated.params).toEqual({ name: 'nginx-base:1.0' })
    expect(repeated.status).toBe('succeeded')
    const listed = await api.listOperations(50)
    expect(listed.some((item) => item.id === repeated.id)).toBe(true)
  })

  it('без params — 409 operation.not_repeatable', async () => {
    const api = createMockApi({
      extraOperations: [operation({ id: 'op-plain', params: null })],
    })

    await expect(api.repeatOperation('op-plain')).rejects.toMatchObject({
      status: 409,
      body: {
        code: 'operation.not_repeatable',
        params: { type: 'image.render' },
        hints: ['operation.hint.not_repeatable'],
      },
    })
  })

  it('удаление песочницы требует совпадения подтверждения имени', async () => {
    const api = createMockApi({
      extraOperations: [
        operation({
          id: 'op-remove',
          type: 'sandbox.remove',
          object: 'demo',
          params: { name: 'demo', force: false },
          title: { code: 'op.sandbox.remove', params: { name: 'demo' } },
        }),
      ],
    })

    await expect(api.repeatOperation('op-remove')).rejects.toMatchObject({
      status: 409,
      body: {
        code: 'operation.repeat_confirm_required',
        params: { name: 'demo' },
      },
    })
    const repeated = await api.repeatOperation('op-remove', 'demo')
    expect(repeated.type).toBe('sandbox.remove')
    expect(repeated.params).toEqual({ name: 'demo', force: false })
  })

  it('неизвестная операция — 404 operation.not_found', async () => {
    const api = createMockApi()
    await expect(api.repeatOperation('op-absent')).rejects.toBeInstanceOf(
      ApiError,
    )
  })
})
