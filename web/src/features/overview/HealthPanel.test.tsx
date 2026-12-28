// Тесты панели здоровья на обзоре (SC-01, FR-DASH-01, T-3.12.26): сводка без
// повторов демона и входа, ссылка на все проверки в «Докторе» вместо свёртки,
// одно предложение в строке проблемы; действие проверки ведёт на экран-приёмник
// вместе с якорем раздела — «Освободить место» открывает блок места на «Докторе»
// (12.9), а не просто верх экрана.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { api } from '@/shared/api'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

import { HealthPanel } from './HealthPanel'

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({ component: () => <Outlet /> })
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => (
      <QueryClientProvider client={client}>
        <HealthPanel />
      </QueryClientProvider>
    ),
  })
  const diagnosticsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/diagnostics',
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, diagnosticsRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return router
}

afterEach(() => {
  vi.restoreAllMocks()
  resetMockSettings()
})

describe('HealthPanel', () => {
  it('сводка: версия, виртуализация, политика, телеметрия и место — без демона и входа', async () => {
    const base = await api.getHealth()
    vi.spyOn(api, 'getHealth').mockResolvedValue({
      ...base,
      checks: base.checks.map((check) =>
        check.id === 'approvals'
          ? {
              ...check,
              status: 'ok',
              detail: { code: 'health.detail.approvals_none' },
              problem: null,
              action: null,
            }
          : check,
      ),
    })
    renderPanel()

    const summary = await screen.findByTestId('health-summary')
    expect(summary).toHaveTextContent('sbx 0.56.0')
    expect(summary).toHaveTextContent('виртуализация есть')
    expect(summary).toHaveTextContent('политика deny-all')
    expect(summary).toHaveTextContent('телеметрия отключена')
    expect(summary).toHaveTextContent(/свободно 200\sГБ/)
    expect(summary).not.toHaveTextContent('демон работает')
    expect(summary).not.toHaveTextContent('демон не работает')
    expect(summary).not.toHaveTextContent('авторизовано')
    expect(summary).not.toHaveTextContent('вход не выполнен')
  })

  it('свёртки «Все проверки» нет, есть ссылка на все проверки в «Докторе»', async () => {
    vi.spyOn(api, 'getHealth').mockResolvedValue(await api.getHealth())
    renderPanel()

    expect(await screen.findByTestId('health-summary')).toBeInTheDocument()
    expect(screen.queryByTestId('health-details')).not.toBeInTheDocument()
    expect(screen.queryByText('Все проверки')).not.toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Все проверки — в «Докторе»' }),
    ).toHaveAttribute('href', '/diagnostics')
  })

  it('строка проблемы показывает одно предложение: текст проблемы, а не подробность', async () => {
    const base = await api.getHealth()
    vi.spyOn(api, 'getHealth').mockResolvedValue({
      ...base,
      checks: base.checks.map((check) =>
        check.id === 'approvals'
          ? {
              ...check,
              status: 'warn',
              detail: {
                code: 'health.detail.approvals_pending',
                params: { count: 2 },
              },
              problem: {
                code: 'health.problem.approvals',
                params: { count: 2 },
              },
              action: { code: 'health.action.open_approvals', params: {} },
            }
          : check,
      ),
    })
    renderPanel()

    const problems = await screen.findByTestId('health-problems')
    const row = problems.querySelector<HTMLElement>(
      '[data-check-id="approvals"]',
    )
    if (!row) throw new Error('no approvals row')
    expect(
      within(row).getByText('Входящие разрешения ожидают решения: 2'),
    ).toBeInTheDocument()
    expect(within(row).queryByText('ожидают: 2')).not.toBeInTheDocument()
  })

  it('упрощённый режим: без политики и телеметрии, скрытые строки — со счётчиком и переходом в полный интерфейс', async () => {
    const user = userEvent.setup()
    const base = await api.getHealth()
    vi.spyOn(api, 'getHealth').mockResolvedValue({
      ...base,
      checks: base.checks.map((check) =>
        check.id === 'disk'
          ? {
              ...check,
              status: 'warn',
              action: { code: 'health.action.free_space', params: {} },
            }
          : check,
      ),
    })
    await api.patchSettings({ simpleInterface: true })
    const patch = vi.spyOn(api, 'patchSettings')
    renderPanel()

    // Скрытая строка — со счётчиком и переходом в полный интерфейс
    const hidden = await screen.findByTestId('health-hidden-in-simple')
    expect(hidden).toHaveTextContent('Ещё в скрытых разделах: 1 проблема')

    const summary = await screen.findByTestId('health-summary')
    expect(summary).toHaveTextContent('sbx 0.56.0')
    expect(summary).toHaveTextContent('виртуализация есть')
    expect(summary).toHaveTextContent(/свободно 200\sГБ/)
    expect(summary).not.toHaveTextContent('политика')
    expect(summary).not.toHaveTextContent('телеметрия')

    // Строка с действием в видимый раздел остаётся, скрытая в /network — нет
    const problems = await screen.findByTestId('health-problems')
    expect(within(problems).getAllByRole('listitem')).toHaveLength(1)
    expect(
      within(problems).getByRole('button', { name: 'Освободить место' }),
    ).toBeInTheDocument()
    expect(problems.querySelector('[data-check-id="approvals"]')).toBeNull()
    expect(
      screen.queryByText('Входящие разрешения ожидают решения: 1'),
    ).not.toBeInTheDocument()

    await user.click(
      within(hidden).getByRole('button', {
        name: 'Перейти в полный интерфейс',
      }),
    )
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith({ simpleInterface: false }),
    )
  })

  it('«Освободить место» ведёт на «Доктор» с якорем блока места', async () => {
    const user = userEvent.setup()
    const base = await api.getHealth()
    vi.spyOn(api, 'getHealth').mockResolvedValue({
      ...base,
      checks: base.checks.map((check) =>
        check.id === 'disk'
          ? {
              ...check,
              status: 'warn',
              action: { code: 'health.action.free_space', params: {} },
            }
          : check,
      ),
    })
    const router = renderPanel()

    const action = await screen.findByRole('button', {
      name: 'Освободить место',
    })
    expect(
      screen.getAllByRole('button', { name: 'Освободить место' }),
    ).toHaveLength(1)
    await user.click(action)
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/diagnostics'),
    )
    expect(router.state.location.hash).toBe('disk')
  })

  it('сбой обновления проверки показывает карточку с причиной', async () => {
    const user = userEvent.setup()
    const base = await api.getHealth()
    vi.spyOn(api, 'getHealth').mockResolvedValue({
      ...base,
      checks: base.checks.map((check) =>
        check.id === 'disk'
          ? {
              ...check,
              status: 'warn',
              action: { code: 'health.action.recheck', params: {} },
            }
          : check,
      ),
    })
    vi.spyOn(api, 'refreshHealth').mockRejectedValue(new Error('network down'))
    renderPanel()

    await user.click(await screen.findByRole('button', { name: 'Проверить' }))

    expect(await screen.findByText('Проверка не выполнена')).toBeInTheDocument()
    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
  })
})
