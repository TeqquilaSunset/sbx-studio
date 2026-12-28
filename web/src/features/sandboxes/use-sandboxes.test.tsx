// Тесты хуков песочниц: живое обновление по событию sandbox.updated через
// мок-соединение, подписка живёт только пока смонтирован подписчик,
// карточка и порты не запрашиваются без имени, ограничитель — три запроса.

import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api, queryKeys, wireEvents } from '@/shared/api'
import type { EventBridge } from '@/shared/api'
import { BridgeContext } from '@/shared/api/bridge-context'
import type {
  SandboxInfo,
  SandboxSummary,
} from '@/shared/api/domains/sandboxes'
import {
  createMockApi,
  type MockEventsConnection,
} from '@/shared/api/mock/mock-api'

import {
  createRequestLimiter,
  sandboxDetailLimiter,
  useSandbox,
  useSandboxPorts,
  useSandboxes,
} from './use-sandboxes'

function summary(name: string): SandboxSummary {
  return {
    name,
    id: `${name}-id`,
    agent: 'shell',
    status: 'running',
    lastUsedAt: '2026-12-13T20:29:06Z',
    mounts: [],
    workspaces: [],
    createdAt: '2026-12-13T14:57:23Z',
    detached: false,
    cpus: null,
    memory: null,
    memoryMib: null,
  }
}

function info(name: string): SandboxInfo {
  return {
    id: `${name}-id`,
    createdAt: '2026-12-13T14:57:23Z',
    name,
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
  const captured: { connection: MockEventsConnection | null } = {
    connection: null,
  }
  const bridge = wireEvents(
    createMockApi({
      onConnection: (connection) => {
        captured.connection = connection
      },
    }),
    qc,
  )
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <BridgeContext.Provider value={bridge as EventBridge}>
        {children}
      </BridgeContext.Provider>
    </QueryClientProvider>
  )
  return { qc, bridge, captured, wrapper }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useSandboxes (T-2.1.17, FR-GEN-06)', () => {
  it('sandbox.updated записывает полный список в кеш, пока подписчик смонтирован', async () => {
    const initial = [summary('old')]
    const updated = [summary('dotnet10'), summary('sbx-kit-builder')]
    vi.spyOn(api, 'listSandboxes').mockResolvedValue(initial)
    const { qc, bridge, captured, wrapper } = setup()
    const { result, unmount } = renderHook(() => useSandboxes(), { wrapper })

    await waitFor(() => expect(result.current.data).toEqual(initial))
    if (!captured.connection) throw new Error('no mock connection')

    act(() => {
      captured.connection?.emit('sandbox.updated', undefined, {
        sandboxes: updated,
      })
    })
    await waitFor(() => expect(result.current.data).toEqual(updated))
    expect(qc.getQueryData(queryKeys.sandboxes)).toEqual(updated)

    unmount()
    const later = [summary('after-unmount')]
    act(() => {
      captured.connection?.emit('sandbox.updated', undefined, {
        sandboxes: later,
      })
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(qc.getQueryData(queryKeys.sandboxes)).toEqual(updated)
    bridge.close()
  })

  it('событие sandbox.updated перечитывает карточку песочницы', async () => {
    const get = vi
      .spyOn(api, 'getSandbox')
      .mockResolvedValueOnce(info('dotnet10'))
      .mockResolvedValueOnce({ ...info('dotnet10'), state: 'stopped' })
    const { bridge, captured, wrapper } = setup()
    const { result, unmount } = renderHook(() => useSandbox('dotnet10'), {
      wrapper,
    })

    await waitFor(() => expect(result.current.data?.state).toBe('running'))
    if (!captured.connection) throw new Error('no mock connection')

    act(() => {
      captured.connection?.emit('sandbox.updated', undefined, {
        sandboxes: [summary('dotnet10')],
      })
    })
    await waitFor(() => expect(result.current.data?.state).toBe('stopped'))
    expect(get).toHaveBeenCalledTimes(2)

    unmount()
    bridge.close()
  })

  it('карточка и порты не запрашиваются без имени', async () => {
    const inspect = vi.spyOn(api, 'getSandbox').mockResolvedValue(info('a'))
    const ports = vi.spyOn(api, 'listSandboxPorts').mockResolvedValue([])
    const { wrapper } = setup()
    const { result } = renderHook(
      () => ({ info: useSandbox(undefined), ports: useSandboxPorts('') }),
      { wrapper },
    )
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(inspect).not.toHaveBeenCalled()
    expect(ports).not.toHaveBeenCalled()
    expect(result.current.info.data).toBeUndefined()
  })

  it('ограничитель держит не больше трёх одновременных запросов', async () => {
    const limiter = createRequestLimiter(3)
    let active = 0
    let maxActive = 0
    const task = () =>
      limiter.run(async () => {
        active += 1
        maxActive = Math.max(maxActive, active)
        await new Promise((resolve) => setTimeout(resolve, 5))
        active -= 1
        return active
      })
    await Promise.all(Array.from({ length: 8 }, () => task()))
    expect(maxActive).toBe(3)
    expect(limiter.active).toBe(0)
    expect(limiter.waiting).toBe(0)
    expect(sandboxDetailLimiter).toBeDefined()
  })
})
