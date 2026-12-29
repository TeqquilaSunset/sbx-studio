// Тесты хука страницы операций: число нечитаемых записей истории приходит
// из listOperationsWithMeta при любом limit (СИСТ-6, T-3.13.98).

import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/shared/api'
import type { Operation } from '@/shared/api/contracts'

import { useOperationsPage } from './use-operations'

function operation(id: string): Operation {
  return {
    id,
    type: 'image.render',
    status: 'succeeded',
    title: { code: 'op.image.render', params: { name: 'demo' } },
    object: 'demo',
    queueClass: 'render',
    createdAt: '2026-12-28T10:00:00.000Z',
    startedAt: '2026-12-28T10:00:01.000Z',
    finishedAt: '2026-12-28T10:01:00.000Z',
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

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useOperationsPage', () => {
  it('отдаёт unreadable из listOperationsWithMeta', async () => {
    const meta = vi.spyOn(api, 'listOperationsWithMeta').mockResolvedValue({
      items: [operation('op-1')],
      unreadable: 4,
    })
    vi.spyOn(api, 'listOperations').mockResolvedValue([operation('op-1')])
    const client = makeClient()
    const { result } = renderHook(() => useOperationsPage(50), {
      wrapper: wrapperFor(client),
    })

    await waitFor(() => {
      expect(result.current.unreadable).toBe(4)
    })
    expect(meta).toHaveBeenCalledWith(50)
    expect(result.current.items.map((item) => item.id)).toEqual(['op-1'])
  })

  it('при limit больше 50 берёт операции страницы и unreadable из одного запроса', async () => {
    const meta = vi.spyOn(api, 'listOperationsWithMeta').mockResolvedValue({
      items: [operation('op-1'), operation('op-2')],
      unreadable: 2,
    })
    vi.spyOn(api, 'listOperations').mockResolvedValue([operation('op-1')])
    const client = makeClient()
    const { result } = renderHook(() => useOperationsPage(100), {
      wrapper: wrapperFor(client),
    })

    await waitFor(() => {
      expect(result.current.items.map((item) => item.id)).toEqual([
        'op-1',
        'op-2',
      ])
    })
    expect(result.current.unreadable).toBe(2)
    expect(meta).toHaveBeenCalledWith(100)
  })
})
