// Тесты панели здоровья на обзоре (SC-01, FR-DASH-01): действие проверки
// ведёт на экран-приёмник вместе с якорем раздела — «Освободить место»
// открывает блок места на «Докторе» (12.9), а не просто верх экрана.

import { render, screen, waitFor } from '@testing-library/react'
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

    // Строка не в норме и полный список — действие в обоих
    const actions = await screen.findAllByRole('button', {
      name: 'Освободить место',
    })
    expect(actions).toHaveLength(2)
    await user.click(actions[0] as HTMLElement)
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/diagnostics'),
    )
    expect(router.state.location.hash).toBe('disk')
  })
})
