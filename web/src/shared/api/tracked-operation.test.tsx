// Тесты общего хука слежения за операцией (СИСТ-7): без идентификатора
// запроса нет, активная операция опрашивается, терминальный статус —
// `succeeded`, `failed` или `interrupted` — опрос останавливает.

import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useTrackedOperation } from './queries'
import { api } from './index'
import type { Operation, OperationStatus } from './contracts'

function operation(status: OperationStatus): Operation {
  return {
    id: 'op-1',
    type: 'image.render',
    status,
    title: { code: 'op.image.render', params: {} },
    object: null,
    queueClass: 'build',
    createdAt: '2026-12-28T10:00:00.000Z',
    startedAt: '2026-12-28T10:00:01.000Z',
    finishedAt: null,
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function makeClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

function wrapperFor(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useTrackedOperation', () => {
  it('без идентификатора запроса нет', async () => {
    const getOperation = vi.spyOn(api, 'getOperation')
    const client = makeClient()
    const { result, rerender } = renderHook(
      ({ id }: { id: string | null }) => useTrackedOperation(id),
      {
        wrapper: wrapperFor(client),
        initialProps: { id: null as string | null },
      },
    )
    await wait(30)
    expect(getOperation).not.toHaveBeenCalled()
    rerender({ id: '' })
    await wait(30)
    expect(getOperation).not.toHaveBeenCalled()
    expect(result.current.data).toBeUndefined()
  })

  it('терминальный статус останавливает опрос', async () => {
    const getOperation = vi
      .spyOn(api, 'getOperation')
      .mockResolvedValueOnce(operation('queued'))
      .mockResolvedValueOnce(operation('succeeded'))
    const client = makeClient()
    const { result } = renderHook(
      () => useTrackedOperation('op-1', { pollMs: 15 }),
      { wrapper: wrapperFor(client) },
    )

    await waitFor(() => {
      expect(result.current.data?.status).toBe('succeeded')
    })
    expect(getOperation).toHaveBeenCalledTimes(2)
    await wait(100)
    expect(getOperation).toHaveBeenCalledTimes(2)
  })

  it.each(['succeeded', 'failed', 'interrupted'] as const)(
    'статус %s терминален — опроса после него нет',
    async (status) => {
      const getOperation = vi
        .spyOn(api, 'getOperation')
        .mockResolvedValue(operation(status))
      const client = makeClient()
      const { result } = renderHook(
        () => useTrackedOperation('op-1', { pollMs: 15 }),
        { wrapper: wrapperFor(client) },
      )

      await waitFor(() => {
        expect(result.current.data?.status).toBe(status)
      })
      await wait(100)
      expect(getOperation).toHaveBeenCalledTimes(1)
    },
  )
})
