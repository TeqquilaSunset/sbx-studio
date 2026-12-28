// Интеграция редактора образа с хранилищами (T-3.1.12): блок «Публикации»
// и кнопка «Опубликовать в хранилище…» открывают диалог с предпросмотром.

import { render, screen, within } from '@testing-library/react'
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
import { i18n } from '@/app/i18n'
import { api } from '@/shared/api'
import type {
  PublicationView,
  StorePublishPreview,
  StoreSummary,
  SystemStatus,
} from '@/shared/api/contracts'
import { resetMockLibrary } from '@/shared/api/mock/world'

import { ImageEditor } from './ImageEditor'

const NEXUS: StoreSummary = {
  id: 'corp-nexus',
  title: 'Корпоративный Nexus',
  kind: 'oci',
  endpoint: 'nexus.corp.local:8443',
  namespace: 'sbx',
  pathPrefix: null,
  auth: { method: 'credentials', username: 'sbx-deploy' },
  baseHash: 'h-nexus',
  ca: null,
  file: null,
  publicationCount: 3,
  credentialPresent: true,
}

const PUBLICATION: PublicationView = {
  store: 'corp-nexus',
  storeTitle: 'Корпоративный Nexus',
  image: 'dotnet10',
  version: '1.0.0',
  title: '.NET 10 SDK + OpenCode',
  reference: 'nexus.corp.local:8443/sbx/dotnet10:1.0.0',
  digest: `sha256:${'9f2c4b1e7a6d'.padEnd(64, '0')}`,
  size: 1610612736,
  publishedAt: '2026-12-13T08:07:42.000Z',
  stale: true,
}

const PREVIEW: StorePublishPreview = {
  store: 'corp-nexus',
  storeTitle: 'Корпоративный Nexus',
  image: 'dotnet10',
  version: '1.0.0',
  title: '.NET 10 SDK + OpenCode',
  anonymous: false,
  passport: {
    schema: 1,
    image: 'dotnet10',
    version: '1.0.0',
    title: '.NET 10 SDK + OpenCode',
    agentKind: 'opencode',
    agentRelease: '2.5.0',
    serverPort: 4096,
    networkAllow: ['api.nuget.org'],
    env: ['DOTNET_CLI_TELEMETRY_OPTOUT'],
    provider: 'zai',
    certificates: [],
    sbxVersion: 'v0.56.0',
    librarySchema: 1,
    createdAt: '2026-12-16T09:30:00.000Z',
    size: 1539819044,
    sha256: `sha256:${'0b8efc4b0495'.padEnd(64, '0')}`,
  },
}

const STATUS: SystemStatus = {
  version: '0.1.0',
  demo: false,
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
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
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
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/distribution/stores',
        component: () => null,
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/operations/$id',
        component: () => null,
      }),
    ]),
    history: createMemoryHistory({
      initialEntries: ['/images?image=dotnet10'],
    }),
  })
  render(<RouterProvider router={router} />)
}

beforeEach(() => {
  resetMockLibrary()
})

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('ImageEditor — хранилища и публикации', () => {
  it('показывает блок публикаций с отметкой устаревшей и открывает диалог публикации', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listImageStates').mockResolvedValue([])
    vi.spyOn(api, 'publications').mockResolvedValue([PUBLICATION])
    vi.spyOn(api, 'systemStatus').mockResolvedValue(STATUS)
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'publishPreview').mockResolvedValue(PREVIEW)
    renderEditor()

    const title = await screen.findByLabelText(/^Название/)
    expect(title).toHaveValue('.NET 10 SDK + OpenCode')

    // Публикации — на вкладке «Шаблон и тар»: форму над вкладками не отодвигают
    expect(screen.queryByTestId('publications-block')).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Шаблон и тар' }))
    const block = await screen.findByTestId('publications-block')
    expect(within(block).getByText('Публикации')).toBeInTheDocument()
    expect(
      within(block).getByText('Опубликованная версия устарела'),
    ).toBeInTheDocument()
    expect(within(block).getByText('Корпоративный Nexus')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Ещё' }))
    await user.click(
      screen.getByRole('menuitem', { name: 'Опубликовать в хранилище…' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Опубликовать в хранилище',
    })
    expect(
      await within(dialog).findByText('Состав паспорта'),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('opencode 2.5.0')).toBeInTheDocument()
    expect(within(dialog).getByText('1: api.nuget.org')).toBeInTheDocument()
  })
})
