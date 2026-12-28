// Тесты таблицы фактических переменных песочницы: источники sbx/песочница,
// секретоподобные значения скрыты ядром, остановленная песочница не
// запрашивается, 409 env.sandbox_stopped и 503 system.no_sbx объясняются.

import { render, screen, waitFor } from '@testing-library/react'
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
import { ApiError, api } from '@/shared/api'
import type { EnvEntry, SystemStatus } from '@/shared/api/contracts'
import type {
  EnvironmentHealth,
  HealthCheck,
} from '@/shared/api/domains/diagnostics'

import { SandboxEnvView } from './SandboxEnvView'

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
    checks: [check('daemon'), check('auth')],
    summary: { ok: 2, warn: 0, fail: 0, unknown: 0, skipped: 0 },
  }
}

function renderView(props: { name: string; state?: string }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <SandboxEnvView {...props} />
      </QueryClientProvider>
    ),
  })
  const routes = ['/onboarding', '/diagnostics', '/login'].map((path) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: () => null,
    }),
  )
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return { client }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('SandboxEnvView', () => {
  it('показывает значения, источники и скрывает секретоподобные под маской до «Показать»', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getHealth').mockResolvedValue(health())
    const entries: EnvEntry[] = [
      {
        name: 'HTTP_PROXY',
        value: 'http://proxy:3128',
        source: 'sbx',
        secretLike: false,
      },
      {
        name: 'GITHUB_TOKEN',
        value: '••••••••',
        source: 'sandbox',
        secretLike: true,
      },
    ]
    const env = vi.spyOn(api, 'sandboxEnv').mockResolvedValue({
      name: 'demo',
      entries,
    })
    const reveal = vi.spyOn(api, 'revealSandboxEnv').mockResolvedValue({
      name: 'GITHUB_TOKEN',
      value: 'ghp_secret_marker',
    })
    renderView({ name: 'demo', state: 'running' })

    expect(
      await screen.findByRole('table', {
        name: 'Переменные песочницы demo',
      }),
    ).toBeInTheDocument()
    expect(env).toHaveBeenCalledWith('demo')
    expect(screen.getByText('HTTP_PROXY')).toBeInTheDocument()
    expect(screen.getByText('http://proxy:3128')).toBeInTheDocument()
    expect(screen.getByText('GITHUB_TOKEN')).toBeInTheDocument()
    expect(screen.getByText('••••••••')).toBeInTheDocument()
    expect(screen.queryByText('ghp_secret_marker')).not.toBeInTheDocument()
    expect(reveal).not.toHaveBeenCalled()
    expect(screen.getByText('sbx')).toBeInTheDocument()
    expect(screen.getByText('песочница')).toBeInTheDocument()

    await user.click(
      screen.getByRole('button', {
        name: 'Показать значение переменной GITHUB_TOKEN',
      }),
    )
    await waitFor(() =>
      expect(reveal).toHaveBeenCalledWith('demo', 'GITHUB_TOKEN'),
    )
    expect(await screen.findByText('ghp_secret_marker')).toBeInTheDocument()
    await user.click(
      screen.getByRole('button', {
        name: 'Скрыть значение переменной GITHUB_TOKEN',
      }),
    )
    expect(screen.queryByText('ghp_secret_marker')).not.toBeInTheDocument()
    expect(screen.getByText('••••••••')).toBeInTheDocument()
  })

  it('ошибка показа значения — сообщением у строки', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getHealth').mockResolvedValue(health())
    vi.spyOn(api, 'sandboxEnv').mockResolvedValue({
      name: 'demo',
      entries: [
        {
          name: 'GITHUB_TOKEN',
          value: '••••••••',
          source: 'sandbox',
          secretLike: true,
        },
      ],
    })
    vi.spyOn(api, 'revealSandboxEnv').mockRejectedValue(
      new ApiError(404, {
        code: 'env.var_not_found',
        params: { name: 'GITHUB_TOKEN' },
        technical: 'not found',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderView({ name: 'demo', state: 'running' })

    await user.click(
      await screen.findByRole('button', {
        name: 'Показать значение переменной GITHUB_TOKEN',
      }),
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Переменная «GITHUB_TOKEN» не найдена в песочнице — обновите список переменных',
    )
    expect(screen.getByText('••••••••')).toBeInTheDocument()
  })

  it('остановленную песочницу не запрашивает и объясняет почему', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getHealth').mockResolvedValue(health())
    const env = vi.spyOn(api, 'sandboxEnv')
    renderView({ name: 'dotnet10', state: 'stopped' })

    expect(
      await screen.findByText(
        /Песочница «dotnet10» остановлена — её переменные не читаются/,
      ),
    ).toBeInTheDocument()
    await waitFor(() => expect(env).not.toHaveBeenCalled())
  })

  it('409 env.sandbox_stopped показывает пояснение', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getHealth').mockResolvedValue(health())
    vi.spyOn(api, 'sandboxEnv').mockRejectedValue(
      new ApiError(409, {
        code: 'env.sandbox_stopped',
        params: { name: 'demo' },
        technical: 'stopped',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderView({ name: 'demo', state: 'running' })
    expect(
      await screen.findByText(/Песочница «demo» остановлена/),
    ).toBeInTheDocument()
  })

  it('без sbx показывает EnvironmentNotice', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(
      status({
        sbx: null,
        warning: { code: 'sbx.not_found', params: {} },
      }),
    )
    vi.spyOn(api, 'getHealth').mockResolvedValue(health())
    renderView({ name: 'demo', state: 'running' })
    expect(
      await screen.findByText('sbx не найден на этой машине'),
    ).toBeInTheDocument()
  })
})
