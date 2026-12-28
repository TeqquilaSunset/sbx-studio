// Тесты хуков терминала: открытие и закрытие сеанса перечитывают карточку и
// список песочниц — сеанс будит её, а закрытие может остановить.

import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/shared/api'
import type { PtySessionView } from '@/shared/api/contracts'
import type {
  SandboxInfo,
  SandboxSummary,
} from '@/shared/api/domains/sandboxes'
import { useSandbox, useSandboxes } from '@/features/sandboxes/use-sandboxes'

import {
  useClosePtySession,
  useOpenPtySession,
  usePtySessions,
} from './use-pty'

function session(overrides: Partial<PtySessionView> = {}): PtySessionView {
  return {
    id: 'pty-1',
    sandbox: 'dotnet10',
    session: 'shell',
    state: 'running',
    exitCode: null,
    rows: 30,
    cols: 100,
    command: 'sbx exec -it dotnet10 bash',
    demo: false,
    ...overrides,
  }
}

function summary(): SandboxSummary {
  return {
    name: 'dotnet10',
    id: 'dotnet10-id',
    agent: 'shell',
    status: 'running',
    lastUsedAt: '2026-12-28T10:00:00Z',
    mounts: [],
    workspaces: [],
    createdAt: '2026-12-28T09:00:00Z',
    detached: false,
    cpus: null,
    memory: null,
    memoryMib: null,
  }
}

function info(): SandboxInfo {
  return {
    id: 'dotnet10-id',
    createdAt: '2026-12-28T09:00:00Z',
    name: 'dotnet10',
    agent: 'shell',
    kits: [],
    state: 'running',
    createdVersion: 'v0.56.0',
    uptime: null,
    image: 'img:1',
    imageDigest: '',
    cpus: null,
    memory: null,
    workspace: '',
    additionalWorkspaces: [],
    network: '',
    networkPolicy: {},
    proxy: {},
    detached: false,
    mcpGateway: null,
    mcpMode: null,
    mcpServers: [],
    runtimeMounts: [],
    sessions: null,
    daemonVersion: '',
    daemonUptime: null,
    hostMounts: [],
    workingDir: '',
    effectiveWorkingDir: '',
  }
}

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  )
  return { wrapper }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('use-pty — перечитывание песочницы', () => {
  it('открытие сеанса перечитывает карточку и список песочниц', async () => {
    const getSafe = vi.spyOn(api, 'getSandbox').mockResolvedValue(info())
    const listSafe = vi
      .spyOn(api, 'listSandboxes')
      .mockResolvedValue([summary()])
    vi.spyOn(api, 'listSessions').mockResolvedValue([])
    const opened = vi
      .spyOn(api, 'openSession')
      .mockResolvedValue(session({ session: 'shell' }))
    const { wrapper } = setup()
    const { result } = renderHook(
      () => ({
        open: useOpenPtySession(),
        card: useSandbox('dotnet10'),
        list: useSandboxes(),
        sessions: usePtySessions('dotnet10'),
      }),
      { wrapper },
    )
    await waitFor(() => expect(result.current.card.data).toBeDefined())
    await waitFor(() => expect(result.current.list.data).toBeDefined())
    const cardCalls = getSafe.mock.calls.length
    const listCalls = listSafe.mock.calls.length

    await act(async () => {
      await result.current.open.mutateAsync({
        sandbox: 'dotnet10',
        session: 'shell',
      })
    })
    expect(opened).toHaveBeenCalledTimes(1)
    await waitFor(() =>
      expect(getSafe.mock.calls.length).toBeGreaterThan(cardCalls),
    )
    await waitFor(() =>
      expect(listSafe.mock.calls.length).toBeGreaterThan(listCalls),
    )
  })

  it('закрытие сеанса перечитывает карточку и список песочниц', async () => {
    const getSafe = vi.spyOn(api, 'getSandbox').mockResolvedValue(info())
    const listSafe = vi
      .spyOn(api, 'listSandboxes')
      .mockResolvedValue([summary()])
    vi.spyOn(api, 'listSessions').mockResolvedValue([session()])
    const closed = vi
      .spyOn(api, 'closeSession')
      .mockResolvedValue(session({ state: 'exited', exitCode: 0 }))
    const { wrapper } = setup()
    const { result } = renderHook(
      () => ({
        close: useClosePtySession(),
        card: useSandbox('dotnet10'),
        list: useSandboxes(),
        sessions: usePtySessions('dotnet10'),
      }),
      { wrapper },
    )
    await waitFor(() => expect(result.current.card.data).toBeDefined())
    await waitFor(() => expect(result.current.list.data).toBeDefined())
    const cardCalls = getSafe.mock.calls.length
    const listCalls = listSafe.mock.calls.length

    await act(async () => {
      await result.current.close.mutateAsync('pty-1')
    })
    expect(closed).toHaveBeenCalledTimes(1)
    await waitFor(() =>
      expect(getSafe.mock.calls.length).toBeGreaterThan(cardCalls),
    )
    await waitFor(() =>
      expect(listSafe.mock.calls.length).toBeGreaterThan(listCalls),
    )
  })
})
