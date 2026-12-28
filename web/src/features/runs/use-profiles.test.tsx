// Тесты хуков профилей запуска: событие sandbox.updated перечитывает список,
// дерево файлов библиотеки даёт имена провайдеров.

import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api, wireEvents, type EventBridge } from '@/shared/api'
import { BridgeContext } from '@/shared/api/bridge-context'
import type { FileNode, ProfileView } from '@/shared/api/contracts'
import {
  createMockApi,
  type MockEventsConnection,
} from '@/shared/api/mock/mock-api'

import { providerNamesFromTree, useProfiles } from './use-profiles'

function profileView(id: string, running = false): ProfileView {
  return {
    profile: {
      schema: 1,
      id,
      title: id,
      library: 'lib-1',
      image: 'opencode',
      imageVersion: null,
      sandbox: {
        name: id,
        mode: 'server',
        workspaces: { primary: null, additional: [] },
        resources: { cpus: null, memory: null },
        env: {},
        ports: [],
        skills: null,
        clone: false,
        ephemeral: false,
      },
      provider: null,
      launch: {
        buildIfMissing: true,
        openClient: 'browser',
        desktopApp: null,
        workspaceLink: true,
      },
      server: { port: 4096 },
      autostart: false,
    },
    sandbox: running ? { name: id, state: 'running', agent: 'opencode' } : null,
    address: running ? 'http://127.0.0.1:4096' : null,
  }
}

function setup() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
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

describe('useProfiles', () => {
  it('событие sandbox.updated перечитывает профили с живыми фактами', async () => {
    const initial = {
      profiles: [profileView('demo', false)],
      unreadableFiles: [],
    }
    const updated = {
      profiles: [profileView('demo', true)],
      unreadableFiles: [],
    }
    const list = vi
      .spyOn(api, 'listProfiles')
      .mockResolvedValueOnce(initial)
      .mockResolvedValue(updated)
    const { bridge, captured, wrapper } = setup()
    const { result, unmount } = renderHook(() => useProfiles(), { wrapper })

    await waitFor(() => expect(result.current.data).toEqual(initial))
    if (!captured.connection) throw new Error('no mock connection')

    act(() => {
      captured.connection?.emit('sandbox.updated', undefined, { sandboxes: [] })
    })
    await waitFor(() => expect(result.current.data).toEqual(updated))
    expect(list.mock.calls.length).toBeGreaterThanOrEqual(2)

    unmount()
    bridge.close()
  })

  it('извлекает имена провайдеров из дерева файлов библиотеки', () => {
    const tree: FileNode = {
      name: 'library',
      path: '',
      kind: 'dir',
      children: [
        {
          name: 'providers',
          path: 'providers',
          kind: 'dir',
          children: [
            {
              name: 'b-provider.yaml',
              path: 'providers/b-provider.yaml',
              kind: 'file',
              children: [],
            },
            {
              name: 'a-provider.yaml',
              path: 'providers/a-provider.yaml',
              kind: 'file',
              children: [],
            },
            {
              name: 'readme.txt',
              path: 'providers/readme.txt',
              kind: 'file',
              children: [],
            },
          ],
        },
        {
          name: 'images',
          path: 'images',
          kind: 'dir',
          children: [],
        },
      ],
    }
    expect(providerNamesFromTree(tree)).toEqual(['a-provider', 'b-provider'])
    expect(
      providerNamesFromTree({
        name: 'library',
        path: '',
        kind: 'dir',
        children: [],
      }),
    ).toEqual([])
  })
})
