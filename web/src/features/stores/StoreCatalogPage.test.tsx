// Тесты экрана SC-32 «Каталог хранилища» (T-3.1.12): таблица выпусков,
// поиск, наличие и публикация, импорт с подтверждением, прогресс и отмена
// операции, успех и обновление каталога, ошибки и демо-режим.

import { act, render, screen, waitFor, within } from '@testing-library/react'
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
import type { EventBridge } from '@/shared/api'
import { StoreCatalogProgressBus } from '@/shared/api'
import { BridgeContext } from '@/shared/api/bridge-context'
import type {
  CatalogItem,
  ErrorBody,
  Operation,
  OperationStep,
  StoreCatalog,
  StoreDocument,
  StoreReleasePassport,
  StoreSummary,
  SystemStatus,
} from '@/shared/api/contracts'

import { StoreCatalogPage } from './StoreCatalogPage'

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

const ITEM_DOTNET: CatalogItem = {
  image: 'dotnet10',
  version: '1.0.0',
  title: '.NET 10 SDK + OpenCode',
  size: 1610612736,
  createdAt: '2026-12-13T08:07:42.000Z',
  digest: `sha256:${'9f2c4b1e7a6d'.padEnd(64, '0')}`,
  reference: 'nexus.corp.local:8443/sbx/dotnet10:1.0.0',
  present: true,
  published: true,
}

const ITEM_OLD: CatalogItem = {
  image: 'dotnet10',
  version: '0.9.0',
  title: '.NET 10 SDK',
  size: 1503238554,
  createdAt: '2026-12-02T11:20:00.000Z',
  digest: `sha256:${'41aa8f7c2d11'.padEnd(64, '0')}`,
  reference: 'nexus.corp.local:8443/sbx/dotnet10:0.9.0',
  present: false,
  published: false,
}

const ITEM_CORP_OC: CatalogItem = {
  image: 'corp-oc',
  version: '1.0.0',
  title: 'Корпоративный OpenCode',
  size: 1610612736,
  createdAt: '2026-12-10T09:15:30.000Z',
  digest: `sha256:${'77d09a1b2c3d'.padEnd(64, '0')}`,
  reference: 'nexus.corp.local:8443/sbx/corp-oc:1.0.0',
  present: false,
  published: false,
}

function catalog(
  items: CatalogItem[] = [ITEM_DOTNET, ITEM_OLD, ITEM_CORP_OC],
): StoreCatalog {
  return {
    store: 'corp-nexus',
    checkedAt: '2026-12-16T10:00:00.000Z',
    items,
  }
}

function releasePassport(item: CatalogItem): StoreReleasePassport {
  return {
    store: 'corp-nexus',
    storeTitle: 'Корпоративный Nexus',
    reference: item.reference,
    digest: item.digest,
    passport: {
      schema: 1,
      image: item.image,
      version: item.version,
      title: item.title ?? item.image,
      agentKind: 'opencode',
      agentRelease: '2.5.0',
      serverPort: 4096,
      networkAllow: ['api.nuget.org', '*.opencode.ai'],
      env: ['DOTNET_CLI_TELEMETRY_OPTOUT'],
      provider: 'zai',
      certificates: [],
      sbxVersion: 'v0.56.0',
      librarySchema: 1,
      createdAt: item.createdAt,
      size: item.size,
      sha256: item.digest,
    },
  }
}

function status(demo = false): SystemStatus {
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

function errorBody(
  code: string,
  params: Record<string, string> = {},
): ErrorBody {
  return {
    code,
    params,
    technical: code,
    details: [],
    hints: [],
    output: '',
  }
}

function step(id: string, statusValue: OperationStep['status']): OperationStep {
  return {
    id,
    title: { code: `step.store.fetch.${id}`, params: {} },
    status: statusValue,
    detail: {},
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt: statusValue === 'running' ? null : '2026-12-16T10:00:01.000Z',
  }
}

function operation(
  id: string,
  statusValue: Operation['status'],
  overrides: Partial<Operation> = {},
): Operation {
  return {
    id,
    type: 'store.fetch',
    status: statusValue,
    title: {
      code: 'op.store.fetch',
      params: { image: 'dotnet10', version: '0.9.0' },
    },
    object: 'dotnet10:0.9.0',
    queueClass: 'store:corp-nexus',
    createdAt: '2026-12-16T10:00:00.000Z',
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt: statusValue === 'running' ? null : '2026-12-16T10:00:01.000Z',
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
    ...overrides,
  }
}

function renderPage(storeId = 'corp-nexus', bridge?: EventBridge) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => {
      const content = (
        <QueryClientProvider client={client}>
          <StoreCatalogPage storeId={storeId} />
        </QueryClientProvider>
      )
      return bridge ? (
        <BridgeContext.Provider value={bridge}>
          {content}
        </BridgeContext.Provider>
      ) : (
        content
      )
    },
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/distribution/stores',
        component: () => null,
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/distribution/stores/$storeId',
        component: () => null,
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/images',
        validateSearch: (search: Record<string, unknown>) => search,
        component: () => null,
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/runs/new',
        validateSearch: (search: Record<string, unknown>) => search,
        component: () => null,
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
  return { client }
}

function row(key: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    `[data-catalog-item="${key}"]`,
  )
  if (!element) throw new Error(`no catalog row ${key}`)
  return element
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('StoreCatalogPage — таблица и поиск', () => {
  it('показывает каталог: заголовок, выпуски, наличие, публикацию и действия', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'catalog').mockResolvedValue(catalog())
    renderPage()

    expect(
      await screen.findByRole('heading', {
        name: 'Каталог: Корпоративный Nexus',
        level: 1,
      }),
    ).toBeInTheDocument()
    expect(screen.getByText('nexus.corp.local:8443')).toBeInTheDocument()
    expect(screen.getByText('sbx')).toBeInTheDocument()
    expect(screen.getByText('Выпусков: 3')).toBeInTheDocument()

    for (const column of [
      'Образ',
      'Версия',
      'Размер',
      'Дата',
      'Digest',
      'На машине',
      'Публикация',
      'Действия',
    ]) {
      expect(
        screen.getByRole('columnheader', { name: column }),
      ).toBeInTheDocument()
    }

    const current = row('dotnet10:1.0.0')
    expect(
      within(current).getByText('.NET 10 SDK + OpenCode'),
    ).toBeInTheDocument()
    expect(within(current).getByText(/1,5\s*ГБ/)).toBeInTheDocument()
    expect(within(current).getByText('13.12.2026')).toBeInTheDocument()
    expect(within(current).getByText('sha256:9f2c…')).toBeInTheDocument()
    expect(within(current).getByText('На машине')).toBeInTheDocument()
    expect(within(current).getByText('Опубликован')).toBeInTheDocument()
    expect(
      within(current).getByRole('button', { name: 'Импортировать' }),
    ).toHaveAttribute(
      'aria-description',
      'Шаблон этого выпуска уже есть на этой машине',
    )
    expect(
      within(current).getByRole('button', { name: 'Импортировать' }),
    ).toBeDisabled()
    expect(
      within(current).getByRole('button', {
        name: 'Использовать без загрузки',
      }),
    ).toHaveAttribute(
      'aria-description',
      'Шаблон этого выпуска уже есть на этой машине',
    )
    expect(
      within(current).getByRole('button', {
        name: 'Использовать без загрузки',
      }),
    ).toBeDisabled()

    const old = row('dotnet10:0.9.0')
    expect(within(old).getByText('Нет на машине')).toBeInTheDocument()
    expect(within(old).queryByText('Опубликован')).not.toBeInTheDocument()
    expect(
      within(old).getByRole('button', { name: 'Импортировать' }),
    ).toHaveAttribute('aria-description', 'Импортировать выпуск dotnet10 0.9.0')
    expect(
      within(old).getByRole('button', { name: 'Импортировать' }),
    ).toBeEnabled()
  })

  it('ищет по имени, версии и названию; обновляет каталог кнопкой', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    const catalogSpy = vi.spyOn(api, 'catalog').mockResolvedValue(catalog())
    renderPage()

    await screen.findByRole('heading', { name: 'Каталог: Корпоративный Nexus' })
    const search = screen.getByLabelText('Поиск по каталогу')
    await user.type(search, 'corp-oc')
    expect(row('corp-oc:1.0.0')).toBeInTheDocument()
    expect(
      document.querySelector('[data-catalog-item="dotnet10:1.0.0"]'),
    ).toBeNull()

    await user.clear(search)
    await user.type(search, '0.9.0')
    expect(row('dotnet10:0.9.0')).toBeInTheDocument()
    expect(
      document.querySelector('[data-catalog-item="dotnet10:1.0.0"]'),
    ).toBeNull()

    await user.clear(search)
    await user.type(search, 'не найдено')
    expect(screen.getByText('Ничего не найдено')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Сбросить поиск' }))
    expect(
      await screen.findByText('.NET 10 SDK + OpenCode'),
    ).toBeInTheDocument()

    const callsBefore = catalogSpy.mock.calls.length
    await user.click(screen.getByRole('button', { name: 'Обновить' }))
    await waitFor(() => {
      expect(catalogSpy.mock.calls.length).toBeGreaterThan(callsBefore)
    })
  })

  it('показывает ход чтения каталога по событию и убирает его после ответа', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    let resolveCatalog: (value: StoreCatalog) => void = () => {}
    const pending = new Promise<StoreCatalog>((resolve) => {
      resolveCatalog = resolve
    })
    vi.spyOn(api, 'catalog').mockReturnValue(pending)
    const catalogProgressBus = new StoreCatalogProgressBus()
    renderPage('corp-nexus', {
      catalogProgressBus,
    } as unknown as EventBridge)

    await screen.findByRole('heading', { name: 'Каталог: Корпоративный Nexus' })
    expect(screen.getByRole('status')).toBeInTheDocument()

    act(() => {
      catalogProgressBus.publish({
        store: 'corp-nexus',
        repositories: 2,
        total: 5,
      })
    })
    expect(screen.getByText('2 из 5')).toBeInTheDocument()

    act(() => {
      catalogProgressBus.publish({
        store: 'other',
        repositories: 9,
        total: 9,
      })
    })
    expect(screen.getByText('2 из 5')).toBeInTheDocument()

    act(() => {
      catalogProgressBus.publish({
        store: 'corp-nexus',
        repositories: 5,
        total: null,
      })
    })
    expect(screen.getByText('Репозиториев прочитано: 5')).toBeInTheDocument()

    act(() => {
      resolveCatalog(catalog())
    })
    expect(
      await screen.findByText('.NET 10 SDK + OpenCode'),
    ).toBeInTheDocument()
    expect(screen.queryByText('Репозиториев прочитано: 5')).toBeNull()
  })

  it('пустой каталог и ошибка чтения с повтором', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    const catalogSpy = vi
      .spyOn(api, 'catalog')
      .mockRejectedValueOnce(new ApiError(502, errorBody('store.unreachable')))
      .mockResolvedValueOnce(catalog([]))
    renderPage()

    expect(
      await screen.findByText('Не удалось прочитать каталог хранилища'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Хранилище недоступно: проверьте адрес, сеть и прокси'),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByText('Каталог пуст')).toBeInTheDocument()
    expect(catalogSpy).toHaveBeenCalledTimes(2)
  })

  it('401 при чтении каталога: «Обновить пароль» сохраняет пароль и перечитывает каталог', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    let unauthorized = true
    const catalogSpy = vi.spyOn(api, 'catalog').mockImplementation(async () => {
      if (unauthorized) {
        throw new ApiError(502, errorBody('store.unauthorized'))
      }
      return catalog([ITEM_DOTNET])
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
    renderPage()

    expect(
      await screen.findByText('Не удалось прочитать каталог хранилища'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Хранилище не приняло учётные данные: проверьте вход и права доступа',
      ),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Обновить пароль' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Обновить пароль хранилища «Корпоративный Nexus»',
    })
    expect(await within(dialog).findByText('sbx-deploy')).toBeInTheDocument()
    await user.type(
      await within(dialog).findByLabelText(/^Новый пароль/),
      'new-pass-MARKER',
    )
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
    expect(
      await screen.findByText('.NET 10 SDK + OpenCode'),
    ).toBeInTheDocument()
    expect(catalogSpy.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(
      screen.queryByDisplayValue('new-pass-MARKER'),
    ).not.toBeInTheDocument()
  })

  it('в демо-режиме поясняет и скрывает действия импорта', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(true))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'catalog').mockResolvedValue(catalog())
    renderPage()

    expect(
      await screen.findByText('.NET 10 SDK + OpenCode'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Демо-режим: импорт выпусков недоступен без настоящего sbx.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Импортировать' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Использовать без загрузки' }),
    ).not.toBeInTheDocument()
  })
})

describe('StoreCatalogPage — импорт', () => {
  it('подтверждает импорт, показывает ошибку store.already_present карточкой', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'catalog').mockResolvedValue(catalog())
    const fetchSpy = vi
      .spyOn(api, 'fetchFromStore')
      .mockRejectedValue(new ApiError(409, errorBody('store.already_present')))
    renderPage()

    await screen.findByRole('heading', { name: 'Каталог: Корпоративный Nexus' })
    await user.click(
      within(row('dotnet10:0.9.0')).getByRole('button', {
        name: 'Импортировать',
      }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Импортировать выпуск dotnet10 0.9.0?',
    })
    expect(dialog).toHaveTextContent(
      'Выпуск будет скачан из хранилища «Корпоративный Nexus» и загружен как шаблон на этой машине.',
    )
    expect(dialog).toHaveTextContent('nexus.corp.local:8443/sbx/dotnet10:0.9.0')
    expect(dialog).toHaveTextContent(/Шаблон — это готовая файловая система/)
    expect(fetchSpy).not.toHaveBeenCalled()

    await user.click(
      within(dialog).getByRole('button', { name: 'Импортировать' }),
    )
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith('corp-nexus', {
        image: 'dotnet10',
        version: '0.9.0',
      })
    })
    expect(
      await within(dialog).findByText('Не удалось запустить импорт'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Шаблон этого выпуска уже есть на этой машине'),
    ).toBeInTheDocument()
  })

  it('показывает прогресс операции с байтами и отменой', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'catalog').mockResolvedValue(catalog())
    const running = operation('op-fetch-cancel', 'running', {
      steps: [
        step('download', 'running'),
        step('verify', 'pending'),
        step('load', 'pending'),
        step('image', 'pending'),
      ],
      progress: {
        done: 1024,
        total: 4096,
        unit: 'bytes',
        rate: 2048,
      },
      cancellable: true,
    })
    const cancelling = {
      ...running,
      status: 'cancelling' as const,
      cancellable: false,
    }
    const interrupted = operation('op-fetch-cancel', 'interrupted', {
      steps: running.steps,
      cancellable: false,
    })
    vi.spyOn(api, 'fetchFromStore').mockResolvedValue(running)
    const getOperation = vi
      .spyOn(api, 'getOperation')
      .mockResolvedValueOnce(running)
      .mockResolvedValue(interrupted)
    const cancelOperation = vi
      .spyOn(api, 'cancelOperation')
      .mockResolvedValue(cancelling)
    renderPage()

    await screen.findByRole('heading', { name: 'Каталог: Корпоративный Nexus' })
    await user.click(
      within(row('dotnet10:0.9.0')).getByRole('button', {
        name: 'Импортировать',
      }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Импортировать выпуск dotnet10 0.9.0?',
    })
    await user.click(
      within(dialog).getByRole('button', { name: 'Импортировать' }),
    )

    const panel = await screen.findByTestId('catalog-operation-status')
    expect(
      within(panel).getByText('Импортирую dotnet10:0.9.0'),
    ).toBeInTheDocument()
    expect(within(panel).getByText('Скачивание выпуска')).toBeInTheDocument()
    expect(
      within(panel).getByText('Проверка суммы и паспорта'),
    ).toBeInTheDocument()
    expect(within(panel).getByText(/1\s*КБ из 4\s*КБ/)).toBeInTheDocument()
    expect(within(panel).getByText(/2\s*КБ\/с/)).toBeInTheDocument()
    expect(within(panel).getByRole('progressbar')).toHaveAttribute(
      'aria-valuenow',
      '25',
    )

    await user.click(within(panel).getByRole('button', { name: 'Отменить' }))
    await waitFor(() => {
      expect(cancelOperation).toHaveBeenCalledWith('op-fetch-cancel')
    })
    expect(await within(panel).findAllByText('прерывается')).not.toHaveLength(0)

    await waitFor(
      () => {
        expect(getOperation.mock.calls.length).toBeGreaterThanOrEqual(2)
      },
      { timeout: 3000 },
    )
    expect(await within(panel).findByText('Импорт прерван')).toBeInTheDocument()
    expect(within(panel).queryByRole('progressbar')).not.toBeInTheDocument()
    expect(
      within(panel).getByRole('button', { name: 'Закрыть' }),
    ).toBeInTheDocument()
  })

  it('при успехе показывает итог, ссылку на образ и перечитывает каталог', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    const catalogSpy = vi.spyOn(api, 'catalog').mockResolvedValue(catalog())
    const running = operation('op-fetch-ok', 'running', {
      steps: [step('download', 'running'), step('verify', 'pending')],
      progress: { done: 1024, total: 4096, unit: 'bytes', rate: null },
      cancellable: true,
    })
    const succeeded = operation('op-fetch-ok', 'succeeded', {
      steps: [step('download', 'succeeded'), step('verify', 'succeeded')],
      cancellable: false,
    })
    vi.spyOn(api, 'fetchFromStore').mockResolvedValue(running)
    vi.spyOn(api, 'getOperation')
      .mockResolvedValueOnce(running)
      .mockResolvedValue(succeeded)
    renderPage()

    await screen.findByRole('heading', { name: 'Каталог: Корпоративный Nexus' })
    await user.click(
      within(row('dotnet10:0.9.0')).getByRole('button', {
        name: 'Импортировать',
      }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Импортировать выпуск dotnet10 0.9.0?',
    })
    await user.click(
      within(dialog).getByRole('button', { name: 'Импортировать' }),
    )

    const panel = await screen.findByTestId('catalog-operation-status')
    expect(
      await within(panel).findByText(
        'Выпуск dotnet10:0.9.0 импортирован',
        {},
        { timeout: 3000 },
      ),
    ).toBeInTheDocument()
    const link = within(panel).getByRole('link', { name: 'Открыть образ' })
    expect(link).toHaveAttribute('href', '/images?image=dotnet10')
    expect(within(panel).queryByRole('progressbar')).not.toBeInTheDocument()
    await waitFor(() => {
      expect(catalogSpy.mock.calls.length).toBeGreaterThanOrEqual(2)
    })
  })

  it('в упрощённом режиме после импорта ведёт к профилю запуска — раздел «Образы» скрыт', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      ...(await api.getSettings()),
      simpleInterface: true,
    })
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'catalog').mockResolvedValue(catalog())
    const succeeded = operation('op-fetch-simple', 'succeeded', {
      steps: [step('download', 'succeeded'), step('verify', 'succeeded')],
      cancellable: false,
    })
    vi.spyOn(api, 'fetchFromStore').mockResolvedValue(succeeded)
    vi.spyOn(api, 'getOperation').mockResolvedValue(succeeded)
    renderPage()

    await screen.findByRole('heading', { name: 'Каталог: Корпоративный Nexus' })
    await user.click(
      within(row('dotnet10:0.9.0')).getByRole('button', {
        name: 'Импортировать',
      }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Импортировать выпуск dotnet10 0.9.0?',
    })
    await user.click(
      within(dialog).getByRole('button', { name: 'Импортировать' }),
    )

    const panel = await screen.findByTestId('catalog-operation-status')
    const link = await within(panel).findByRole('link', {
      name: 'Создать профиль запуска',
    })
    expect(link).toHaveAttribute('href', '/runs/new?image=dotnet10')
    expect(
      within(panel).queryByRole('link', { name: 'Открыть образ' }),
    ).toBeNull()
  })
})

describe('StoreCatalogPage — паспорт до импорта и «использовать без загрузки»', () => {
  it('подтверждение импорта показывает паспорт выпуска и источник', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'catalog').mockResolvedValue(catalog())
    vi.spyOn(api, 'releasePassport').mockResolvedValue(
      releasePassport(ITEM_OLD),
    )
    renderPage()

    await screen.findByRole('heading', { name: 'Каталог: Корпоративный Nexus' })
    await user.click(
      within(row('dotnet10:0.9.0')).getByRole('button', {
        name: 'Импортировать',
      }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Импортировать выпуск dotnet10 0.9.0?',
    })
    expect(
      await within(dialog).findByText('Паспорт выпуска'),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('opencode 2.5.0')).toBeInTheDocument()
    expect(within(dialog).getByText('4096')).toBeInTheDocument()
    expect(
      within(dialog).getByText('api.nuget.org, *.opencode.ai'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('DOTNET_CLI_TELEMETRY_OPTOUT'),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('Корпоративный Nexus')).toBeInTheDocument()
    expect(within(dialog).getByText(ITEM_OLD.reference)).toBeInTheDocument()
    expect(api.releasePassport).toHaveBeenCalledWith(
      'corp-nexus',
      'dotnet10',
      '0.9.0',
    )
    expect(
      within(dialog).getByRole('button', { name: 'Импортировать' }),
    ).toBeEnabled()
  })

  it('паспорт читается: скелет и «Читается паспорт…»', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'catalog').mockResolvedValue(catalog())
    vi.spyOn(api, 'releasePassport').mockReturnValue(
      new Promise<StoreReleasePassport>(() => {}),
    )
    renderPage()

    await screen.findByRole('heading', { name: 'Каталог: Корпоративный Nexus' })
    await user.click(
      within(row('dotnet10:0.9.0')).getByRole('button', {
        name: 'Импортировать',
      }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Импортировать выпуск dotnet10 0.9.0?',
    })
    expect(within(dialog).getByText('Читается паспорт…')).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Импортировать' }),
    ).toBeEnabled()
  })

  it('store.passport_unavailable — честная строка, импорт доступен', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'catalog').mockResolvedValue(catalog())
    vi.spyOn(api, 'releasePassport').mockRejectedValue(
      new ApiError(
        404,
        errorBody('store.passport_unavailable', {
          store: 'corp-nexus',
          image: 'dotnet10',
          version: '0.9.0',
          reason: 'missing',
        }),
      ),
    )
    renderPage()

    await screen.findByRole('heading', { name: 'Каталог: Корпоративный Nexus' })
    await user.click(
      within(row('dotnet10:0.9.0')).getByRole('button', {
        name: 'Импортировать',
      }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Импортировать выпуск dotnet10 0.9.0?',
    })
    expect(
      await within(dialog).findByText(
        'Паспорт выпуска будет прочитан после загрузки',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Импортировать' }),
    ).toBeEnabled()
  })

  it('«использовать без загрузки»: подтверждение, вызов и итог «Открыть образ»', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    const catalogSpy = vi.spyOn(api, 'catalog').mockResolvedValue(catalog())
    vi.spyOn(api, 'releasePassport').mockResolvedValue(
      releasePassport(ITEM_OLD),
    )
    const useRelease = vi.spyOn(api, 'useRelease').mockResolvedValue({
      store: 'corp-nexus',
      image: 'dotnet10',
      version: '0.9.0',
      reference: ITEM_OLD.reference,
      digest: ITEM_OLD.digest,
      created: true,
      updated: false,
      warnings: [
        {
          code: 'registry.launch_record_failed',
          params: { image: 'dotnet10', version: '0.9.0', store: 'corp-nexus' },
        },
      ],
    })
    renderPage()

    await screen.findByRole('heading', { name: 'Каталог: Корпоративный Nexus' })
    await user.click(
      within(row('dotnet10:0.9.0')).getByRole('button', {
        name: 'Использовать без загрузки',
      }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Использовать выпуск dotnet10 0.9.0 без загрузки?',
    })
    expect(dialog).toHaveTextContent(
      'Запись образа будет создана в библиотеке по паспорту выпуска из хранилища «Корпоративный Nexus».',
    )
    expect(
      await within(dialog).findByText('opencode 2.5.0'),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('sha256:41aa…')).toBeInTheDocument()
    await user.click(
      within(dialog).getByRole('button', { name: 'Использовать' }),
    )

    await waitFor(() =>
      expect(useRelease).toHaveBeenCalledWith('corp-nexus', {
        image: 'dotnet10',
        version: '0.9.0',
      }),
    )
    // Побочная запись не сохранена — предупреждение рядом с успехом (СИСТ-2)
    expect(
      await screen.findByText(
        'Образ dotnet10:0.9.0 создан, запись о запуске в хранилище corp-nexus не сохранена',
      ),
    ).toBeInTheDocument()
    expect(
      await screen.findByText('Образ dotnet10:0.9.0 создан по выпуску'),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Открыть образ' })).toHaveAttribute(
      'href',
      '/images?image=dotnet10',
    )
    await waitFor(() => {
      expect(catalogSpy.mock.calls.length).toBeGreaterThanOrEqual(2)
    })
  })

  it('файловое хранилище: кнопки «использовать без загрузки» нет', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS, BACKUP])
    vi.spyOn(api, 'catalog').mockResolvedValue({
      store: 'backup-tars',
      checkedAt: '2026-12-16T10:00:00.000Z',
      items: [ITEM_OLD],
    })
    renderPage('backup-tars')

    await screen.findByRole('heading', { name: 'Каталог: Резервные тары' })
    const old = row('dotnet10:0.9.0')
    expect(
      within(old).getByRole('button', { name: 'Импортировать' }),
    ).toBeEnabled()
    expect(
      within(old).queryByRole('button', { name: 'Использовать без загрузки' }),
    ).toBeNull()
  })
})
