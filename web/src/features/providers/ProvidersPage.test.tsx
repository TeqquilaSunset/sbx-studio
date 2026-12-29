// Тесты экрана «Провайдеры»: карточки со всеми полями ProviderView
// (название, адрес, «на этой машине», наличие ключа, модель по умолчанию
// и число моделей, образы ссылками, сертификаты), действия «Изменить» и
// «Добавить ключ» с параметрами host/env, пустое состояние и создание.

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
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { ApiError, api } from '@/shared/api'
import type { DocumentEnvelope, ProviderView } from '@/shared/api/contracts'

import { ProvidersPage } from './ProvidersPage'

function provider(overrides: Partial<ProviderView> = {}): ProviderView {
  return {
    name: 'demo-cloud',
    title: 'Демо-облако',
    endpoint: 'https://api.demo-cloud.test/v1',
    local: false,
    secretEnv: 'DEMO_CLOUD_API_KEY',
    keyPresent: false,
    defaultModel: 'demo-fast',
    models: [
      {
        id: 'demo-large',
        title: 'Демо-большая',
        context: 262144,
        output: 32768,
      },
      {
        id: 'demo-fast',
        title: 'Демо-быстрая',
        context: 131072,
        output: 16384,
      },
    ],
    images: ['demo-provider-cert'],
    certificates: ['demo-ca'],
    ...overrides,
  }
}

function envelope(host: string, env: string): DocumentEnvelope {
  return {
    document: {
      schema: 1,
      title: 'Демо-облако',
      endpoint: 'https://api.demo-cloud.test/v1',
      auth: { secret: { host, env } },
    },
    hash: 'h1',
    modifiedAt: '2026-12-16T10:00:00.000Z',
  }
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <ProvidersPage />
      </QueryClientProvider>
    ),
  })
  const routes = [
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/environment/providers/new',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/environment/providers/$name',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/environment/keys',
      validateSearch: (
        search: Record<string, unknown>,
      ): { host?: string; env?: string } => ({
        ...(typeof search.host === 'string' ? { host: search.host } : {}),
        ...(typeof search.env === 'string' ? { env: search.env } : {}),
      }),
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/images',
      validateSearch: (search: Record<string, unknown>): { image?: string } =>
        typeof search.image === 'string' ? { image: search.image } : {},
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/library',
      component: () => null,
    }),
  ]
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return { client, router }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ProvidersPage', () => {
  it('показывает карточки с наличием ключа, моделями, образами и действиями', async () => {
    vi.spyOn(api, 'listProviders').mockResolvedValue([
      provider(),
      provider({
        name: 'demo-local',
        title: 'Демо-локальный',
        endpoint: 'http://localhost:11434/v1',
        local: true,
        secretEnv: null,
        keyPresent: false,
        defaultModel: null,
        models: [],
        images: [],
        certificates: [],
      }),
      provider({
        name: 'demo-unknown',
        title: 'Неизвестный ключ',
        secretEnv: 'UNKNOWN_KEY',
        keyPresent: null,
        defaultModel: null,
        models: [],
        images: [],
        certificates: [],
      }),
    ])
    vi.spyOn(api, 'readProvider').mockImplementation(async (name) => {
      if (name === 'demo-cloud') {
        return envelope('api.demo-cloud.test', 'DEMO_CLOUD_API_KEY')
      }
      return envelope('api.unknown.test', 'UNKNOWN_KEY')
    })
    renderPage()

    expect(
      await screen.findByRole('heading', { name: 'Провайдеры', level: 1 }),
    ).toBeInTheDocument()
    const create = await screen.findByRole('link', {
      name: /Создать провайдера/,
    })
    expect(create).toHaveAttribute('href', '/environment/providers/new')

    const cloud = await screen.findByRole('article', {
      name: 'Провайдер: Демо-облако',
    })
    expect(within(cloud).getByText('demo-cloud')).toBeInTheDocument()
    expect(cloud).toHaveAttribute('data-provider', 'demo-cloud')
    expect(cloud).toHaveTextContent('https://api.demo-cloud.test/v1')
    expect(cloud).toHaveTextContent('ключ не записан: DEMO_CLOUD_API_KEY')
    expect(cloud).toHaveTextContent('demo-fast')
    expect(cloud).toHaveTextContent('моделей: 2')
    expect(
      within(cloud).getByRole('link', { name: 'Образ demo-provider-cert' }),
    ).toHaveAttribute('href', '/images?image=demo-provider-cert')
    expect(cloud).toHaveTextContent('demo-ca')
    expect(cloud).not.toHaveTextContent('на этой машине')
    expect(
      within(cloud).getByRole('link', { name: /Изменить/ }),
    ).toHaveAttribute('href', '/environment/providers/demo-cloud')
    const addKey = within(cloud).getByRole('link', {
      name: /Добавить ключ/,
    })
    const keyUrl = new URL(addKey.getAttribute('href') ?? '', 'http://x')
    expect(keyUrl.pathname).toBe('/environment/keys')
    expect(keyUrl.searchParams.get('host')).toBe('api.demo-cloud.test')
    expect(keyUrl.searchParams.get('env')).toBe('DEMO_CLOUD_API_KEY')

    const local = screen.getByRole('article', {
      name: 'Провайдер: Демо-локальный',
    })
    expect(local).toHaveTextContent('на этой машине')
    expect(local).toHaveTextContent('ключ не требуется')
    expect(local).toHaveTextContent('не выбрана')
    expect(
      within(local).queryByRole('link', { name: /Добавить ключ/ }),
    ).not.toBeInTheDocument()
    expect(local).toHaveTextContent('не используются')

    const unknown = screen.getByRole('article', {
      name: 'Провайдер: Неизвестный ключ',
    })
    expect(unknown).toHaveTextContent('неизвестно без sbx: UNKNOWN_KEY')
  })

  it('пустое состояние предлагает создать первого провайдера', async () => {
    vi.spyOn(api, 'listProviders').mockResolvedValue([])
    renderPage()

    expect(await screen.findByText('Провайдеров пока нет')).toBeInTheDocument()
    expect(screen.getByText(/Создайте первого провайдера/)).toBeInTheDocument()
    const create = screen.getByRole('link', { name: /Создать провайдера/ })
    expect(create).toHaveAttribute('href', '/environment/providers/new')
  })

  it('ошибка чтения списка показывается карточкой с повтором', async () => {
    const user = userEvent.setup()
    const spy = vi.spyOn(api, 'listProviders').mockRejectedValue(
      new ApiError(409, {
        code: 'library.no_current',
        params: {},
        technical: 'no current library',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderPage()

    expect(
      await screen.findByText('Не удалось прочитать провайдеров'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: /Создать провайдера/ }),
    ).toHaveAttribute('href', '/environment/providers/new')
    const retry = screen.getByRole('button', { name: 'Повторить' })
    spy.mockResolvedValue([])
    await user.click(retry)
    expect(await screen.findByText('Провайдеров пока нет')).toBeInTheDocument()
  })

  it('показывает предупреждение о нечитаемых файлах библиотеки со ссылкой на «Библиотеку»', async () => {
    vi.spyOn(api, 'listProviders').mockResolvedValue([])
    const base = await api.currentLibrary()
    vi.spyOn(api, 'currentLibrary').mockResolvedValue({
      ...base,
      brokenCount: 2,
    })
    renderPage()

    expect(
      await screen.findByText('2 файла библиотеки не читаются'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Открыть «Библиотеку»' }),
    ).toHaveAttribute('href', '/library')
  })

  it('без нечитаемых файлов библиотеки предупреждения нет', async () => {
    vi.spyOn(api, 'listProviders').mockResolvedValue([])
    const base = await api.currentLibrary()
    vi.spyOn(api, 'currentLibrary').mockResolvedValue({
      ...base,
      brokenCount: 0,
    })
    renderPage()

    expect(await screen.findByText('Провайдеров пока нет')).toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'Открыть «Библиотеку»' }),
    ).not.toBeInTheDocument()
  })
})
