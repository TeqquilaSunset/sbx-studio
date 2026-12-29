// Ход операции действия над демоном (T-3.6.1, FR-DIA-07; СИСТ-3): ошибка
// подачи показывается карточкой и тогда, когда сбой — не ответ API.

import { render, screen } from '@testing-library/react'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import { describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { ApiError } from '@/shared/api'

import { DaemonOperationView } from './DaemonOperationView'

vi.mock('./use-daemon', () => ({
  useDaemonOperation: () => ({ data: undefined }),
  useRefreshAfterDaemonOperation: () => undefined,
}))

/** Соседняя метка появляется вместе с представлением — по ней ждём отрисовку */
async function renderView(submitError?: unknown) {
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <span>rendered</span>
        <DaemonOperationView
          operationId={null}
          action="restart"
          submitError={submitError}
        />
      </>
    ),
  })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  await screen.findByText('rendered')
}

describe('DaemonOperationView', () => {
  it('ошибка подачи не из API показывается карточкой с общей причиной', async () => {
    await renderView(new TypeError('Failed to fetch'))
    expect(screen.getByText('Демон sbx не перезапущен')).toBeInTheDocument()
    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
  })

  it('ошибка подачи из API показывается карточкой с переводом кода', async () => {
    await renderView(
      new ApiError(500, {
        code: 'daemon.restart_failed',
        params: { exitCode: 1 },
        technical: 'exit code 1',
        details: [],
        hints: [],
        output: '',
      }),
    )
    expect(screen.getByText('Демон sbx не перезапущен')).toBeInTheDocument()
    expect(
      screen.getByText(/Перезапустить демона sbx не удалось/),
    ).toBeInTheDocument()
  })

  it('без операции и без ошибки ничего не рисует', async () => {
    await renderView()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText('Демон sbx не перезапущен')).toBeNull()
  })
})
