// Тесты хука проверенной версии sbx (FR-GEN-12): вне проверенного диапазона
// перечислены скрытые функции, в диапазоне список пуст.

import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/shared/api'
import type { EnvironmentHealth } from '@/shared/api/domains/diagnostics'

import {
  UNVERIFIED_HIDDEN_FEATURES,
  useVerifiedVersion,
} from './version-features'

function healthWith(verified: boolean): EnvironmentHealth {
  return {
    checkedAt: '2026-12-16T10:00:00.000Z',
    cached: false,
    sbx: {
      found: true,
      path: 'C:/tools/sbx.exe',
      clientVersion: verified ? 'v0.56.0' : 'v0.1.0',
      daemonState: 'running',
      daemonVersion: 'v0.56.0',
      verified,
      verifiedRange: '0.55.2-0.56.0',
    },
    checks: [],
    summary: { ok: 0, warn: 0, fail: 0, unknown: 0, skipped: 0 },
  }
}

function wrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useVerifiedVersion (FR-GEN-12)', () => {
  it('версия вне диапазона: verified=false и перечень скрытых функций', async () => {
    vi.spyOn(api, 'getHealth').mockResolvedValue(healthWith(false))
    const { result } = renderHook(() => useVerifiedVersion(), {
      wrapper: wrapper(),
    })
    await waitFor(() => expect(result.current.version).toBe('v0.1.0'))
    expect(result.current.verified).toBe(false)
    expect(result.current.range).toBe('0.55.2-0.56.0')
    expect(result.current.hiddenFeatures).toEqual(UNVERIFIED_HIDDEN_FEATURES)
    expect(result.current.hiddenFeatures.map((item) => item.id)).toEqual([
      'kit-build-v3',
      'tar-import',
    ])
  })

  it('проверенная версия: скрытых функций нет', async () => {
    vi.spyOn(api, 'getHealth').mockResolvedValue(healthWith(true))
    const { result } = renderHook(() => useVerifiedVersion(), {
      wrapper: wrapper(),
    })
    await waitFor(() => expect(result.current.version).toBe('v0.56.0'))
    expect(result.current.verified).toBe(true)
    expect(result.current.hiddenFeatures).toEqual([])
  })
})
