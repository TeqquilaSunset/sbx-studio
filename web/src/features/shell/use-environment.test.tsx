// Тесты хука состояния окружения (T-2.1.15, FR-GEN-10, NFR-REL-04): пять
// состояний по статусу ядра и отчёту «Доктора», приоритет демона над входом,
// демо-режим и неуверенное ok при сбое запроса здоровья.

import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError, api } from '@/shared/api'
import type { SystemStatus } from '@/shared/api/contracts'
import type {
  EnvironmentHealth,
  HealthCheck,
} from '@/shared/api/domains/diagnostics'

import { useEnvironment } from './use-environment'

function check(id: string, status: HealthCheck['status']): HealthCheck {
  return {
    id,
    status,
    detail: { code: 'health.check.unknown', params: {} },
    problem: null,
    action: null,
    diagnoseId: null,
  }
}

function status(overrides: Partial<SystemStatus> = {}): SystemStatus {
  return {
    version: '0.1.0',
    demo: false,
    pid: 1,
    port: 52341,
    startedAt: '2026-12-16T10:00:00.000Z',
    sbx: {
      clientVersion: 'v0.56.0',
      serverVersion: 'v0.56.0',
      daemonState: 'running',
    },
    warning: null,
    devOrigin: null,
    ...overrides,
  }
}

function healthWith(
  daemon: HealthCheck['status'],
  auth: HealthCheck['status'],
): EnvironmentHealth {
  const checks = [check('daemon', daemon), check('auth', auth)]
  const count = (value: HealthCheck['status']) =>
    checks.filter((item) => item.status === value).length
  return {
    checkedAt: '2026-12-16T10:00:00.000Z',
    cached: false,
    sbx: {
      found: true,
      path: 'C:/tools/sbx.exe',
      clientVersion: 'v0.56.0',
      daemonState: 'running',
      daemonVersion: 'v0.56.0',
      verified: true,
      verifiedRange: '0.55.2-0.56.0',
    },
    checks,
    summary: {
      ok: count('ok'),
      warn: count('warn'),
      fail: count('fail'),
      unknown: count('unknown'),
      skipped: count('skipped'),
    },
  }
}

function renderEnvironment() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return renderHook(() => useEnvironment(), { wrapper })
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useEnvironment (T-2.1.15)', () => {
  it('loading, пока загружается статус ядра', () => {
    vi.spyOn(api, 'systemStatus').mockReturnValue(
      new Promise<SystemStatus>(() => {}),
    )
    vi.spyOn(api, 'getHealth').mockResolvedValue(healthWith('ok', 'ok'))
    const { result } = renderEnvironment()
    expect(result.current).toEqual({ kind: 'loading', check: null })
  })

  it('loading, пока загружается здоровье окружения', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getHealth').mockReturnValue(
      new Promise<EnvironmentHealth>(() => {}),
    )
    const { result } = renderEnvironment()
    await waitFor(() => expect(api.systemStatus).toHaveBeenCalled())
    expect(result.current).toEqual({ kind: 'loading', check: null })
  })

  it('sbx нет в статусе ядра: no_sbx', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(
      status({ sbx: null, warning: { code: 'sbx.not_found', params: {} } }),
    )
    vi.spyOn(api, 'getHealth').mockResolvedValue(healthWith('ok', 'ok'))
    const { result } = renderEnvironment()
    await waitFor(() => expect(result.current.kind).toBe('no_sbx'))
    expect(result.current).toEqual({ kind: 'no_sbx', check: null })
  })

  it.each(['fail', 'warn'] as const)(
    'демон в статусе %s: daemon_down с этой проверкой',
    async (daemonStatus) => {
      vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
      vi.spyOn(api, 'getHealth').mockResolvedValue(
        healthWith(daemonStatus, 'ok'),
      )
      const { result } = renderEnvironment()
      await waitFor(() => expect(result.current.kind).toBe('daemon_down'))
      expect(result.current.check?.id).toBe('daemon')
      expect(result.current.check?.status).toBe(daemonStatus)
    },
  )

  it('демон важнее входа: при обеих проблемах daemon_down', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getHealth').mockResolvedValue(healthWith('fail', 'fail'))
    const { result } = renderEnvironment()
    await waitFor(() => expect(result.current.kind).toBe('daemon_down'))
    expect(result.current.check?.id).toBe('daemon')
  })

  it.each(['fail', 'warn'] as const)(
    'вход в статусе %s при живом демоне: no_auth с проверкой auth',
    async (authStatus) => {
      vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
      vi.spyOn(api, 'getHealth').mockResolvedValue(healthWith('ok', authStatus))
      const { result } = renderEnvironment()
      await waitFor(() => expect(result.current.kind).toBe('no_auth'))
      expect(result.current.check?.id).toBe('auth')
      expect(result.current.check?.status).toBe(authStatus)
    },
  )

  it('всё в норме: ok без проверки', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getHealth').mockResolvedValue(healthWith('ok', 'ok'))
    const { result } = renderEnvironment()
    await waitFor(() => expect(result.current.kind).toBe('ok'))
    expect(result.current).toEqual({ kind: 'ok', check: null })
  })

  it('ошибка запроса здоровья: ok с признаком uncertain', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getHealth').mockRejectedValue(new Error('health failed'))
    const { result } = renderEnvironment()
    await waitFor(() => expect(result.current.kind).toBe('ok'))
    expect(result.current).toEqual({
      kind: 'ok',
      check: null,
      uncertain: true,
    })
  })

  it('ответ здоровья 503 system.no_sbx: no_sbx', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getHealth').mockRejectedValue(
      new ApiError(503, {
        code: 'system.no_sbx',
        params: {},
        technical: 'sbx client is unavailable',
        details: [],
        hints: [],
        output: '',
      }),
    )
    const { result } = renderEnvironment()
    await waitFor(() => expect(result.current.kind).toBe('no_sbx'))
    expect(result.current).toEqual({ kind: 'no_sbx', check: null })
  })

  it('демо-режим всегда ok, даже если sbx нет в статусе', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(
      status({ demo: true, sbx: null }),
    )
    vi.spyOn(api, 'getHealth').mockRejectedValue(new Error('health failed'))
    const { result } = renderEnvironment()
    await waitFor(() => expect(result.current.kind).toBe('ok'))
    expect(result.current).toEqual({ kind: 'ok', check: null })
  })
})
