// Тесты раздела «MCP-серверы» (SC-27, T-3.7.8): список с подписями,
// пустое состояние, ошибка загрузки, демо-пояснение со скрытыми действиями,
// карточка с шаблонами заголовков и удаление с вводом имени.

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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { ApiError, api } from '@/shared/api'
import type {
  McpServerDetailView,
  McpServerView,
  Operation,
  SystemStatus,
} from '@/shared/api/contracts'
import type {
  EnvironmentHealth,
  HealthCheck,
} from '@/shared/api/domains/diagnostics'

import { McpSection } from './McpSection'

function status(overrides: Partial<SystemStatus> = {}): SystemStatus {
  return {
    version: '0.1.0',
    demo: false,
    pid: 1,
    port: 52341,
    startedAt: '2026-12-20T10:00:00.000Z',
    sbx: {
      clientVersion: 'v0.57.0',
      serverVersion: 'v0.57.0',
      daemonState: 'running',
    },
    warning: null,
    devOrigin: null,
    ...overrides,
  }
}

function health(): EnvironmentHealth {
  const check = (id: string): HealthCheck => ({
    id,
    status: 'ok',
    detail: { code: 'health.detail.auth_ok', params: {} },
    problem: null,
    action: null,
    diagnoseId: null,
  })
  return {
    checkedAt: '2026-12-20T10:00:00.000Z',
    cached: false,
    sbx: {
      found: true,
      path: 'C:/tools/sbx.exe',
      clientVersion: 'v0.57.0',
      daemonState: 'running',
      daemonVersion: 'v0.57.0',
      verified: true,
      verifiedRange: '0.55.2-0.57.0',
    },
    checks: [check('daemon'), check('auth')],
    summary: { ok: 2, warn: 0, fail: 0, unknown: 0, skipped: 0 },
  }
}

function server(overrides: Partial<McpServerView> = {}): McpServerView {
  return {
    name: 'demo-remote',
    transport: 'url',
    endpoint: 'https://mcp.example.test/mcp',
    url: 'https://mcp.example.test/mcp',
    args: [],
    requiresOauth: true,
    authStatus: 'unauthorized',
    usable: false,
    nextStep: 'sbx mcp auth demo-remote',
    headers: [],
    sandboxIdentityHeaders: false,
    sandbox: null,
    source: null,
    ...overrides,
  }
}

function detail(
  overrides: Partial<McpServerDetailView> = {},
): McpServerDetailView {
  return {
    ...server(),
    description: 'Удалённый MCP-сервер с авторизацией OAuth',
    local: false,
    oauthAuthorizationServer: 'https://auth.example.test',
    clientId: 'demo-client',
    scopes: ['read'],
    resource: null,
    ...overrides,
  }
}

function operation(
  type: string,
  titleCode: string,
  params: Record<string, string>,
  stepIds: string[] = ['check', 'command', 'verify'],
): Operation {
  const now = '2026-12-20T10:00:00.000Z'
  const namespace = type === 'mcp.auth' ? 'mcp_auth' : 'mcp'
  return {
    id: `op-${type}`,
    type,
    status: 'succeeded',
    title: { code: titleCode, params },
    object: params.name ?? null,
    queueClass: 'mcp',
    createdAt: now,
    startedAt: now,
    finishedAt: now,
    steps: stepIds.map((id) => ({
      id,
      title: { code: `step.${namespace}.${id}`, params: {} },
      status: 'succeeded' as const,
      detail: {},
      startedAt: now,
      finishedAt: now,
    })),
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <McpSection />
      </QueryClientProvider>
    ),
  })
  const routes = [
    '/operations/$id',
    '/onboarding',
    '/diagnostics',
    '/login',
    '/sandboxes/$name',
  ].map((path) =>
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
  return { client, router }
}

beforeEach(() => {
  vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
  vi.spyOn(api, 'getHealth').mockResolvedValue(health())
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('McpSection (SC-27)', () => {
  it('показывает список серверов, подписи состояний и кнопки действий', async () => {
    vi.spyOn(api, 'listServers').mockResolvedValue([
      server(),
      server({
        name: 'demo-local',
        transport: 'command',
        endpoint: 'npx @modelcontextprotocol/server-filesystem',
        url: null,
        command: 'npx',
        args: ['@modelcontextprotocol/server-filesystem'],
        requiresOauth: false,
        authStatus: 'not_required',
        usable: true,
        nextStep: null,
      }),
    ])
    renderPage()

    expect(
      await screen.findByRole('heading', { name: 'MCP-серверы', level: 1 }),
    ).toBeInTheDocument()
    const remote = await screen.findByRole('row', { name: /demo-remote/ })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Обновить' })).toBeEnabled(),
    )
    expect(
      screen.getByRole('button', { name: 'Зарегистрировать…' }),
    ).toBeEnabled()
    expect(screen.queryByText('Демо-режим')).not.toBeInTheDocument()
    expect(within(remote).getByText('адрес')).toBeInTheDocument()
    expect(
      within(remote).getByText('https://mcp.example.test/mcp'),
    ).toBeInTheDocument()
    expect(within(remote).getByText('нужна авторизация')).toBeInTheDocument()
    expect(within(remote).getByText('недоступен')).toBeInTheDocument()
    expect(
      within(remote).getByText('sbx mcp auth demo-remote'),
    ).toBeInTheDocument()
    for (const label of [
      'Подробнее',
      'Подключить к песочнице…',
      'Отключить от песочницы…',
      'Авторизовать…',
      'Удалить авторизацию',
      'Удалить',
    ]) {
      expect(
        within(remote).getByRole('button', { name: label }),
      ).toBeInTheDocument()
    }

    const local = screen.getByRole('row', { name: /demo-local/ })
    expect(within(local).getByText('команда')).toBeInTheDocument()
    expect(
      within(local).getByText('npx @modelcontextprotocol/server-filesystem'),
    ).toBeInTheDocument()
    expect(within(local).getByText('не требуется')).toBeInTheDocument()
    expect(within(local).getByText('доступен')).toBeInTheDocument()
    expect(
      within(local).queryByRole('button', { name: 'Авторизовать…' }),
    ).not.toBeInTheDocument()
    expect(
      within(local).queryByRole('button', { name: 'Удалить авторизацию' }),
    ).not.toBeInTheDocument()
  })

  it('показывает пустое состояние', async () => {
    vi.spyOn(api, 'listServers').mockResolvedValue([])
    renderPage()

    expect(
      await screen.findByText('MCP-серверы не зарегистрированы'),
    ).toBeInTheDocument()
    expect(
      screen.getAllByRole('button', { name: 'Зарегистрировать…' }).length,
    ).toBeGreaterThan(0)
  })

  it('показывает карточку ошибки списка с кодом и повтором', async () => {
    vi.spyOn(api, 'listServers').mockRejectedValue(
      new ApiError(503, {
        code: 'mcp.list_unavailable',
        params: { exitCode: 1 },
        technical: 'sbx mcp ls failed',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderPage()

    expect(
      await screen.findByText(/команда завершилась с кодом 1/),
    ).toBeInTheDocument()
    expect(
      screen.getAllByText('Не удалось прочитать список MCP-серверов'),
    ).toHaveLength(1)
    expect(
      screen.getByRole('button', { name: 'Повторить' }),
    ).toBeInTheDocument()
  })

  it('в демо-режиме поясняет и скрывает меняющие действия', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status({ demo: true }))
    vi.spyOn(api, 'listServers').mockResolvedValue([
      server(),
      server({
        name: 'demo-fetch',
        endpoint: 'docker.io/mcp/fetch',
        url: 'docker.io/mcp/fetch',
        requiresOauth: false,
        authStatus: 'not_required',
        usable: true,
        nextStep: null,
      }),
    ])
    const readServer = vi.spyOn(api, 'readServer').mockResolvedValue(detail())
    renderPage()

    expect(
      await screen.findByText(
        'Регистрация, подключение, авторизация и удаление MCP-серверов недоступны без настоящего sbx.',
      ),
    ).toBeInTheDocument()
    const remote = await screen.findByRole('row', { name: /demo-remote/ })
    expect(
      within(remote).getByRole('button', { name: 'Подробнее' }),
    ).toBeInTheDocument()
    expect(
      within(remote).queryByRole('button', { name: 'Подключить к песочнице…' }),
    ).not.toBeInTheDocument()
    expect(
      within(remote).queryByRole('button', { name: 'Удалить' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Зарегистрировать…' }),
    ).not.toBeInTheDocument()

    await userEvent.click(
      within(remote).getByRole('button', { name: 'Подробнее' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'MCP-сервер: demo-remote',
    })
    await waitFor(() =>
      expect(within(dialog).getByText('Требует OAuth')).toBeInTheDocument(),
    )
    expect(readServer).toHaveBeenCalledWith('demo-remote')
    expect(
      within(dialog).getByText('Демо-режим: меняющие действия недоступны.'),
    ).toBeInTheDocument()
    expect(
      within(dialog).queryByRole('button', { name: 'Подключить к песочнице…' }),
    ).not.toBeInTheDocument()
  })

  it('удаляет сервер только после ввода имени', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listServers').mockResolvedValue([server()])
    const remove = vi
      .spyOn(api, 'removeServer')
      .mockResolvedValue(
        operation('mcp.remove', 'op.mcp.remove', { name: 'demo-remote' }),
      )
    renderPage()

    const row = await screen.findByRole('row', { name: /demo-remote/ })
    await user.click(within(row).getByRole('button', { name: 'Удалить' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Удалить MCP-сервер «demo-remote»?',
    })
    expect(
      within(dialog).getByText(
        'Удаляется регистрация и сохранённая авторизация; секреты заголовков остаются; сервер остаётся подключённым к песочницам, где он загружен.',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Регистрация MCP-сервера «demo-remote» и сохранённая авторизация',
      ),
    ).toBeInTheDocument()
    const confirm = within(dialog).getByRole('button', { name: 'Удалить' })
    expect(confirm).toBeDisabled()
    expect(remove).not.toHaveBeenCalled()

    await user.type(
      within(dialog).getByLabelText('Введите имя сервера для подтверждения'),
      'demo-remote',
    )
    expect(confirm).toBeEnabled()
    await user.click(confirm)

    await waitFor(() => expect(remove).toHaveBeenCalledWith('demo-remote'))
    expect(
      await screen.findByText('MCP-сервер «demo-remote» удалён'),
    ).toBeInTheDocument()
  })

  it('показывает карточку с шаблонами заголовков без значений секретов', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listServers').mockResolvedValue([server()])
    vi.spyOn(api, 'readServer').mockResolvedValue(
      detail({
        headers: [
          { name: 'Authorization', value: 'Bearer ${TOKEN}', secretSet: true },
        ],
      }),
    )
    renderPage()

    const row = await screen.findByRole('row', { name: /demo-remote/ })
    await user.click(within(row).getByRole('button', { name: 'Подробнее' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'MCP-сервер: demo-remote',
    })
    expect(
      await within(dialog).findByText('Authorization: Bearer ${TOKEN}'),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('Клиент OAuth')).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Подключить к песочнице…' }),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Удалить' }),
    ).toBeInTheDocument()
  })

  it('без sbx показывает общий баннер ограниченного режима', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(
      status({ sbx: null, warning: { code: 'sbx.not_found', params: {} } }),
    )
    const list = vi.spyOn(api, 'listServers')
    renderPage()

    expect(
      await screen.findByText('sbx не найден на этой машине'),
    ).toBeInTheDocument()
    expect(list).not.toHaveBeenCalled()
  })
})
