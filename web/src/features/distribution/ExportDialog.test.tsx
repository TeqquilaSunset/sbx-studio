// Тесты упаковки кита в zip из диалога экспорта (T-3.5.3, FR-DST-06):
// действие рядом с экспортом тара, уведомление с путём и суммой, карточка
// render.not_rendered с переходом к сборке образа.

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
import { i18n } from '@/app/i18n'
import { ApiError, api } from '@/shared/api'
import type {
  KitZipView,
  SystemStatus,
  TemplateView,
} from '@/shared/api/contracts'

import { TarsSection } from './TarsSection'

function status(demo: boolean): SystemStatus {
  return {
    version: '0.1.0',
    demo,
    pid: 1,
    port: 52341,
    startedAt: '2026-12-16T10:00:00.000Z',
    sbx: {
      clientVersion: 'v0.56.0',
      serverVersion: 'v0.56.0',
      daemonState: 'running',
    },
    warning: null,
    devOrigin: null,
  }
}

const TEMPLATE: TemplateView = {
  reference: 'docker.io/library/dotnet10:1.0.0',
  repository: 'docker.io/library/dotnet10',
  tag: '1.0.0',
  digest: 'sha256:dotnet',
  size: 1024,
  flavor: null,
  createdAt: '2026-12-16T09:00:00.000Z',
  images: ['dotnet10'],
  sandboxes: [],
}

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <TarsSection />
      </QueryClientProvider>
    ),
  })
  const imagesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/images',
    component: () => null,
  })
  const imageBuildRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/images/$imageId/build',
    component: () => null,
  })
  const operationRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/operations/$id',
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      imagesRoute,
      imageBuildRoute,
      operationRoute,
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
}

async function openExportDialog(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByText('Таров пока нет')
  await user.click(screen.getByRole('button', { name: 'Экспортировать тар' }))
  const dialog = await screen.findByRole('dialog', {
    name: 'Экспорт образа в тар',
  })
  const radio = await within(dialog).findByRole('radio', { name: /dotnet10/ })
  await user.click(radio)
  return dialog
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('Упаковка кита в zip (T-3.5.3)', () => {
  it('упаковывает кит выбранного образа и показывает путь и сумму', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([])
    vi.spyOn(api, 'listTemplates').mockResolvedValue([TEMPLATE])
    vi.spyOn(api, 'listImages').mockResolvedValue([
      {
        id: 'dotnet10',
        title: '.NET 10',
        hash: 'h1',
        modifiedAt: '2026-12-16T10:00:00.000Z',
      },
    ])
    const zip: KitZipView = {
      name: 'dotnet10-1.0.0-kit.zip',
      path: 'C:/lib/.studio/dist/dotnet10-1.0.0-kit.zip',
      size: 4096,
      sha256: 'b'.repeat(64),
      createdAt: '2026-12-16T10:00:00.000Z',
      image: 'dotnet10',
      version: '1.0.0',
      files: ['kit.yaml', 'Dockerfile'],
    }
    const zipKit = vi.spyOn(api, 'zipKit').mockResolvedValue(zip)
    renderSection()

    const dialog = await openExportDialog(user)
    const button = within(dialog).getByRole('button', {
      name: 'Упаковать кит в zip',
    })
    expect(button).toBeEnabled()
    await user.click(button)

    await waitFor(() => expect(zipKit).toHaveBeenCalledWith('dotnet10'))
    expect(
      await within(dialog).findByText(
        'Кит упакован в zip: dotnet10-1.0.0-kit.zip',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Путь: C:/lib/.studio/dist/dotnet10-1.0.0-kit.zip',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(`Сумма sha256: ${'b'.repeat(64)}`),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('dialog', { name: 'Экспорт образа в тар' }),
    ).toBeInTheDocument()
  })

  it('render.not_rendered — карточка с действием на сборку', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([])
    vi.spyOn(api, 'listTemplates').mockResolvedValue([TEMPLATE])
    vi.spyOn(api, 'listImages').mockResolvedValue([
      {
        id: 'dotnet10',
        title: '.NET 10',
        hash: 'h1',
        modifiedAt: '2026-12-16T10:00:00.000Z',
      },
    ])
    vi.spyOn(api, 'zipKit').mockRejectedValue(
      new ApiError(409, {
        code: 'render.not_rendered',
        params: { name: 'dotnet10' },
        technical: 'no render manifest',
        details: [],
        hints: ['render.hint.render_first'],
        output: '',
      }),
    )
    renderSection()

    const dialog = await openExportDialog(user)
    await user.click(
      within(dialog).getByRole('button', { name: 'Упаковать кит в zip' }),
    )

    expect(
      await within(dialog).findByText('Упаковать кит в zip не удалось'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Для dotnet10 рендера ещё не было'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Запустите «Предпросмотр рендера» на вкладке «Проверки» и повторите',
      ),
    ).toBeInTheDocument()
    const goToBuild = within(dialog).getByRole('link', {
      name: 'Перейти к сборке',
    })
    expect(goToBuild).toHaveAttribute('href', '/images/dotnet10/build')
  })
})
