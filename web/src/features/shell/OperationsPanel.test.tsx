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

  it('проваленная операция: переведённая причина и действия «Открыть» и «Повторить»', async () => {
    vi.spyOn(api, 'listOperations').mockResolvedValue([
      {
        id: 'op-fail',
        type: 'image.validate',
        status: 'failed',
        title: { code: 'op.image.validate', params: { name: 'alpine:0.3' } },
        object: 'alpine:0.3',
        params: { name: 'alpine:0.3' },
        queueClass: 'build',
        createdAt: '2026-12-14T09:00:00.000Z',
        startedAt: '2026-12-14T09:00:01.000Z',
        finishedAt: '2026-12-14T09:00:20.000Z',
        steps: [],
        progress: null,
        cancellable: false,
        logSize: 0,
        logLines: 0,
        error: {
          code: 'render.kit_invalid',
          params: { name: 'alpine-tools:0.3' },
          technical: 'own kit check found 1 issue(s)',
          details: [],
          hints: [],
          output: '',
        },
      },
    ])
    renderPanel()

    const dialog = await screen.findByRole('dialog', { name: 'Операции' })
    expect(
      await within(dialog).findByText(
        'Проверка кита alpine-tools:0.3 нашла проблемы',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Открыть' }),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Повторить' }),
    ).toBeInTheDocument()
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
