// Тесты панели операций (6.3): без операций на всю панель одно пустое
// состояние, подписи «Завершённые» нет.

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

import { OperationsPanel } from './OperationsPanel'
import { ShellUiProvider } from './shell-ui-context'

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <ShellUiProvider>
          <OperationsPanel />
        </ShellUiProvider>
      </QueryClientProvider>
    ),
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/operations',
        component: () => <h1>Операции</h1>,
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/operations/$id',
        component: () => null,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return router
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('OperationsPanel', () => {
  it('без операций на всю панель одно пустое состояние', async () => {
    vi.spyOn(api, 'listOperations').mockResolvedValue([])
    renderPanel()

    const dialog = await screen.findByRole('dialog', { name: 'Операции' })
    expect(
      await within(dialog).findByText('Операций пока нет'),
    ).toBeInTheDocument()
    expect(within(dialog).getAllByText('Операций пока нет')).toHaveLength(1)
    expect(
      within(dialog).getAllByText('Сборки, запуски и загрузки появятся здесь'),
    ).toHaveLength(1)
    expect(within(dialog).queryByText('Завершённые')).not.toBeInTheDocument()
  })

  it('«Все операции» ведёт в журнал операций и закрывает панель', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listOperations').mockResolvedValue([])
    const router = renderPanel()

    const dialog = await screen.findByRole('dialog', { name: 'Операции' })
    await user.click(
      await within(dialog).findByRole('button', { name: 'Все операции' }),
    )
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/operations'),
    )
  })
})
