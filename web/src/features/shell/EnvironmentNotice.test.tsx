// Тесты объяснения ограниченного окружения (T-2.1.15, FR-GEN-10,
// NFR-REL-04): заголовок, пояснение и действие для трёх состояний —
// нет sbx, демон не отвечает, нет входа в Docker.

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
import { queryKeys } from '@/shared/api'
import { healthKey } from '@/features/diagnostics/use-health'

import {
  EnvironmentNotice,
  type EnvironmentNoticeKind,
} from './EnvironmentNotice'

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
