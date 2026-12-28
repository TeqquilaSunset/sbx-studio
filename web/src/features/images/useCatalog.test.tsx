// Тест хука каталога (T-3.13.91): записи приходят с текстами текущего языка
// интерфейса и пересчитываются при смене языка.

import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { api } from '@/shared/api'
import type { Catalog } from '@/shared/api/contracts'

import { useCatalog } from './useCatalog'

const CATALOG: Catalog = {
  agents: [
    {
      id: 'opencode',
      title: 'OpenCode (ru)',
      summary: 'Русское описание',
      titleEn: 'OpenCode Agent',
      summaryEn: 'English summary',
      versionKind: 'release-table',
      serverPort: 4096,
      releases: [],
    },
  ],
  tools: [
    {
      id: 'dotnet',
      title: '.NET (ru)',
      summary: 'Русское описание',
      titleEn: '.NET SDK',
      summaryEn: 'English tool',
      versionKind: 'metadata',
      versionParam: 'sdk',
      paramsSchema: {
        type: 'object',
        properties: {
          sdk: {
            type: 'string',
            description: 'Русское пояснение',
            descriptionEn: 'English description',
          },
        },
      },
      defaultParams: { sdk: '10.0.405' },
      releases: [],
    },
  ],
}

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  vi.restoreAllMocks()
})

describe('useCatalog', () => {
  it('отдаёт записи на языке интерфейса и меняет их при смене языка', async () => {
    vi.spyOn(api, 'getCatalog').mockResolvedValue(CATALOG)
    await act(async () => {
      await i18n.changeLanguage('en')
    })
    const { result } = renderHook(() => useCatalog(), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.data?.agents[0]?.title).toBe('OpenCode Agent')
    expect(result.current.data?.agents[0]?.summary).toBe('English summary')
    expect(result.current.data?.tools[0]?.title).toBe('.NET SDK')
    const properties = result.current.data?.tools[0]?.paramsSchema[
      'properties'
    ] as Record<string, Record<string, unknown>>
    expect(properties.sdk?.description).toBe('English description')

    await act(async () => {
      await i18n.changeLanguage('ru')
    })
    await waitFor(() =>
      expect(result.current.data?.agents[0]?.title).toBe('OpenCode (ru)'),
    )
    expect(result.current.data?.tools[0]?.title).toBe('.NET (ru)')
  })
})
