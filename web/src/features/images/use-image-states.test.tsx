// Тесты хука состояний образов (T-3.9.5): общий ключ запроса
// ['library','images','states'], выборка по идентификатору и перечитывание
// после инвалидации.

import type { ReactNode } from 'react'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/shared/api'
import type { ImageState } from '@/shared/api/contracts'

import {
  imageStatesKey,
  useImageState,
  useImageStates,
} from './use-image-states'

function state(id: string, patch: Partial<ImageState> = {}): ImageState {
  return {
    id,
    version: '1.0.0',
    built: true,
    outdated: false,
    changedInputs: [],
    lastBuiltAt: '2026-12-16T10:00:00.000Z',
    report: null,
    references: { profiles: [], sandboxes: [], tars: [], templates: [] },
    ...patch,
  }
}

function wrapper(client: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useImageStates (T-3.9.5)', () => {
  it('читает список состояний по ключу и находит образ по идентификатору', async () => {
    const list = vi
      .spyOn(api, 'listImageStates')
      .mockResolvedValue([
        state('dotnet10', { outdated: true, changedInputs: ['image'] }),
      ])
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const { result } = renderHook(
      () => ({
        states: useImageStates(),
        dotnet: useImageState('dotnet10'),
        missing: useImageState('other'),
      }),
      { wrapper: wrapper(client) },
    )

    await waitFor(() => expect(result.current.states.isSuccess).toBe(true))
    expect(result.current.states.data).toHaveLength(1)
    expect(result.current.dotnet?.outdated).toBe(true)
    expect(result.current.dotnet?.changedInputs).toEqual(['image'])
    expect(result.current.missing).toBeNull()
    expect(list).toHaveBeenCalledOnce()
    expect(client.getQueryData(imageStatesKey)).toHaveLength(1)
  })

  it('инвалидация ключа инвалидирует и вложенное состояние образа', async () => {
    const list = vi
      .spyOn(api, 'listImageStates')
      .mockResolvedValue([state('dotnet10')])
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const { result } = renderHook(() => useImageStates(), {
      wrapper: wrapper(client),
    })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))

    await client.invalidateQueries({ queryKey: imageStatesKey })
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
  })
})
