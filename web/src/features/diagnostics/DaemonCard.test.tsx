// Тесты блока «Демон sbx» на «Докторе» (T-3.6.1, FR-DIA-07): состояние
// и время работы, запуск без подтверждения, перезапуск и остановка —
// с подтверждением второго класса и числом работающих песочниц.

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
import { i18n } from '@/app/i18n'
import { api } from '@/shared/api'
import type { Operation, SandboxSummary } from '@/shared/api/contracts'
import type { EnvironmentHealth } from '@/shared/api/domains/diagnostics'

import { DaemonCard } from './DaemonCard'

function check(
  id: string,
  status: EnvironmentHealth['checks'][number]['status'],
  detail: EnvironmentHealth['checks'][number]['detail'],
): EnvironmentHealth['checks'][number] {
  return { id, status, detail, problem: null, action: null, diagnoseId: null }
}

function healthFixture(
  daemonStatus: 'ok' | 'fail',
  overrides: Partial<EnvironmentHealth> = {},
): EnvironmentHealth {
  return {
    checkedAt: '2026-12-19T10:00:00.000Z',
    cached: false,
    sbx: {
      found: true,
      path: 'C:/tools/sbx.exe',
      clientVersion: 'v0.56.0',
      daemonState: daemonStatus === 'ok' ? 'running' : 'stopped',
      daemonVersion: 'v0.56.0',
      verified: true,
      verifiedRange: '0.55.2-0.56.0',
    },
    checks: [
      check(
        'daemon',
        daemonStatus,
        daemonStatus === 'ok'
          ? { code: 'health.detail.daemon_up_uptime', params: { uptime: '4h' } }
          : { code: 'health.detail.daemon_down', params: {} },
      ),
    ],
    summary: {
      ok: daemonStatus === 'ok' ? 1 : 0,
      warn: 0,
      fail: daemonStatus === 'ok' ? 0 : 1,
      unknown: 0,
      skipped: 0,
    },
    ...overrides,
  }
}

const DAEMON_OPERATION = (type: string): Operation => ({
  id: 'op-daemon-card',
  type,
  status: 'succeeded',
  title: { code: `op.${type}`, params: {} },
  object: null,
  queueClass: null,
  createdAt: '2026-12-19T10:00:00.000Z',
  startedAt: '2026-12-19T10:00:00.000Z',
  finishedAt: '2026-12-19T10:00:01.000Z',
  steps: [
    {
      id: 'command',
      title: { code: 'step.daemon.command', params: {} },
      status: 'succeeded',
      detail: {},
      startedAt: '2026-12-19T10:00:00.000Z',
      finishedAt: '2026-12-19T10:00:01.000Z',
    },
    {
      id: 'verify',
      title: { code: 'step.daemon.verify', params: {} },
      status: 'succeeded',
      detail: {},
      startedAt: '2026-12-19T10:00:01.000Z',
      finishedAt: '2026-12-19T10:00:01.000Z',
    },
  ],
  progress: null,
  cancellable: false,
  logSize: 0,
  logLines: 0,
  error: null,
})

function sandbox(name: string, status: 'running' | 'stopped'): SandboxSummary {
  return {
    name,
    id: `${name}-id`,
    agent: 'shell',
    status,
    lastUsedAt: '2026-12-19T09:00:00.000Z',
    mounts: [],
    workspaces: [],
    createdAt: '2026-12-19T08:00:00.000Z',
    detached: false,
    cpus: null,
    memory: null,
    memoryMib: null,
  }
}

function renderCard(health: EnvironmentHealth) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => <DaemonCard health={health} />,
  })
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return client
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  vi.restoreAllMocks()
})

describe('DaemonCard (T-3.6.1, FR-DIA-07)', () => {
  it('демон остановлен: состояние и кнопка запуска, ход операции после действия', async () => {
    const user = userEvent.setup()
    const daemonAction = vi
      .spyOn(api, 'daemonAction')
      .mockResolvedValue(DAEMON_OPERATION('system.daemon.start'))
    vi.spyOn(api, 'getOperation').mockResolvedValue(
      DAEMON_OPERATION('system.daemon.start'),
    )
    renderCard(healthFixture('fail'))

    const card = await screen.findByTestId('daemon-card')
    expect(within(card).getByText('Демон sbx')).toBeInTheDocument()
    expect(within(card).getByText('остановлен')).toBeInTheDocument()
    expect(
      within(card).queryByRole('button', { name: 'Перезапустить' }),
    ).toBeNull()

    await user.click(within(card).getByRole('button', { name: 'Запустить' }))
    await waitFor(() => {
      expect(daemonAction).toHaveBeenCalledWith('start')
    })
    expect(await screen.findByText('Демон sbx запущен')).toBeInTheDocument()
  })

  it('демон запущен: время работы, перезапуск и остановка вместо запуска', async () => {
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([])
    renderCard(healthFixture('ok'))

    const card = await screen.findByTestId('daemon-card')
    expect(within(card).getByText('запущен')).toBeInTheDocument()
    expect(within(card).getByText('время работы: 4h')).toBeInTheDocument()
    expect(
      within(card).getByRole('button', { name: 'Перезапустить' }),
    ).toBeInTheDocument()
    expect(
      within(card).getByRole('button', { name: 'Остановить' }),
    ).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Запустить' })).toBeNull()
  })

  it('перезапуск требует подтверждения с числом работающих песочниц', async () => {
    const user = userEvent.setup()
    const daemonAction = vi
      .spyOn(api, 'daemonAction')
      .mockResolvedValue(DAEMON_OPERATION('system.daemon.restart'))
    vi.spyOn(api, 'getOperation').mockResolvedValue(
      DAEMON_OPERATION('system.daemon.restart'),
    )
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([
      sandbox('dotnet10', 'running'),
      sandbox('tools', 'running'),
      sandbox('old', 'stopped'),
    ])
    renderCard(healthFixture('ok'))
    const card = await screen.findByTestId('daemon-card')

    await user.click(
      within(card).getByRole('button', { name: 'Перезапустить' }),
    )
    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText('Перезапустить демона sbx?'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Будут остановлены работающие песочницы: 2.'),
    ).toBeInTheDocument()

    // Отмена не подаёт действие
    await user.click(within(dialog).getByRole('button', { name: 'Отменить' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    expect(daemonAction).not.toHaveBeenCalled()

    await user.click(
      within(card).getByRole('button', { name: 'Перезапустить' }),
    )
    const reopened = await screen.findByRole('dialog')
    await user.click(
      within(reopened).getByRole('button', { name: 'Перезапустить' }),
    )
    await waitFor(() => {
      expect(daemonAction).toHaveBeenCalledWith('restart')
    })
    expect(await screen.findByText('Демон sbx перезапущен')).toBeInTheDocument()
  })

  it('остановка требует подтверждения и подаёт действие stop', async () => {
    const user = userEvent.setup()
    const daemonAction = vi
      .spyOn(api, 'daemonAction')
      .mockResolvedValue(DAEMON_OPERATION('system.daemon.stop'))
    vi.spyOn(api, 'getOperation').mockResolvedValue(
      DAEMON_OPERATION('system.daemon.stop'),
    )
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([])
    renderCard(healthFixture('ok'))
    const card = await screen.findByTestId('daemon-card')

    await user.click(within(card).getByRole('button', { name: 'Остановить' }))
    const dialog = await screen.findByRole('dialog')
    // Список песочниц прочитан и пуст — известное «0 песочниц»
    expect(
      within(dialog).getByText('Работающих песочниц: 0.'),
    ).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Остановить' }))
    await waitFor(() => {
      expect(daemonAction).toHaveBeenCalledWith('stop')
    })
    expect(await screen.findByText('Демон sbx остановлен')).toBeInTheDocument()
  })

  it('список песочниц не прочитан: предупреждение без числа', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSandboxes').mockRejectedValue(new Error('unavailable'))
    renderCard(healthFixture('ok'))
    const card = await screen.findByTestId('daemon-card')

    await user.click(within(card).getByRole('button', { name: 'Остановить' }))
    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText('Работающие песочницы будут остановлены.'),
    ).toBeInTheDocument()
  })

  it('без sbx блока нет: строка проверки объясняет ограниченный режим', async () => {
    renderCard(healthFixture('fail', { sbx: null }))
    // Маршрутизатор рендерится асинхронно: даём ему готовый кадр
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByTestId('daemon-card')).not.toBeInTheDocument()
  })
})
