// Тесты запросов «Доктора» (FR-DIA-01..03): ключи кеша, чтение API и
// обновление состояния по «Проверить снова» — результат идёт в кеш запроса,
// отчёт diagnose сбрасывается.

import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/shared/api'
import type {
  DaemonLogTail,
  DiagnoseReport,
  EnvironmentHealth,
} from '@/shared/api/domains/diagnostics'
import {
  diagnoseKey,
  healthKey,
  useDaemonLogTail,
  useDaemonLogTailKey,
  useDiagnoseReport,
  useHealth,
  useRefreshHealth,
} from './use-health'

const HEALTH: EnvironmentHealth = {
  checkedAt: '2026-12-16T10:00:00.000Z',
  cached: false,
  sbx: null,
  checks: [],
  summary: { ok: 0, warn: 0, fail: 0, unknown: 0, skipped: 0 },
}

const REFRESHED: EnvironmentHealth = {
  ...HEALTH,
  checkedAt: '2026-12-16T10:05:00.000Z',
}

const REPORT: DiagnoseReport = {
  checks: [],
  summary: { pass: 0, warn: 0, fail: 0, skip: 0 },
  checkedAt: '2026-12-16T10:00:00.000Z',
}

const TAIL: DaemonLogTail = {
  lines: [{ n: 1, text: 'line one' }],
  firstLine: 1,
  truncated: false,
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

describe('use-health (FR-DIA-01..03)', () => {
  it('ключи запросов стабильны, предел хвоста по умолчанию — 1000', () => {
    expect(healthKey).toEqual(['diagnostics', 'health'])
    expect(diagnoseKey).toEqual(['diagnostics', 'diagnose'])
    expect(useDaemonLogTailKey(undefined)).toEqual([
      'diagnostics',
      'daemon-log',
      1000,
    ])
    expect(useDaemonLogTailKey(250)).toEqual(['diagnostics', 'daemon-log', 250])
  })

  it('читает состояние окружения, отчёт diagnose и хвост журнала', async () => {
    const client = makeClient()
    const health = vi.spyOn(api, 'getHealth').mockResolvedValue(HEALTH)
    const diagnose = vi
      .spyOn(api, 'getDiagnoseReport')
      .mockResolvedValue(REPORT)
    const tail = vi.spyOn(api, 'getDaemonLogTail').mockResolvedValue(TAIL)
    const { result } = renderHook(
      () => ({
        health: useHealth(),
        diagnose: useDiagnoseReport(),
        tail: useDaemonLogTail(25),
      }),
      { wrapper: wrapperFor(client) },
    )

    await waitFor(() => {
      expect(result.current.health.data).toEqual(HEALTH)
      expect(result.current.diagnose.data).toEqual(REPORT)
      expect(result.current.tail.data).toEqual(TAIL)
    })
    expect(health).toHaveBeenCalledTimes(1)
    expect(diagnose).toHaveBeenCalledTimes(1)
    expect(tail).toHaveBeenCalledWith(25)
  })

  it('«Проверить снова» кладёт обновление в кеш и сбрасывает отчёт diagnose', async () => {
    const client = makeClient()
    vi.spyOn(api, 'getHealth').mockResolvedValue(HEALTH)
    const diagnose = vi
      .spyOn(api, 'getDiagnoseReport')
      .mockResolvedValue(REPORT)
    const refresh = vi.spyOn(api, 'refreshHealth').mockResolvedValue(REFRESHED)
    const { result } = renderHook(
      () => ({
        health: useHealth(),
        diagnose: useDiagnoseReport(),
        refresh: useRefreshHealth(),
      }),
      { wrapper: wrapperFor(client) },
    )

    await waitFor(() => {
      expect(result.current.health.data).toEqual(HEALTH)
      expect(result.current.diagnose.data).toEqual(REPORT)
    })
    expect(diagnose).toHaveBeenCalledTimes(1)

    await act(async () => {
      await result.current.refresh.mutateAsync()
    })

    expect(refresh).toHaveBeenCalledTimes(1)
    expect(client.getQueryData(healthKey)).toEqual(REFRESHED)
    await waitFor(() => {
      expect(result.current.health.data).toEqual(REFRESHED)
      expect(diagnose).toHaveBeenCalledTimes(2)
    })
  })
})
