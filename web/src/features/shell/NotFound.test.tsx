// Тесты экрана «Страница не найдена» (P2-32): заголовок на языке
// интерфейса, путь, возврат на обзор; для скрытого в упрощённом режиме
// раздела — подсказка «Перейти в полный интерфейс».

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api } from '@/shared/api'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

import { PageNotFoundState } from './states'

function renderApp(path: string) {
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: [path] }),
  )
  render(<RouterProvider router={router} />)
  return router
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('Страница не найдена (P2-32)', () => {
  it('/no-such-page показывает заголовок на языке интерфейса, путь и возврат на обзор', async () => {
    const user = userEvent.setup()
    const router = renderApp('/no-such-page')

    expect(
      await screen.findByRole('heading', { name: 'Страница не найдена' }),
    ).toBeInTheDocument()
    expect(screen.getByText('/no-such-page')).toBeInTheDocument()
    expect(screen.queryByText('Not Found')).toBeNull()
    expect(
      screen.queryByRole('button', { name: 'Перейти в полный интерфейс' }),
    ).toBeNull()

    await user.click(screen.getByRole('button', { name: 'На обзор' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
  })

  it('в английском интерфейсе — английский заголовок', async () => {
    const base = await api.getSettings()
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      ...base,
      language: 'en',
    })
    await i18n.changeLanguage('en')
    renderApp('/no-such-page')

    expect(
      await screen.findByRole('heading', { name: 'Page not found' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Go to overview' }),
    ).toBeInTheDocument()
  })

  it('скрытый в упрощённом режиме адрес подсказывает перейти в полный интерфейс', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      ...(await api.getSettings()),
      simpleInterface: true,
    })
    const patch = vi.spyOn(api, 'patchSettings')
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const rootRoute = createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <PageNotFoundState />
        </QueryClientProvider>
      ),
    })
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ['/images/ghost'] }),
    })
    render(<RouterProvider router={router} />)

    expect(
      await screen.findByText(
        'Этот адрес относится к разделу, который скрыт в упрощённом режиме.',
      ),
    ).toBeInTheDocument()
    await user.click(
      screen.getByRole('button', { name: 'Перейти в полный интерфейс' }),
    )
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith({ simpleInterface: false }),
    )
  })
})
