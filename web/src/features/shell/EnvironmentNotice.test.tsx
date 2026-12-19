// Тесты объяснения ограниченного окружения (T-2.1.15, FR-GEN-10,
// NFR-REL-04): заголовок, пояснение и действие для трёх состояний —
// нет sbx, демон не отвечает, нет входа в Docker. У демона основное
// действие — «Запустить демон» (T-3.6.1, FR-DIA-07): операция и ход.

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
import { i18n } from '@/app/i18n'
import { api, queryKeys } from '@/shared/api'
import type { Operation } from '@/shared/api/contracts'
import { healthKey } from '@/features/diagnostics/use-health'

import {
  EnvironmentNotice,
  type EnvironmentNoticeKind,
} from './EnvironmentNotice'

const DAEMON_OPERATION: Operation = {
  id: 'op-daemon-test',
  type: 'system.daemon.start',
  status: 'succeeded',
  title: { code: 'op.system.daemon.start', params: {} },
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
      finishedAt: '2026-12-19T10:00:00.500Z',
    },
    {
      id: 'wait',
      title: { code: 'step.daemon.wait', params: {} },
      status: 'succeeded',
      detail: {},
      startedAt: '2026-12-19T10:00:00.500Z',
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
}

function renderNotice(kind: EnvironmentNoticeKind) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const rootRoute = createRootRoute({
    component: () => <EnvironmentNotice kind={kind} />,
  })
  const onboardingRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/onboarding',
    component: () => <p>onboarding</p>,
  })
  const loginRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/login',
    component: () => <p>login</p>,
  })
  const diagnosticsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/diagnostics',
    component: () => <p>diagnostics</p>,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      onboardingRoute,
      loginRoute,
      diagnosticsRoute,
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { router, invalidate }
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  vi.restoreAllMocks()
})

describe('EnvironmentNotice (T-2.1.15)', () => {
  it('sbx не найден: объяснение и кнопка мастера первого запуска', async () => {
    const user = userEvent.setup()
    const { router } = renderNotice('no_sbx')

    expect(
      await screen.findByText('sbx не найден на этой машине'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Установите sbx и пройдите мастер первого запуска/),
    ).toBeInTheDocument()
    const button = screen.getByRole('button', {
      name: 'Открыть мастер первого запуска',
    })
    await user.click(button)
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/onboarding')
    })
  })

  it('демон не отвечает: «Перепроверить» обновляет здоровье и статус, ссылка ведёт в «Доктора»', async () => {
    const user = userEvent.setup()
    const { router, invalidate } = renderNotice('daemon_down')

    expect(await screen.findByText('Демон sbx не отвечает')).toBeInTheDocument()
    expect(
      screen.getByText(/Запустите демон sbx или перепроверьте состояние/),
    ).toBeInTheDocument()

    const link = screen.getByRole('link', { name: 'Открыть Доктора' })
    expect(link).toHaveAttribute('href', '/diagnostics')

    await user.click(screen.getByRole('button', { name: 'Перепроверить' }))
    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: healthKey })
      expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.status })
    })

    await user.click(link)
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/diagnostics')
    })
  })

  it('демон не отвечает: «Запустить демон» подаёт действие и показывает ход операции', async () => {
    const user = userEvent.setup()
    const daemonAction = vi
      .spyOn(api, 'daemonAction')
      .mockResolvedValue(DAEMON_OPERATION)
    const getOperation = vi
      .spyOn(api, 'getOperation')
      .mockResolvedValue(DAEMON_OPERATION)
    const { invalidate } = renderNotice('daemon_down')

    const start = await screen.findByRole('button', {
      name: 'Запустить демон',
    })
    await user.click(start)

    await waitFor(() => {
      expect(daemonAction).toHaveBeenCalledWith('start')
    })
    // Ход операции: заголовок, шаги контракта и итог
    expect(await screen.findByText('Демон sbx запущен')).toBeInTheDocument()
    expect(screen.getByText('Ожидание готовности демона')).toBeInTheDocument()
    // После успеха здоровье перечитывается — баннер исчезает
    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['diagnostics'] })
      expect(getOperation).toHaveBeenCalledWith('op-daemon-test')
    })
  })

  it('нет входа в Docker: объяснение и кнопка «Войти» ведёт на /login', async () => {
    const user = userEvent.setup()
    const { router } = renderNotice('no_auth')

    expect(await screen.findByText('Нет входа в Docker')).toBeInTheDocument()
    expect(screen.getByText(/Выполните вход в Docker/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Войти' }))
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/login')
    })
  })
})
