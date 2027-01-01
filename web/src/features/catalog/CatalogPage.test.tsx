// Тесты экрана SC-34 «Каталог готовых образов» и меню «Ещё»
// (T-3.14.5, T-3.14.9, FR-REG-15, FR-REG-17): строки двух хранилищ, поиск и
// сортировка в адресе, состояния строк, запуск одной операцией, меню «Ещё»,
// удаление локального шаблона, доверие один раз на хранилище за сеанс,
// оповещения полосой, ошибка одного хранилища и пустое состояние.

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  Outlet,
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
import { ApiError, api, wireEvents } from '@/shared/api'
import { BridgeContext } from '@/shared/api/bridge-context'
import type {
  AlertsView,
  CatalogItem,
  DocumentEnvelope,
  DocumentSummary,
  EnvironmentHealth,
  ErrorBody,
  LoginSessionInfo,
  Operation,
  OperationStep,
  ProfileList,
  ProfileView,
  SandboxSummary,
  StoreCatalog,
  StoreDocument,
  StoreReleasePassport,
  StoreSummary,
  StoreUseResult,
  TemplateView,
} from '@/shared/api/contracts'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

import { CatalogPage } from './CatalogPage'
import { catalogSearchSchema } from './model'
import { __resetCatalogTrustForTests, trustStore } from './trust'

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

const NEXUS_DOCUMENT: StoreDocument = {
  schema: 1,
  title: 'Корпоративный Nexus',
  kind: 'oci',
  endpoint: 'nexus.corp.local:8443',
  namespace: 'sbx',
  auth: { method: 'credentials', username: 'sbx-deploy' },
}

const BACKUP: StoreSummary = {
  id: 'backup-tars',
  title: 'Резервные тары',
  kind: 'file',
  endpoint: 'https://nexus.corp.local',
  namespace: 'sbx',
  pathPrefix: null,
  auth: { method: 'anonymous' },
  baseHash: 'h-backup',
  ca: null,
  file: { type: 'nexus-raw', repository: 'sbx-images' },
  publicationCount: 6,
  credentialPresent: false,
}

function catalogItem(overrides: Partial<CatalogItem> = {}): CatalogItem {
  return {
    image: 'dotnet10',
    version: '1.0.0',
    title: '.NET 10 SDK + OpenCode',
    size: 1539819044,
    createdAt: '2026-12-13T08:07:42.000Z',
    digest: `sha256:${'9f2c4b1e7a6d'.padEnd(64, '0')}`,
    reference: 'nexus.corp.local:8443/sbx/dotnet10:1.0.0',
    present: false,
    published: false,
    ...overrides,
  }
}

const DOTNET_10 = catalogItem({ present: true })
const OPENCODE = catalogItem({
  image: 'opencode',
  version: '0.1.0',
  title: 'OpenCode',
  size: 1263287772,
  createdAt: '2026-12-11T09:58:04.000Z',
  digest: `sha256:${'d46e8e3bb2b0'.padEnd(64, '0')}`,
  reference: 'nexus.corp.local:8443/sbx/opencode:0.1.0',
})
const LEGACY = catalogItem({
  image: 'legacy',
  version: '0.9.9',
  title: 'Устаревший образ',
  size: 987654321,
  createdAt: '2026-12-01T07:00:00.000Z',
  digest: `sha256:${'1f2a9c0b7d44'.padEnd(64, '0')}`,
  reference: 'https://nexus.corp.local/sbx-images/sbx/legacy/0.9.9.tar',
})

function catalog(store: string, items: CatalogItem[]): StoreCatalog {
  return {
    store,
    checkedAt: '2026-12-16T10:00:00.000Z',
    items,
  }
}

function template(
  reference: string,
  images: string[],
  tag: string,
): TemplateView {
  const [repository] = reference.split(':')
  return {
    reference,
    repository: repository ?? reference,
    tag,
    digest: `sha256:${reference}`,
    size: 100,
    flavor: null,
    createdAt: '2026-12-16T09:00:00.000Z',
    images,
    sandboxes: [],
  }
}

function profileView(
  id: string,
  image: string,
  imageVersion: string | null,
  sandbox: ProfileView['sandbox'] = null,
  title = `Профиль ${id}`,
): ProfileView {
  return {
    profile: {
      schema: 1,
      id,
      title,
      image,
      imageVersion,
      autostart: false,
    },
    sandbox,
    address: null,
  }
}

function sandbox(name: string, status = 'running'): SandboxSummary {
  return {
    name,
    id: `sbx-${name}`,
    agent: 'opencode',
    status,
    lastUsedAt: '2026-12-16T10:00:00.000Z',
    mounts: [],
    workspaces: [],
    createdAt: '2026-12-16T09:00:00.000Z',
    detached: false,
    cpus: null,
    memory: null,
    memoryMib: null,
  }
}

function releasePassport(
  storeId: string,
  storeTitle: string,
  image: string,
  version: string,
): StoreReleasePassport {
  return {
    store: storeId,
    storeTitle,
    reference: `${storeId}/${image}:${version}`,
    digest: `sha256:${'a'.repeat(64)}`,
    passport: {
      schema: 1,
      image,
      version,
      title: image,
      agentKind: 'opencode',
      agentRelease: null,
      serverPort: 4096,
      networkAllow: [],
      env: [],
      provider: null,
      certificates: [],
      sbxVersion: 'v0.56.0',
      librarySchema: 1,
      createdAt: null,
      size: null,
      sha256: null,
    },
  }
}

function errorBody(code: string): ErrorBody {
  return {
    code,
    params: {},
    technical: code,
    details: [],
    hints: [],
    output: '',
  }
}

function loginSession(
  overrides: Partial<LoginSessionInfo> = {},
): LoginSessionInfo {
  return {
    id: 'login-1',
    status: 'pending',
    authUrl: null,
    startedAt: '2026-12-16T10:00:00.000Z',
    expiresAt: '2026-12-16T10:05:00.000Z',
    finishedAt: null,
    error: null,
    tail: [],
    ...overrides,
  }
}

function mockLoginApis() {
  vi.spyOn(api, 'getLoginSession').mockResolvedValue(null)
  const startLogin = vi
    .spyOn(api, 'startLogin')
    .mockResolvedValue(loginSession())
  vi.spyOn(api, 'sendLoginInput').mockResolvedValue(undefined)
  vi.spyOn(api, 'resizeLogin').mockResolvedValue(undefined)
  vi.spyOn(api, 'cancelLogin').mockResolvedValue(
    loginSession({ status: 'cancelled' }),
  )
  return { startLogin }
}

function step(id: string, status: OperationStep['status']): OperationStep {
  return {
    id,
    title: { code: `step.catalog.launch.${id}`, params: {} },
    status,
    detail: {},
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt:
      status === 'running' || status === 'pending'
        ? null
        : '2026-12-16T10:00:01.000Z',
  }
}

function operation(
  id: string,
  status: Operation['status'],
  overrides: Partial<Operation> = {},
): Operation {
  return {
    id,
    type: 'catalog.launch',
    status,
    title: { code: 'op.catalog.launch', params: {} },
    object: 'opencode:0.1.0',
    queueClass: 'store:corp-nexus',
    createdAt: '2026-12-16T10:00:00.000Z',
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt:
      status === 'queued' || status === 'running'
        ? null
        : '2026-12-16T10:00:01.000Z',
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
    ...overrides,
  }
}

interface MockOptions {
  stores?: StoreSummary[]
  catalogs?: Record<string, StoreCatalog | ApiError>
  templates?: TemplateView[]
  sandboxes?: SandboxSummary[]
  profiles?: ProfileView[]
  alerts?: AlertsView
  images?: DocumentSummary[]
  imageDocs?: Record<string, DocumentEnvelope>
  operations?: Record<string, Operation>
  health?: EnvironmentHealth
  refreshedHealth?: EnvironmentHealth
}

function health(checks: EnvironmentHealth['checks'] = []): EnvironmentHealth {
  const count = (status: EnvironmentHealth['checks'][number]['status']) =>
    checks.filter((item) => item.status === status).length
  return {
    checkedAt: '2026-12-16T10:00:00.000Z',
    cached: false,
    sbx: null,
    checks,
    summary: {
      ok: count('ok'),
      warn: count('warn'),
      fail: count('fail'),
      unknown: count('unknown'),
      skipped: count('skipped'),
    },
  }
}

function healthWithAuth(status: 'ok' | 'fail'): EnvironmentHealth {
  return health([
    {
      id: 'auth',
      status,
      detail:
        status === 'fail'
          ? { code: 'health.detail.auth_required', params: {} }
          : { code: 'health.detail.auth_ok', params: {} },
      problem: null,
      action: null,
      diagnoseId: 'authentication',
    },
  ])
}

function mockApi(options: MockOptions = {}) {
  const stores = options.stores ?? [NEXUS, BACKUP]
  const catalogs = options.catalogs ?? {
    'corp-nexus': catalog('corp-nexus', [DOTNET_10, OPENCODE]),
    'backup-tars': catalog('backup-tars', [LEGACY]),
  }
  vi.spyOn(api, 'listStores').mockResolvedValue(stores)
  vi.spyOn(api, 'catalog').mockImplementation(async (storeId) => {
    const value = catalogs[storeId]
    if (value instanceof ApiError) throw value
    if (value === undefined) {
      return catalog(storeId, [])
    }
    return value
  })
  vi.spyOn(api, 'listTemplates').mockResolvedValue(options.templates ?? [])
  vi.spyOn(api, 'listSandboxes').mockResolvedValue(options.sandboxes ?? [])
  vi.spyOn(api, 'listProfiles').mockResolvedValue({
    profiles: options.profiles ?? [],
    unreadableFiles: [],
  } satisfies ProfileList)
  vi.spyOn(api, 'alerts').mockResolvedValue(
    options.alerts ?? {
      items: [],
      unchecked: [],
      checkedAt: '2026-12-16T10:00:00.000Z',
    },
  )
  vi.spyOn(api, 'listImages').mockResolvedValue(options.images ?? [])
  const docs = options.imageDocs ?? {}
  vi.spyOn(api, 'readImage').mockImplementation(async (id) => {
    const doc = docs[id]
    if (doc === undefined) {
      throw new ApiError(404, errorBody('render.image_not_found'))
    }
    return doc
  })
  vi.spyOn(api, 'releasePassport').mockImplementation(
    async (storeId, image, version) => {
      const store = stores.find((item) => item.id === storeId)
      return releasePassport(storeId, store?.title ?? storeId, image, version)
    },
  )
  const operations = options.operations ?? {}
  vi.spyOn(api, 'getOperation').mockImplementation(async (id) => {
    const found = operations[id]
    if (found === undefined) {
      throw new ApiError(404, errorBody('operation.not_found'))
    }
    return found
  })
  const currentHealth = options.health ?? health()
  vi.spyOn(api, 'getHealth').mockResolvedValue(currentHealth)
  vi.spyOn(api, 'refreshHealth').mockResolvedValue(
    options.refreshedHealth ?? currentHealth,
  )
}

function renderCatalog(initial = '/catalog') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const bridge = wireEvents(api, client)
  const loginBus = bridge.loginBus
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <BridgeContext.Provider value={bridge}>
          <Outlet />
        </BridgeContext.Provider>
      </QueryClientProvider>
    ),
  })
  const routes = [
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/catalog',
      validateSearch: catalogSearchSchema,
      component: CatalogPage,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/operations/$id',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/runs/$id',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/runs/new',
      validateSearch: (search: Record<string, unknown>): { image?: string } =>
        typeof search.image === 'string' && search.image !== ''
          ? { image: search.image }
          : {},
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/sandboxes',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/images/$imageId/build',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/environment/keys',
      validateSearch: (search: Record<string, unknown>): { env?: string } =>
        typeof search.env === 'string' && search.env !== ''
          ? { env: search.env }
          : {},
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/environment/certificates',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/distribution/stores',
      component: () => null,
    }),
  ]
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: [initial] }),
  })
  render(<RouterProvider router={router} />)
  return { client, router, loginBus }
}

function rowEl(key: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    `[data-catalog-row="${key}"]`,
  )
  if (element === null) throw new Error(`no catalog row ${key}`)
  return element
}

async function findRow(key: string): Promise<HTMLElement> {
  await waitFor(() => {
    expect(rowEl(key)).toBeInTheDocument()
  })
  return rowEl(key)
}

async function openRowMenu(
  user: ReturnType<typeof userEvent.setup>,
  row: HTMLElement,
): Promise<HTMLElement> {
  const trigger = within(row).getByRole('button', { name: /^Ещё: / })
  await user.click(trigger)
  return within(row).getByRole('menu')
}

afterEach(async () => {
  vi.restoreAllMocks()
  __resetCatalogTrustForTests()
  resetMockSettings()
  await i18n.changeLanguage('ru')
})

describe('CatalogPage — список, поиск и сортировка', () => {
  it('рисует строки из двух хранилищ: колонки, сведения и состояние', async () => {
    mockApi({
      catalogs: {
        'corp-nexus': catalog('corp-nexus', [DOTNET_10, OPENCODE]),
        'backup-tars': catalog('backup-tars', [LEGACY]),
      },
    })
    renderCatalog()

    expect(
      await screen.findByRole('heading', { name: 'Готовые образы', level: 1 }),
    ).toBeInTheDocument()
    const dotnet = await findRow('corp-nexus:dotnet10:1.0.0')
    for (const column of [
      'Образ',
      'Версия',
      'Хранилище',
      'Размер',
      'Дата',
      'Состояние',
      'Действия',
    ]) {
      expect(
        screen.getByRole('columnheader', { name: column }),
      ).toBeInTheDocument()
    }

    expect(
      within(dotnet).getByText('.NET 10 SDK + OpenCode'),
    ).toBeInTheDocument()
    expect(within(dotnet).getByText('dotnet10')).toBeInTheDocument()
    expect(within(dotnet).getByText('1.0.0')).toBeInTheDocument()
    expect(within(dotnet).getByText('Корпоративный Nexus')).toBeInTheDocument()
    expect(within(dotnet).getByText(/1,4\s*ГБ/)).toBeInTheDocument()
    expect(within(dotnet).getByText('13.12.2026')).toBeInTheDocument()
    expect(within(dotnet).getByText('Загружен')).toBeInTheDocument()

    const opencode = await findRow('corp-nexus:opencode:0.1.0')
    expect(within(opencode).getByText('OpenCode')).toBeInTheDocument()
    expect(within(opencode).getByText('Не загружен')).toBeInTheDocument()

    const legacy = await findRow('backup-tars:legacy:0.9.9')
    expect(within(legacy).getByText('Резервные тары')).toBeInTheDocument()
    expect(within(legacy).getByText('Устаревший образ')).toBeInTheDocument()
    expect(within(legacy).getByText('Не загружен')).toBeInTheDocument()

    expect(screen.queryByTestId('overview-alerts')).not.toBeInTheDocument()
  })

  it('поиск и сортировка сохраняются в адресе: ?q=, ?sort=, ?dir=', async () => {
    const user = userEvent.setup()
    mockApi({
      stores: [NEXUS, BACKUP],
      catalogs: {
        'corp-nexus': catalog('corp-nexus', [
          catalogItem({
            image: 'dotnet10',
            version: '1.0.0',
            title: '.NET 10 SDK',
            size: 3000,
            createdAt: '2026-12-13T08:00:00.000Z',
          }),
          catalogItem({
            image: 'opencode',
            version: '0.1.0',
            title: 'OpenCode',
            size: 1000,
            createdAt: '2026-12-11T09:00:00.000Z',
          }),
        ]),
        'backup-tars': catalog('backup-tars', [
          catalogItem({
            image: 'legacy',
            version: '0.9.9',
            title: 'Устаревший образ',
            size: 2000,
            createdAt: '2026-12-01T07:00:00.000Z',
          }),
        ]),
      },
    })
    const { router } = renderCatalog()
    await findRow('corp-nexus:dotnet10:1.0.0')
    await findRow('backup-tars:legacy:0.9.9')

    const search = screen.getByLabelText('Поиск по каталогу')
    await user.type(search, 'резерв')
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ q: 'резерв' }),
    )
    expect(rowEl('backup-tars:legacy:0.9.9')).toBeInTheDocument()
    expect(
      document.querySelector('[data-catalog-row="corp-nexus:dotnet10:1.0.0"]'),
    ).toBeNull()

    await user.clear(search)
    await waitFor(() => expect(router.state.location.search).toEqual({}))

    await user.selectOptions(screen.getByLabelText('Сортировка'), 'date')
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ sort: 'date' }),
    )
    const order = () =>
      [...document.querySelectorAll<HTMLElement>('[data-catalog-row]')].map(
        (element) => element.dataset.catalogRow,
      )
    expect(order()).toEqual([
      'backup-tars:legacy:0.9.9',
      'corp-nexus:opencode:0.1.0',
      'corp-nexus:dotnet10:1.0.0',
    ])

    await user.click(screen.getByRole('button', { name: 'По возрастанию' }))
    await waitFor(() =>
      expect(router.state.location.search).toEqual({
        sort: 'date',
        dir: 'desc',
      }),
    )
    expect(order()).toEqual([
      'corp-nexus:dotnet10:1.0.0',
      'corp-nexus:opencode:0.1.0',
      'backup-tars:legacy:0.9.9',
    ])
    expect(
      screen.getByRole('button', { name: 'По убыванию' }),
    ).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('Сортировка'), 'size')
    await waitFor(() =>
      expect(router.state.location.search).toEqual({
        sort: 'size',
        dir: 'desc',
      }),
    )
    expect(order()).toEqual([
      'corp-nexus:dotnet10:1.0.0',
      'backup-tars:legacy:0.9.9',
      'corp-nexus:opencode:0.1.0',
    ])
  })

  it('показывает состояния строк: загружен, не загружен, есть новая версия, запущен', async () => {
    mockApi({
      stores: [NEXUS],
      catalogs: {
        'corp-nexus': catalog('corp-nexus', [
          catalogItem({ image: 'app', version: '1.0.0', title: 'App 1' }),
          catalogItem({ image: 'app', version: '2.0.0', title: 'App 2' }),
          catalogItem({ image: 'run', version: '1.0.0', title: 'Run' }),
          catalogItem({ image: 'local', version: '1.0.0', title: 'Local' }),
          catalogItem({ image: 'lib', version: '1.0.0', title: 'Lib' }),
          catalogItem({ image: 'plain', version: '1.0.0', title: 'Plain' }),
        ]),
      },
      templates: [
        template('docker.io/library/local:1.0.0', ['local'], '1.0.0'),
      ],
      profiles: [
        profileView('p-run', 'run', '1.0.0', {
          name: 'run',
          state: 'running',
          agent: 'opencode',
        }),
      ],
      sandboxes: [sandbox('run', 'running')],
      images: [
        {
          id: 'lib',
          title: 'Lib',
          hash: 'h-lib',
          modifiedAt: '2026-12-16T09:00:00.000Z',
        },
      ],
      imageDocs: {
        lib: {
          document: { version: '1.0.0' },
          hash: 'h-lib',
          modifiedAt: '2026-12-16T09:00:00.000Z',
        },
      },
    })
    renderCatalog()

    expect(
      within(await findRow('corp-nexus:app:1.0.0')).getByText(
        'Есть новая версия',
      ),
    ).toBeInTheDocument()
    expect(
      within(await findRow('corp-nexus:app:2.0.0')).getByText('Не загружен'),
    ).toBeInTheDocument()
    expect(
      within(await findRow('corp-nexus:run:1.0.0')).getByText('Запущен'),
    ).toBeInTheDocument()
    expect(
      within(await findRow('corp-nexus:local:1.0.0')).getByText('Загружен'),
    ).toBeInTheDocument()
    const libRow = await findRow('corp-nexus:lib:1.0.0')
    await waitFor(() =>
      expect(within(libRow).getByText('Загружен')).toBeInTheDocument(),
    )
    expect(
      within(await findRow('corp-nexus:plain:1.0.0')).getByText('Не загружен'),
    ).toBeInTheDocument()
  })

  it('ошибка чтения одного хранилища не роняет список, повтор перечитывает каталог', async () => {
    const user = userEvent.setup()
    mockApi({
      stores: [NEXUS, BACKUP],
      catalogs: {
        'corp-nexus': new ApiError(502, errorBody('store.unreachable')),
        'backup-tars': catalog('backup-tars', [OPENCODE]),
      },
    })
    const catalogSpy = vi.spyOn(api, 'catalog')
    renderCatalog()

    expect(await findRow('backup-tars:opencode:0.1.0')).toBeInTheDocument()
    const errorBlock = await screen.findByTestId(
      'catalog-store-error-corp-nexus',
    )
    expect(
      within(errorBlock).getByText(
        'Не удалось прочитать каталог хранилища «Корпоративный Nexus»',
      ),
    ).toBeInTheDocument()
    expect(
      within(errorBlock).getByText(
        'Хранилище недоступно: проверьте адрес, сеть и прокси',
      ),
    ).toBeInTheDocument()
    const before = catalogSpy.mock.calls.filter(
      (call) => call[0] === 'corp-nexus',
    ).length
    await user.click(
      within(errorBlock).getByRole('button', { name: 'Повторить' }),
    )
    await waitFor(() => {
      expect(
        catalogSpy.mock.calls.filter((call) => call[0] === 'corp-nexus').length,
      ).toBeGreaterThan(before)
    })
  })

  it('оповещения показываются полосой с действием; без них полосы нет', async () => {
    mockApi({
      catalogs: {
        'corp-nexus': catalog('corp-nexus', [OPENCODE]),
        'backup-tars': catalog('backup-tars', []),
      },
      alerts: {
        items: [
          {
            kind: 'provider_key_missing',
            severity: 'warn',
            message: {
              code: 'alert.provider_key_missing',
              params: { provider: 'demo-cloud', env: 'DEMO_CLOUD_API_KEY' },
            },
            action: {
              code: 'alert.action.add_key',
              params: { env: 'DEMO_CLOUD_API_KEY' },
            },
          },
        ],
        unchecked: [],
        checkedAt: '2026-12-16T10:00:00.000Z',
      },
    })
    renderCatalog()

    const alerts = await screen.findByTestId('overview-alerts')
    expect(
      within(alerts).getByText(
        'Провайдер «demo-cloud»: нет ключа (DEMO_CLOUD_API_KEY)',
      ),
    ).toBeInTheDocument()
    expect(
      within(alerts).getByRole('link', { name: 'Добавить ключ' }),
    ).toHaveAttribute('href', '/environment/keys?env=DEMO_CLOUD_API_KEY')
  })

  it('без хранилищ — пустое состояние с кнопкой подключения и формой хранилища', async () => {
    const user = userEvent.setup()
    mockApi({ stores: [], catalogs: {} })
    renderCatalog()

    expect(await screen.findByText('Хранилищ пока нет')).toBeInTheDocument()
    expect(
      screen.getByText(/Подключите хранилище — реестр OCI/),
    ).toBeInTheDocument()
    await user.click(
      screen.getByRole('button', { name: 'Подключить хранилище' }),
    )
    expect(
      await screen.findByRole('dialog', { name: 'Новое хранилище' }),
    ).toBeInTheDocument()
  })
})

describe('CatalogPage — запуск из каталога', () => {
  it('«Запустить» спрашивает доверие, вызывает POST /catalog/launch с телом выпуска и показывает ход операции', async () => {
    const user = userEvent.setup()
    mockApi({
      catalogs: {
        'corp-nexus': catalog('corp-nexus', [OPENCODE]),
        'backup-tars': catalog('backup-tars', []),
      },
      operations: {
        'op-launch': operation('op-launch', 'succeeded', {
          steps: [
            step('image', 'succeeded'),
            step('launch', 'succeeded'),
            step('open', 'succeeded'),
          ],
        }),
      },
    })
    const launchSpy = vi.spyOn(api, 'launchCatalogRelease').mockResolvedValue(
      operation('op-launch', 'running', {
        steps: [
          step('image', 'succeeded'),
          step('launch', 'running'),
          step('open', 'pending'),
        ],
        cancellable: true,
      }),
    )
    renderCatalog()

    const row = await findRow('corp-nexus:opencode:0.1.0')
    await user.click(within(row).getByRole('button', { name: 'Запустить' }))

    const trustDialog = await screen.findByRole('dialog', {
      name: 'Доверять хранилищу «Корпоративный Nexus»?',
    })
    expect(
      within(trustDialog).getByText(/Образ: opencode 0\.1\.0/),
    ).toBeInTheDocument()
    expect(launchSpy).not.toHaveBeenCalled()

    await user.click(
      within(trustDialog).getByRole('button', {
        name: 'Доверять и продолжить',
      }),
    )
    await waitFor(() => {
      expect(launchSpy).toHaveBeenCalledWith({
        storeId: 'corp-nexus',
        image: 'opencode',
        version: '0.1.0',
      })
    })

    const panel = await screen.findByTestId('catalog-operation-status')
    expect(
      within(panel).getByText('Запуск образа opencode 0.1.0'),
    ).toBeInTheDocument()
    expect(
      within(panel).getByRole('link', { name: 'Открыть журнал операции' }),
    ).toHaveAttribute('href', '/operations/op-launch')
    expect(
      await within(panel).findByText('Образ opencode 0.1.0 запущен'),
    ).toBeInTheDocument()
    expect(
      within(panel).getByRole('link', { name: 'Открыть песочницы' }),
    ).toHaveAttribute('href', '/sandboxes')
  })

  it('ошибка запуска (409 system.demo) показывается карточкой ошибки', async () => {
    const user = userEvent.setup()
    mockApi({
      catalogs: {
        'corp-nexus': catalog('corp-nexus', [OPENCODE]),
        'backup-tars': catalog('backup-tars', []),
      },
    })
    vi.spyOn(api, 'launchCatalogRelease').mockRejectedValue(
      new ApiError(409, errorBody('system.demo')),
    )
    renderCatalog()

    const row = await findRow('corp-nexus:opencode:0.1.0')
    await user.click(within(row).getByRole('button', { name: 'Запустить' }))
    const trustDialog = await screen.findByRole('dialog', {
      name: 'Доверять хранилищу «Корпоративный Nexus»?',
    })
    await user.click(
      within(trustDialog).getByRole('button', {
        name: 'Доверять и продолжить',
      }),
    )

    const errorCard = await screen.findByTestId('catalog-launch-error')
    expect(errorCard).toHaveAttribute('data-error-code', 'system.demo')
    expect(
      within(errorCard).getByText('Не удалось запустить образ'),
    ).toBeInTheDocument()
    expect(
      within(errorCard).getByText(
        'Демо-режим: действие недоступно без настоящего sbx.',
      ),
    ).toBeInTheDocument()
  })

  it('provider.key_missing: панель «Нужен ключ» вместо карточки, запись ключа и повторный запуск', async () => {
    const user = userEvent.setup()
    const keyError: ErrorBody = {
      code: 'provider.key_missing',
      params: { provider: 'corp', env: 'CORP_API_KEY' },
      technical: 'no key',
      details: [],
      hints: ['provider.hint.add_key'],
      output: '',
    }
    const failed = operation('op-key-fail', 'failed', {
      error: keyError,
      steps: [step('key', 'failed')],
    })
    const succeeded = operation('op-key-ok', 'succeeded', {
      steps: [
        step('image', 'succeeded'),
        step('launch', 'succeeded'),
        step('open', 'succeeded'),
      ],
    })
    mockApi({
      catalogs: {
        'corp-nexus': catalog('corp-nexus', [OPENCODE]),
        'backup-tars': catalog('backup-tars', []),
      },
      operations: { 'op-key-fail': failed, 'op-key-ok': succeeded },
    })
    const launchSpy = vi
      .spyOn(api, 'launchCatalogRelease')
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(succeeded)
    vi.spyOn(api, 'listProviders').mockResolvedValue([
      {
        name: 'corp',
        title: 'Corp Provider',
        endpoint: 'https://corp.example.test/v1',
        local: false,
        secretEnv: 'CORP_API_KEY',
        keyPresent: false,
        defaultModel: null,
        models: [],
        images: [],
        certificates: [],
      },
    ])
    vi.spyOn(api, 'readProvider').mockResolvedValue({
      document: {
        schema: 1,
        title: 'Corp Provider',
        endpoint: 'https://corp.example.test/v1',
        auth: { secret: { host: 'corp.example.test', env: 'CORP_API_KEY' } },
      },
      hash: 'h-provider',
      modifiedAt: '2026-12-16T10:00:00.000Z',
    })
    const setSecret = vi
      .spyOn(api, 'setSecret')
      .mockResolvedValue(operation('op-secret', 'succeeded'))
    const checkKey = vi.spyOn(api, 'checkKey').mockResolvedValue(
      operation('op-check', 'succeeded', {
        steps: [
          {
            ...step('verdict', 'succeeded'),
            detail: { verdict: 'ok', httpCode: 200 },
          },
        ],
      }),
    )
    renderCatalog()

    const row = await findRow('corp-nexus:opencode:0.1.0')
    await user.click(within(row).getByRole('button', { name: 'Запустить' }))
    const trustDialog = await screen.findByRole('dialog', {
      name: 'Доверять хранилищу «Корпоративный Nexus»?',
    })
    await user.click(
      within(trustDialog).getByRole('button', {
        name: 'Доверять и продолжить',
      }),
    )

    const panel = await screen.findByTestId('catalog-operation-status')
    expect(within(panel).getByTestId('key-needed-panel')).toBeInTheDocument()
    expect(
      within(panel).queryByText('Операция не выполнена'),
    ).not.toBeInTheDocument()
    const input = await within(panel).findByLabelText('Значение ключа')
    await user.type(input, 'key-marker')
    await user.click(
      within(panel).getByRole('button', { name: 'Записать и запустить' }),
    )

    await waitFor(() => expect(setSecret).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(launchSpy).toHaveBeenCalledTimes(2))
    expect(launchSpy).toHaveBeenNthCalledWith(1, {
      storeId: 'corp-nexus',
      image: 'opencode',
      version: '0.1.0',
    })
    expect(launchSpy).toHaveBeenNthCalledWith(2, {
      storeId: 'corp-nexus',
      image: 'opencode',
      version: '0.1.0',
    })
    await waitFor(() =>
      expect(checkKey).toHaveBeenCalledWith('opencode', { provider: 'corp' }),
    )
    expect(
      await within(panel).findByTestId('key-needed-verdict'),
    ).toHaveTextContent('Ключ работает')
    expect(
      await within(panel).findByText('Образ opencode 0.1.0 запущен'),
    ).toBeInTheDocument()
  })
})

describe('CatalogPage — меню «Ещё»', () => {
  it('пункты и выключенные состояния с пояснениями', async () => {
    const user = userEvent.setup()
    mockApi({
      catalogs: {
        'corp-nexus': catalog('corp-nexus', [DOTNET_10, OPENCODE]),
        'backup-tars': catalog('backup-tars', [LEGACY]),
      },
      templates: [
        template('docker.io/library/dotnet10:1.0.0', ['dotnet10'], '1.0.0'),
      ],
    })
    renderCatalog()

    const loaded = await findRow('corp-nexus:dotnet10:1.0.0')
    const loadedMenu = await openRowMenu(user, loaded)
    expect(
      within(loadedMenu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Скачать на машину',
      'Запускать из хранилища',
      'Настройки запуска',
      'Удалить с машины',
    ])
    const downloadDisabled = within(loadedMenu).getByRole('menuitem', {
      name: 'Скачать на машину',
    })
    expect(downloadDisabled).toBeDisabled()
    expect(downloadDisabled).toHaveAttribute(
      'aria-description',
      'Образ уже загружен на эту машину',
    )
    const useDisabled = within(loadedMenu).getByRole('menuitem', {
      name: 'Запускать из хранилища',
    })
    expect(useDisabled).toBeDisabled()
    expect(useDisabled).toHaveAttribute(
      'aria-description',
      'Образ уже загружен на эту машину',
    )
    expect(
      within(loadedMenu).getByRole('menuitem', { name: 'Удалить с машины' }),
    ).toBeEnabled()
    await user.keyboard('{Escape}')

    const notLoaded = await findRow('corp-nexus:opencode:0.1.0')
    const notLoadedMenu = await openRowMenu(user, notLoaded)
    expect(
      within(notLoadedMenu).getByRole('menuitem', {
        name: 'Скачать на машину',
      }),
    ).toBeEnabled()
    expect(
      within(notLoadedMenu).getByRole('menuitem', {
        name: 'Запускать из хранилища',
      }),
    ).toBeEnabled()
    const removeDisabled = within(notLoadedMenu).getByRole('menuitem', {
      name: 'Удалить с машины',
    })
    expect(removeDisabled).toBeDisabled()
    expect(removeDisabled).toHaveAttribute(
      'aria-description',
      'Локальной копии этого образа нет — удалять нечего',
    )
    await user.keyboard('{Escape}')

    const fileStore = await findRow('backup-tars:legacy:0.9.9')
    const fileMenu = await openRowMenu(user, fileStore)
    const useUnsupported = within(fileMenu).getByRole('menuitem', {
      name: 'Запускать из хранилища',
    })
    expect(useUnsupported).toBeDisabled()
    expect(useUnsupported).toHaveAttribute(
      'aria-description',
      'Запуск без загрузки поддерживается только для реестра OCI',
    )
  })

  it('«Скачать на машину» после подтверждения доверия и диалога вызывает POST /stores/{id}/fetch', async () => {
    const user = userEvent.setup()
    mockApi({
      catalogs: {
        'corp-nexus': catalog('corp-nexus', [OPENCODE]),
        'backup-tars': catalog('backup-tars', []),
      },
      operations: {
        'op-fetch': operation('op-fetch', 'succeeded', {
          type: 'store.fetch',
          steps: [step('download', 'succeeded')],
        }),
      },
    })
    const fetchSpy = vi.spyOn(api, 'fetchFromStore').mockResolvedValue(
      operation('op-fetch', 'running', {
        type: 'store.fetch',
        steps: [step('download', 'running')],
      }),
    )
    renderCatalog()

    const row = await findRow('corp-nexus:opencode:0.1.0')
    const menu = await openRowMenu(user, row)
    await user.click(
      within(menu).getByRole('menuitem', { name: 'Скачать на машину' }),
    )
    const trustDialog = await screen.findByRole('dialog', {
      name: 'Доверять хранилищу «Корпоративный Nexus»?',
    })
    await user.click(
      within(trustDialog).getByRole('button', {
        name: 'Доверять и продолжить',
      }),
    )

    const dialog = await screen.findByRole('dialog', {
      name: 'Скачать образ opencode 0.1.0 на машину?',
    })
    expect(
      within(dialog).getByText(
        'Образ будет скачан из хранилища «Корпоративный Nexus» и готов к запуску на этой машине.',
      ),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('opencode:0.1.0')).toBeInTheDocument()
    expect(within(dialog).getByText('Корпоративный Nexus')).toBeInTheDocument()
    expect(fetchSpy).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Скачать' }))
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith('corp-nexus', {
        image: 'opencode',
        version: '0.1.0',
      })
    })
    const panel = await screen.findByTestId('catalog-operation-status')
    expect(
      await within(panel).findByText('Образ opencode 0.1.0 скачан на машину'),
    ).toBeInTheDocument()
  })

  it('«Запускать из хранилища» после подтверждения вызывает POST /stores/{id}/use', async () => {
    const user = userEvent.setup()
    mockApi({
      catalogs: {
        'corp-nexus': catalog('corp-nexus', [OPENCODE]),
        'backup-tars': catalog('backup-tars', []),
      },
    })
    const useSpy = vi.spyOn(api, 'useRelease').mockResolvedValue({
      store: 'corp-nexus',
      image: 'opencode',
      version: '0.1.0',
      reference: 'nexus.corp.local:8443/sbx/opencode:0.1.0',
      digest: `sha256:${'d'.repeat(64)}`,
      created: true,
      updated: false,
    } satisfies StoreUseResult)
    trustStore('corp-nexus')
    renderCatalog()

    const row = await findRow('corp-nexus:opencode:0.1.0')
    const menu = await openRowMenu(user, row)
    await user.click(
      within(menu).getByRole('menuitem', { name: 'Запускать из хранилища' }),
    )

    const dialog = await screen.findByRole('dialog', {
      name: 'Запускать образ opencode 0.1.0 из хранилища?',
    })
    expect(useSpy).not.toHaveBeenCalled()
    await user.click(
      within(dialog).getByRole('button', { name: 'Запускать из хранилища' }),
    )
    await waitFor(() => {
      expect(useSpy).toHaveBeenCalledWith('corp-nexus', {
        image: 'opencode',
        version: '0.1.0',
      })
    })
    expect(
      await screen.findByText('Образ opencode 0.1.0 создан'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        /Образ не скачивался: локальную копию sbx подготовит сам/,
      ),
    ).toBeInTheDocument()
  })

  it('«Настройки запуска» ведут к новому профилю с образом или к существующему профилю', async () => {
    const user = userEvent.setup()
    mockApi({
      catalogs: {
        'corp-nexus': catalog('corp-nexus', [DOTNET_10, OPENCODE]),
        'backup-tars': catalog('backup-tars', []),
      },
    })
    const { router, client } = renderCatalog()
    const dotnet = await findRow('corp-nexus:dotnet10:1.0.0')
    const dotnetMenu = await openRowMenu(user, dotnet)
    await user.click(
      within(dotnetMenu).getByRole('menuitem', { name: 'Настройки запуска' }),
    )
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/runs/new')
      expect(router.state.location.search).toEqual({ image: 'dotnet10' })
    })

    // Возвращаемся в каталог с профилем для образа
    vi.restoreAllMocks()
    __resetCatalogTrustForTests()
    mockApi({
      catalogs: {
        'corp-nexus': catalog('corp-nexus', [DOTNET_10]),
        'backup-tars': catalog('backup-tars', []),
      },
      profiles: [
        profileView('profile-dotnet', 'dotnet10', '1.0.0', null, 'Мой профиль'),
      ],
    })
    client.clear()
    await router.navigate({ to: '/catalog', search: {} })
    const loaded = await findRow('corp-nexus:dotnet10:1.0.0')
    const loadedMenu = await openRowMenu(user, loaded)
    await user.click(
      within(loadedMenu).getByRole('menuitem', { name: 'Настройки запуска' }),
    )
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/runs/profile-dotnet')
    })
  })

  it('«Удалить с машины» показывает профили в подтверждении и вызывает POST /templates/remove', async () => {
    const user = userEvent.setup()
    mockApi({
      catalogs: {
        'corp-nexus': catalog('corp-nexus', [DOTNET_10]),
        'backup-tars': catalog('backup-tars', []),
      },
      templates: [
        template('docker.io/library/dotnet10:1.0.0', ['dotnet10'], '1.0.0'),
      ],
      profiles: [
        profileView(
          'profile-dotnet',
          'dotnet10',
          '1.0.0',
          null,
          'Моё рабочее место',
        ),
      ],
      operations: {
        'op-remove': operation('op-remove', 'succeeded', {
          type: 'template.remove',
          steps: [step('remove', 'succeeded')],
        }),
      },
    })
    const removeSpy = vi.spyOn(api, 'removeTemplate').mockResolvedValue(
      operation('op-remove', 'running', {
        type: 'template.remove',
        steps: [step('remove', 'running')],
      }),
    )
    renderCatalog()

    const row = await findRow('corp-nexus:dotnet10:1.0.0')
    expect(within(row).getByText('Загружен')).toBeInTheDocument()
    const menu = await openRowMenu(user, row)
    await user.click(
      within(menu).getByRole('menuitem', { name: 'Удалить с машины' }),
    )

    const dialog = await screen.findByRole('dialog', {
      name: 'Удалить образ dotnet10 1.0.0 с машины?',
    })
    expect(
      within(dialog).getByText(
        /На локальную копию образа ссылаются профили запуска: Моё рабочее место/,
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Локальная копия образа будет удалена с этой машины. Файлы в хранилище и профили запуска не затрагиваются.',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'локальная копия образа docker.io/library/dotnet10:1.0.0',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Файлы и образы в хранилище «Корпоративный Nexus»',
      ),
    ).toBeInTheDocument()
    expect(removeSpy).not.toHaveBeenCalled()

    await user.click(
      within(dialog).getByRole('button', { name: 'Удалить с машины' }),
    )
    await waitFor(() => {
      expect(removeSpy).toHaveBeenCalledWith('docker.io/library/dotnet10:1.0.0')
    })
    const panel = await screen.findByTestId('catalog-operation-status')
    expect(
      await within(panel).findByText('Образ dotnet10 1.0.0 удалён с машины'),
    ).toBeInTheDocument()
  })

  it('доверие спрашивается один раз на хранилище за сеанс', async () => {
    const user = userEvent.setup()
    mockApi({
      stores: [NEXUS, BACKUP],
      catalogs: {
        'corp-nexus': catalog('corp-nexus', [OPENCODE]),
        'backup-tars': catalog('backup-tars', [LEGACY]),
      },
      operations: {
        'op-launch': operation('op-launch', 'succeeded', {
          steps: [step('open', 'succeeded')],
        }),
      },
    })
    const launchSpy = vi.spyOn(api, 'launchCatalogRelease').mockResolvedValue(
      operation('op-launch', 'succeeded', {
        steps: [step('open', 'succeeded')],
      }),
    )
    renderCatalog()

    const nexusRow = await findRow('corp-nexus:opencode:0.1.0')
    await user.click(
      within(nexusRow).getByRole('button', { name: 'Запустить' }),
    )
    const trustDialog = await screen.findByRole('dialog', {
      name: 'Доверять хранилищу «Корпоративный Nexus»?',
    })
    await user.click(
      within(trustDialog).getByRole('button', {
        name: 'Доверять и продолжить',
      }),
    )
    await waitFor(() => expect(launchSpy).toHaveBeenCalledTimes(1))

    // Повторное действие в том же хранилище — без вопроса о доверии
    const menu = await openRowMenu(user, nexusRow)
    await user.click(
      within(menu).getByRole('menuitem', { name: 'Скачать на машину' }),
    )
    expect(
      await screen.findByRole('dialog', {
        name: 'Скачать образ opencode 0.1.0 на машину?',
      }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('dialog', {
        name: 'Доверять хранилищу «Корпоративный Nexus»?',
      }),
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Отменить' }))

    // Другое хранилище — свой вопрос
    const backupRow = await findRow('backup-tars:legacy:0.9.9')
    await user.click(
      within(backupRow).getByRole('button', { name: 'Запустить' }),
    )
    expect(
      await screen.findByRole('dialog', {
        name: 'Доверять хранилищу «Резервные тары»?',
      }),
    ).toBeInTheDocument()
  })
})

describe('CatalogPage — 401 хранилища и истёкший вход в Docker', () => {
  it('401 при чтении каталога: «Обновить пароль» сохраняет пароль и перечитывает каталог', async () => {
    const user = userEvent.setup()
    mockApi({
      catalogs: {
        'corp-nexus': new ApiError(502, errorBody('store.unauthorized')),
        'backup-tars': catalog('backup-tars', [LEGACY]),
      },
    })
    let unauthorized = true
    vi.mocked(api.catalog).mockImplementation(async (storeId) => {
      if (storeId === 'corp-nexus' && unauthorized) {
        throw new ApiError(502, errorBody('store.unauthorized'))
      }
      return storeId === 'corp-nexus'
        ? catalog('corp-nexus', [OPENCODE])
        : catalog('backup-tars', [LEGACY])
    })
    vi.spyOn(api, 'getStore').mockResolvedValue({
      document: NEXUS_DOCUMENT as unknown as Record<string, unknown>,
      hash: 'h-nexus',
      modifiedAt: '2026-12-16T10:00:00.000Z',
    })
    const save = vi.spyOn(api, 'saveStore').mockImplementation(async () => {
      unauthorized = false
      return {
        document: NEXUS_DOCUMENT as unknown as Record<string, unknown>,
        hash: 'h-nexus-2',
        modifiedAt: '2026-12-16T10:00:00.000Z',
      }
    })
    renderCatalog()

    const errorBlock = await screen.findByTestId(
      'catalog-store-error-corp-nexus',
    )
    expect(
      within(errorBlock).getByText(
        'Хранилище не приняло учётные данные: проверьте вход и права доступа',
      ),
    ).toBeInTheDocument()
    await user.click(
      within(errorBlock).getByRole('button', { name: 'Обновить пароль' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Обновить пароль хранилища «Корпоративный Nexus»',
    })
    expect(await within(dialog).findByText('sbx-deploy')).toBeInTheDocument()
    const input = await within(dialog).findByLabelText(/^Новый пароль/)
    expect(input).toHaveAttribute('type', 'password')
    await user.type(input, 'new-pass-MARKER')
    await user.click(
      within(dialog).getByRole('button', { name: 'Сохранить пароль' }),
    )

    await waitFor(() => {
      expect(save).toHaveBeenCalledWith(
        'corp-nexus',
        NEXUS_DOCUMENT,
        'h-nexus',
        'new-pass-MARKER',
      )
    })
    expect(await findRow('corp-nexus:opencode:0.1.0')).toBeInTheDocument()
    expect(
      screen.queryByDisplayValue('new-pass-MARKER'),
    ).not.toBeInTheDocument()
  })

  it('401 при запуске из каталога: «Обновить пароль» и повторный запуск', async () => {
    const user = userEvent.setup()
    const succeeded = operation('op-ok', 'succeeded', {
      steps: [step('open', 'succeeded')],
    })
    mockApi({
      catalogs: {
        'corp-nexus': catalog('corp-nexus', [OPENCODE]),
        'backup-tars': catalog('backup-tars', []),
      },
      operations: { 'op-ok': succeeded },
    })
    vi.spyOn(api, 'getStore').mockResolvedValue({
      document: NEXUS_DOCUMENT as unknown as Record<string, unknown>,
      hash: 'h-nexus',
      modifiedAt: '2026-12-16T10:00:00.000Z',
    })
    vi.spyOn(api, 'saveStore').mockResolvedValue({
      document: NEXUS_DOCUMENT as unknown as Record<string, unknown>,
      hash: 'h-nexus-2',
      modifiedAt: '2026-12-16T10:00:00.000Z',
    })
    const launchSpy = vi
      .spyOn(api, 'launchCatalogRelease')
      .mockRejectedValueOnce(new ApiError(502, errorBody('store.unauthorized')))
      .mockResolvedValueOnce(succeeded)
    renderCatalog()

    const row = await findRow('corp-nexus:opencode:0.1.0')
    await user.click(within(row).getByRole('button', { name: 'Запустить' }))
    const trustDialog = await screen.findByRole('dialog', {
      name: 'Доверять хранилищу «Корпоративный Nexus»?',
    })
    await user.click(
      within(trustDialog).getByRole('button', {
        name: 'Доверять и продолжить',
      }),
    )

    const errorBlock = await screen.findByTestId('catalog-launch-error')
    expect(errorBlock).toHaveAttribute('data-error-code', 'store.unauthorized')
    await user.click(
      within(errorBlock).getByRole('button', { name: 'Обновить пароль' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Обновить пароль хранилища «Корпоративный Nexus»',
    })
    await user.type(
      await within(dialog).findByLabelText(/^Новый пароль/),
      'new-pass',
    )
    await user.click(
      within(dialog).getByRole('button', { name: 'Сохранить пароль' }),
    )

    await waitFor(() => expect(launchSpy).toHaveBeenCalledTimes(2))
    expect(launchSpy).toHaveBeenNthCalledWith(2, {
      storeId: 'corp-nexus',
      image: 'opencode',
      version: '0.1.0',
    })
    expect(
      await screen.findByText('Образ opencode 0.1.0 запущен'),
    ).toBeInTheDocument()
  })

  it('вход в Docker истёк: полоса на каталоге, кнопки запуска недоступны, после входа данные обновляются', async () => {
    const user = userEvent.setup()
    mockApi({
      catalogs: {
        'corp-nexus': catalog('corp-nexus', [OPENCODE]),
        'backup-tars': catalog('backup-tars', []),
      },
      health: healthWithAuth('fail'),
      refreshedHealth: healthWithAuth('ok'),
    })
    const { startLogin } = mockLoginApis()
    const catalogSpy = vi.mocked(api.catalog)
    const { loginBus } = renderCatalog()

    const banner = await screen.findByTestId('catalog-login-required')
    expect(within(banner).getByText('Вход в Docker истёк')).toBeInTheDocument()
    const row = await findRow('corp-nexus:opencode:0.1.0')
    expect(
      within(row).getByRole('button', { name: 'Запустить' }),
    ).toBeDisabled()
    const before = catalogSpy.mock.calls.length

    await user.click(
      within(banner).getByRole('button', { name: 'Войти и продолжить' }),
    )
    await screen.findByRole('dialog', { name: 'Вход в Docker' })
    expect(startLogin).toHaveBeenCalledTimes(1)
    act(() => {
      loginBus.publish({
        session: loginSession({
          status: 'authenticated',
          finishedAt: '2026-12-16T10:00:05.000Z',
        }),
      })
    })

    await waitFor(() => {
      expect(
        screen.queryByTestId('catalog-login-required'),
      ).not.toBeInTheDocument()
    })
    await waitFor(() => {
      expect(
        within(row).getByRole('button', { name: 'Запустить' }),
      ).toBeEnabled()
    })
    await waitFor(() => {
      expect(catalogSpy.mock.calls.length).toBeGreaterThan(before)
    })
  })

  it('запуск с ошибкой login.required: карточка «Войти и продолжить» и повторный запуск', async () => {
    const user = userEvent.setup()
    const loginError: ErrorBody = {
      code: 'login.required',
      params: { args: ['template', 'ls'], exitCode: 1 },
      technical: 'template ls: sbx exited with code 1',
      details: [{ code: 'cli.docker_login_expired.cause', params: {} }],
      hints: ['cli.docker_login_expired.action'],
      output: 'error: not signed in to Docker',
    }
    const failed = operation('op-login-fail', 'failed', {
      error: loginError,
      steps: [step('check', 'failed')],
    })
    const succeeded = operation('op-ok', 'succeeded', {
      steps: [step('open', 'succeeded')],
    })
    mockApi({
      catalogs: {
        'corp-nexus': catalog('corp-nexus', [OPENCODE]),
        'backup-tars': catalog('backup-tars', []),
      },
      operations: { 'op-login-fail': failed, 'op-ok': succeeded },
    })
    const launchSpy = vi
      .spyOn(api, 'launchCatalogRelease')
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(succeeded)
    mockLoginApis()
    const { loginBus } = renderCatalog()

    const row = await findRow('corp-nexus:opencode:0.1.0')
    await user.click(within(row).getByRole('button', { name: 'Запустить' }))
    const trustDialog = await screen.findByRole('dialog', {
      name: 'Доверять хранилищу «Корпоративный Nexus»?',
    })
    await user.click(
      within(trustDialog).getByRole('button', {
        name: 'Доверять и продолжить',
      }),
    )

    const panel = await screen.findByTestId('catalog-operation-status')
    expect(
      within(panel).queryByText('Операция не выполнена'),
    ).not.toBeInTheDocument()
    const loginPanel = await within(panel).findByTestId('login-required-panel')
    expect(
      within(loginPanel).getByText('Вход в Docker истёк'),
    ).toBeInTheDocument()
    await user.click(
      within(loginPanel).getByRole('button', { name: 'Войти и продолжить' }),
    )
    await screen.findByRole('dialog', { name: 'Вход в Docker' })
    act(() => {
      loginBus.publish({
        session: loginSession({
          status: 'authenticated',
          finishedAt: '2026-12-16T10:00:05.000Z',
        }),
      })
    })

    await waitFor(() => expect(launchSpy).toHaveBeenCalledTimes(2))
    expect(launchSpy).toHaveBeenNthCalledWith(2, {
      storeId: 'corp-nexus',
      image: 'opencode',
      version: '0.1.0',
    })
    expect(
      await screen.findByText('Образ opencode 0.1.0 запущен'),
    ).toBeInTheDocument()
  })
})

describe('CatalogPage — переключение профиля на новую версию (T-3.14.10)', () => {
  it('пункт «Переключить профиль…» у старой версии с профилем открывает диалог и вызывает операцию', async () => {
    const user = userEvent.setup()
    const switchOp = operation('op-switch', 'succeeded', {
      type: 'profile.switch_release',
      title: {
        code: 'op.profile.switch_release',
        params: { id: 'profile-dotnet', title: 'Мой профиль' },
      },
      object: 'dotnet10',
      queueClass: 'sandbox:dotnet10',
      steps: [
        {
          id: 'profile',
          title: { code: 'step.switch.profile', params: {} },
          status: 'succeeded',
          detail: { id: 'profile-dotnet', version: '2.0.0' },
          startedAt: '2026-12-16T10:00:00.000Z',
          finishedAt: '2026-12-16T10:00:01.000Z',
        },
        {
          id: 'sandbox',
          title: { code: 'step.switch.sandbox', params: {} },
          status: 'skipped',
          detail: { sandbox: 'dotnet10', reason: 'absent' },
          startedAt: '2026-12-16T10:00:00.000Z',
          finishedAt: '2026-12-16T10:00:01.000Z',
        },
      ],
    })
    mockApi({
      stores: [NEXUS],
      catalogs: {
        'corp-nexus': catalog('corp-nexus', [
          catalogItem({ image: 'dotnet10', version: '1.0.0' }),
          catalogItem({ image: 'dotnet10', version: '2.0.0' }),
        ]),
      },
      profiles: [
        profileView('profile-dotnet', 'dotnet10', '1.0.0', null, 'Мой профиль'),
      ],
      operations: { 'op-switch': switchOp },
    })
    const switchSpy = vi
      .spyOn(api, 'switchProfileRelease')
      .mockResolvedValue(switchOp)
    renderCatalog()

    const oldRow = await findRow('corp-nexus:dotnet10:1.0.0')
    const menu = await openRowMenu(user, oldRow)
    const switchItem = within(menu).getByRole('menuitem', {
      name: 'Переключить профиль…',
    })
    expect(switchItem).toHaveAttribute(
      'aria-description',
      'Закрепить за профилем версию 2.0.0',
    )
    await user.click(switchItem)

    const dialog = await screen.findByRole('dialog', {
      name: 'Переключить профиль «Мой профиль»?',
    })
    expect(
      within(dialog).getByText(
        'Версия профиля будет изменена; песочница создастся при следующем запуске.',
      ),
    ).toBeInTheDocument()
    await user.click(
      within(dialog).getByRole('button', { name: 'Переключить' }),
    )

    await waitFor(() =>
      expect(switchSpy).toHaveBeenCalledWith('profile-dotnet', {
        version: '2.0.0',
      }),
    )
    expect(
      await screen.findByText(
        'Профиль «Мой профиль» переключён на версию 2.0.0',
      ),
    ).toBeInTheDocument()

    // На новейшей версии и без профилей пункта нет
    const newRow = await findRow('corp-nexus:dotnet10:2.0.0')
    const newMenu = await openRowMenu(user, newRow)
    expect(
      within(newMenu).queryByRole('menuitem', { name: 'Переключить профиль…' }),
    ).not.toBeInTheDocument()
  })
})
