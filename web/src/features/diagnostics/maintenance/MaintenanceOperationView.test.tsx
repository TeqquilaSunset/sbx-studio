// Ход операции обслуживания (T-3.6.5…8; СИСТ-3): ошибка подачи показывается
// карточкой и тогда, когда сбой — не ответ API.

import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import { describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'

import { MaintenanceOperationView } from './MaintenanceOperationView'

vi.mock('./use-maintenance', async (importOriginal) => {
  const original = await importOriginal<typeof import('./use-maintenance')>()
  return {
    ...original,
    useMaintenanceOperation: () => ({ data: undefined }),
    useRefreshAfterMaintenanceOperation: () => undefined,
  }
})

/** Соседняя метка появляется вместе с представлением — по ней ждём отрисовку */
async function renderView(submitError?: unknown) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <span>rendered</span>
        <MaintenanceOperationView
          operationId={null}
          action="reset"
          submitError={submitError}
        />
      </>
    ),
  })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  await screen.findByText('rendered')
}

describe('MaintenanceOperationView', () => {
  it('ошибка подачи не из API показывается карточкой с общей причиной', async () => {
    await renderView(new TypeError('Failed to fetch'))
    expect(screen.getByText('Сбросить sbx не удалось')).toBeInTheDocument()
    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
  })

  it('без операции и без ошибки ничего не рисывает', async () => {
    await renderView()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText('Сбросить sbx не удалось')).toBeNull()
  })
})
