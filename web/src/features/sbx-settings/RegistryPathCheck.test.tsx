// Тесты проверки пути к реестру (FR-SET-04): кнопка запускает пробу и
// показывает итог по статусу с httpStatus и elapsedMs; у проблемного статуса
// есть ссылка «Открыть диагностику»; в демо-режиме кнопка скрыта с пояснением.

import { render, screen } from '@testing-library/react'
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
import { i18n } from '@/app/i18n'
import { api } from '@/shared/api'
import type { SystemStatus } from '@/shared/api/contracts'
import type { RegistryPath } from '@/shared/api/domains/sbx-settings'

import { RegistryPathCheck } from './RegistryPathCheck'

const STATUS: SystemStatus = {
  version: '0.1.0',
  demo: false,
  pid: 4242,
  port: 52341,
  startedAt: '2026-12-19T09:00:00.000Z',
  sbx: null,
  warning: null,
  devOrigin: null,
}

function result(overrides: Partial<RegistryPath> = {}): RegistryPath {
  return {
    checkedAt: '2026-12-19T10:00:01.000Z',
    status: 'healthy',
    httpStatus: 401,
    elapsedMs: 87,
    url: 'https://registry.example.com/v2/',
    ...overrides,
  }
}

function renderCheck() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => <RegistryPathCheck />,
  })
  const doctorRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/diagnostics',
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([doctorRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  vi.restoreAllMocks()
})

describe('RegistryPathCheck (FR-SET-04)', () => {
  it('здоровый путь: реестр ответил 401, время проверки', async () => {
    const user = userEvent.setup()
    const check = vi.spyOn(api, 'checkRegistryPath').mockResolvedValue(result())
    vi.spyOn(api, 'systemStatus').mockResolvedValue(STATUS)

    renderCheck()
    await user.click(
      await screen.findByRole('button', { name: 'Проверить путь к реестру' }),
    )

    expect(check).toHaveBeenCalledTimes(1)
    expect(
      await screen.findByText('Путь здоров: реестр ответил 401'),
    ).toBeInTheDocument()
    expect(screen.getByText('Код ответа: 401')).toBeInTheDocument()
    expect(screen.getByText(/Время проверки: 87 мс/)).toBeInTheDocument()
    expect(
      screen.getByText(
        'Проверка сетевого пути до реестра образов без авторизации.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.queryByText(/приложение обращается к реестру без авторизации/),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText(/Проба выполняется только по кнопке/),
    ).not.toBeInTheDocument()
    // У здорового пути ссылки на диагностику нет
    expect(
      screen.queryByRole('link', { name: 'Открыть диагностику' }),
    ).toBeNull()
  })

  it('проблемный путь: подпись статуса и ссылка на диагностику', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'checkRegistryPath').mockResolvedValue(
      result({ status: 'network', httpStatus: null }),
    )
    vi.spyOn(api, 'systemStatus').mockResolvedValue(STATUS)

    renderCheck()
    await user.click(
      await screen.findByRole('button', { name: 'Проверить путь к реестру' }),
    )

    expect(await screen.findByText('Сеть не отвечает')).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Открыть диагностику' }),
    ).toHaveAttribute('href', '/diagnostics')
  })

  it('неизвестный статус — запасная подпись с кодом', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'checkRegistryPath').mockResolvedValue(
      result({ status: 'unexpected' }),
    )
    vi.spyOn(api, 'systemStatus').mockResolvedValue(STATUS)

    renderCheck()
    await user.click(
      await screen.findByRole('button', { name: 'Проверить путь к реестру' }),
    )
    expect(
      await screen.findByText('Неожиданный ответ реестра'),
    ).toBeInTheDocument()
  })

  it('демо-режим: кнопки нет, пояснение о сетевых пробах', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue({ ...STATUS, demo: true })
    const check = vi.spyOn(api, 'checkRegistryPath')

    renderCheck()
    expect(
      await screen.findByText(/В демо-режиме сетевые пробы не выполняются/),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Проверить путь к реестру' }),
    ).toBeNull()
    expect(check).not.toHaveBeenCalled()
  })
})
