// Тесты сборки в редакторе образа (FR-GEN-12, T-3.12.18/19): при версии sbx
// вне проверенного диапазона кнопка «Собрать» в полосе действий недоступна,
// в проверенном диапазоне — открывает предпроверку; на вкладке «Проверки»
// кнопок сборки нет.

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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { api } from '@/shared/api'
import type { EnvironmentHealth } from '@/shared/api/domains/diagnostics'
import { resetMockLibrary } from '@/shared/api/mock/world'
import { __resetDraftStorageForTests } from '@/shared/lib/draft-store'

import { ImageEditor } from './ImageEditor'

function healthWith(verified: boolean): EnvironmentHealth {
  return {
    checkedAt: '2026-12-16T10:00:00.000Z',
    cached: false,
    sbx: {
      found: true,
      path: 'C:/tools/sbx.exe',
      clientVersion: verified ? 'v0.56.0' : 'v0.1.0',
      daemonState: 'running',
      daemonVersion: 'v0.56.0',
      verified,
      verifiedRange: '0.55.2-0.56.0',
    },
    checks: [],
    summary: { ok: 0, warn: 0, fail: 0, unknown: 0, skipped: 0 },
  }
}

function renderEditor() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <ImageEditor id="dotnet10" onBack={() => {}} />
      </QueryClientProvider>
    ),
  })
  const imagesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/images',
    validateSearch: (
      search: Record<string, unknown>,
    ): { image?: string; build?: string; tab?: string } => {
      const result: { image?: string; build?: string; tab?: string } = {}
      if (typeof search.image === 'string' && search.image !== '') {
        result.image = search.image
      }
      if (typeof search.build === 'string' && search.build !== '') {
        result.build = search.build
      }
      if (typeof search.tab === 'string' && search.tab !== '') {
        result.tab = search.tab
      }
      return result
    },
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([imagesRoute]),
    history: createMemoryHistory({
      initialEntries: ['/images?image=dotnet10'],
    }),
  })
  render(<RouterProvider router={router} />)
}

function actionBar() {
  return screen.getByTestId('form-action-bar')
}

function buildButton() {
  return within(actionBar()).getByRole('button', { name: 'Собрать' })
}

beforeEach(() => {
  __resetDraftStorageForTests()
  window.sessionStorage.clear()
  resetMockLibrary()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('кнопки сборки в редакторе образа', () => {
  it('в проверенном диапазоне «Собрать» открывает предпроверку, на «Проверках» кнопок сборки нет', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getHealth').mockResolvedValue(healthWith(true))
    renderEditor()
    expect(await screen.findByLabelText(/^Название/)).toBeInTheDocument()
    await waitFor(() => expect(buildButton()).toBeEnabled())
    await user.click(buildButton())

    expect(
      await screen.findByRole('dialog', { name: 'Проверка перед сборкой' }),
    ).toBeInTheDocument()
    await user.keyboard('{Escape}')

    await user.click(screen.getByRole('tab', { name: /Проверки/ }))
    expect(
      await screen.findByRole('button', { name: 'Проверить' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Предпросмотр рендера' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Повторить проверки без сборки' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Проверить перед сборкой' }),
    ).not.toBeInTheDocument()
  })

  it('вне проверенного диапазона кнопка «Собрать» недоступна и диалог не открывается', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getHealth').mockResolvedValue(healthWith(false))
    renderEditor()
    await screen.findByLabelText(/^Название/)

    await waitFor(() => expect(buildButton()).toBeDisabled())
    await user.click(buildButton())
    expect(
      screen.queryByRole('dialog', { name: 'Проверка перед сборкой' }),
    ).not.toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: /Проверки/ }))
    expect(
      await screen.findByRole('button', {
        name: 'Повторить проверки без сборки',
      }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Проверить перед сборкой' }),
    ).not.toBeInTheDocument()
  })
})
