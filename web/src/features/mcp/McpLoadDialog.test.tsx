// Тесты диалога подключения и отключения MCP-сервера (FR-MCP-04): выбор
// песочницы (для отключения — только работающие), пояснение, операции
// mcp.load и mcp.unload, пустой список работающих песочниц.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { api } from '@/shared/api'
import type { Operation, SandboxSummary } from '@/shared/api/contracts'

import { McpLoadDialog } from './McpLoadDialog'

const NOW = '2026-12-20T10:00:00.000Z'

function sandbox(name: string, status: string): SandboxSummary {
  return {
    name,
    id: `sbx-${name}`,
    agent: 'shell',
    status,
    lastUsedAt: NOW,
    mounts: [],
    workspaces: [],
    createdAt: NOW,
    detached: true,
    cpus: null,
    memory: null,
    memoryMib: null,
  }
}

function operation(type: string, sandboxName: string): Operation {
  return {
    id: `op-${type}`,
    type,
    status: 'succeeded',
    title: {
      code: type === 'mcp.load' ? 'op.mcp.load' : 'op.mcp.unload',
      params: { name: 'demo-server', sandbox: sandboxName },
    },
    object: 'demo-server',
    queueClass: `sandbox:${sandboxName}`,
    createdAt: NOW,
    startedAt: NOW,
    finishedAt: NOW,
    steps: ['check', 'command', 'verify'].map((id) => ({
      id,
      title: { code: `step.mcp.${id}`, params: {} },
      status: 'succeeded' as const,
      detail: {},
      startedAt: NOW,
      finishedAt: NOW,
    })),
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function renderDialog(mode: 'load' | 'unload') {
  const onClose = vi.fn()
  const onCompleted = vi.fn()
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <McpLoadDialog
          open
          name="demo-server"
          mode={mode}
          onClose={onClose}
          onCompleted={onCompleted}
        />
      </QueryClientProvider>
    ),
  })
  const routes = ['/operations/$id'].map((path) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: () => null,
    }),
  )
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ['/integrations/mcp'] }),
  })
  render(<RouterProvider router={router} />)
  return { onClose, onCompleted }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('McpLoadDialog', () => {
  it('подключает сервер к выбранной песочнице, включая остановленную', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([
      sandbox('dotnet10', 'stopped'),
      sandbox('e2e-sandbox', 'running'),
    ])
    const load = vi
      .spyOn(api, 'loadServer')
      .mockResolvedValue(operation('mcp.load', 'dotnet10'))
    const { onCompleted, onClose } = renderDialog('load')

    const dialog = await screen.findByRole('dialog', {
      name: 'Подключить MCP-сервер «demo-server» к песочнице',
    })
    expect(
      within(dialog).getByText(
        'В работающей песочнице инструменты появятся сразу; остановленная получит сервер при следующем старте.',
      ),
    ).toBeInTheDocument()
    const select = await within(dialog).findByLabelText('Песочница')
    expect(
      within(select).getByRole('option', { name: /e2e-sandbox/ }),
    ).toBeInTheDocument()
    expect(
      within(select).getByRole('option', { name: /dotnet10/ }),
    ).toBeInTheDocument()
    await user.selectOptions(select, 'dotnet10')
    await user.click(within(dialog).getByRole('button', { name: 'Подключить' }))

    await waitFor(() =>
      expect(load).toHaveBeenCalledWith('demo-server', 'dotnet10'),
    )
    await waitFor(() => expect(onCompleted).toHaveBeenCalledWith('dotnet10'))
    expect(onClose).toHaveBeenCalled()
  })

  it('для отключения показывает только работающие песочницы', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([
      sandbox('dotnet10', 'stopped'),
      sandbox('e2e-sandbox', 'running'),
    ])
    const unload = vi
      .spyOn(api, 'unloadServer')
      .mockResolvedValue(operation('mcp.unload', 'e2e-sandbox'))
    const { onCompleted } = renderDialog('unload')

    const dialog = await screen.findByRole('dialog', {
      name: 'Отключить MCP-сервер «demo-server» от песочницы',
    })
    const select = await within(dialog).findByLabelText('Песочница')
    expect(
      within(select).getByRole('option', { name: /e2e-sandbox/ }),
    ).toBeInTheDocument()
    expect(
      within(select).queryByRole('option', { name: /dotnet10/ }),
    ).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Отключить' }))

    await waitFor(() =>
      expect(unload).toHaveBeenCalledWith('demo-server', 'e2e-sandbox'),
    )
    await waitFor(() => expect(onCompleted).toHaveBeenCalledWith('e2e-sandbox'))
  })

  it('без работающих песочниц не даёт отключить сервер', async () => {
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([
      sandbox('dotnet10', 'stopped'),
    ])
    const unload = vi.spyOn(api, 'unloadServer')
    renderDialog('unload')

    const dialog = await screen.findByRole('dialog', {
      name: 'Отключить MCP-сервер «demo-server» от песочницы',
    })
    expect(
      await within(dialog).findByText('Работающих песочниц нет'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Отключить' }),
    ).toBeDisabled()
    expect(unload).not.toHaveBeenCalled()
  })
})
