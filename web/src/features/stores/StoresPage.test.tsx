// Тесты экрана «Хранилища» (SC-31, T-3.1.11): список подключений с видом,
// адресом, состоянием входа и числом выпусков; пустое состояние, ошибка с
// повтором, демо-режим, удаление с подтверждением и карточка ошибки
// store.credential_failed.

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
  DocumentEnvelope,
  ErrorBody,
  Operation,
  StoreDocument,
  StoreSummary,
  SystemStatus,
} from '@/shared/api/contracts'

import { StoresPage } from '@/pages/stores'

const NEXUS: StoreSummary = {
  id: 'corp-nexus',
  title: 'Корпоративный Nexus',
  kind: 'oci',
  endpoint: 'nexus.corp.local:8443',
  namespace: 'sbx',
  pathPrefix: '/repository/sbx-templates',
  auth: { method: 'credentials', username: 'sbx-deploy' },
  baseHash: 'h-nexus',
  ca: 'corp-root-ca',
  file: null,
  publicationCount: 3,
  credentialPresent: true,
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

const NOW = '2026-12-16T10:00:00.000Z'

function envelope(document: StoreDocument, hash: string): DocumentEnvelope {
  return {
    document: document as unknown as Record<string, unknown>,
    hash,
    modifiedAt: NOW,
  }
}

function checkOperation(id: string, object: string): Operation {
  return {
    id,
    type: 'store.check',
    status: 'succeeded',
    title: { code: 'op.store.check', params: {} },
    object,
    queueClass: `store:${object}`,
    createdAt: NOW,
    startedAt: NOW,
    finishedAt: NOW,
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <StoresPage />
      </QueryClientProvider>
    ),
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/operations/$id',
        component: () => null,
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/distribution/stores/$storeId',
        component: () => null,
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/library',
        component: () => null,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return { client }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('StoresPage — список', () => {
  it('показывает подключения: вид, адрес, вход, число выпусков и действия', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([
      NEXUS,
      BACKUP,
      {
        ...NEXUS,
        id: 'no-key',
        title: 'Без ключа',
        auth: { method: 'credentials' },
        credentialPresent: false,
        publicationCount: 0,
      },
      {
        ...NEXUS,
        id: 'unknown-key',
        title: 'Неизвестный ключ',
        auth: { method: 'credentials' },
        credentialPresent: null,
        publicationCount: 0,
      },
    ])
    renderPage()

    expect(
      await screen.findByRole('heading', { name: 'Хранилища', level: 1 }),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Подключения к реестрам образов и файловым хранилищам/),
    ).toBeInTheDocument()

    const nexus = await screen.findByRole('article', {
      name: 'Хранилище: Корпоративный Nexus',
    })
    expect(nexus).toHaveAttribute('data-store-id', 'corp-nexus')
    expect(within(nexus).getByText('corp-nexus')).toBeInTheDocument()
    expect(within(nexus).getByText('Реестр OCI')).toBeInTheDocument()
    expect(nexus).toHaveTextContent('nexus.corp.local:8443')
    expect(nexus).toHaveTextContent('sbx')
    expect(nexus).toHaveTextContent('/repository/sbx-templates')
    expect(nexus).toHaveTextContent('corp-root-ca')
    expect(within(nexus).getByText('Учётные данные заданы')).toBeInTheDocument()
    expect(nexus).toHaveTextContent('Образов')
    expect(nexus).toHaveTextContent('3')
    expect(
      within(nexus).getByRole('link', { name: 'Каталог' }),
    ).toHaveAttribute('href', '/distribution/stores/corp-nexus')
    expect(
      within(nexus).getByRole('button', { name: 'Проверить' }),
    ).toBeInTheDocument()
    expect(
      within(nexus).getByRole('button', { name: /Изменить/ }),
    ).toBeInTheDocument()
    expect(
      within(nexus).getByRole('button', { name: /Удалить/ }),
    ).toBeInTheDocument()

    const backup = screen.getByRole('article', {
      name: 'Хранилище: Резервные тары',
    })
    expect(
      within(backup).getByText('Файловое хранилище · Nexus raw'),
    ).toBeInTheDocument()
    expect(within(backup).getByText('Без входа')).toBeInTheDocument()
    expect(within(backup).getByText('Анонимный доступ')).toBeInTheDocument()
    expect(backup).toHaveTextContent('sbx-images')
    expect(backup).toHaveTextContent('6')

    const missing = screen.getByRole('article', {
      name: 'Хранилище: Без ключа',
    })
    expect(within(missing).getByText('Не заданы')).toBeInTheDocument()
    const unknown = screen.getByRole('article', {
      name: 'Хранилище: Неизвестный ключ',
    })
    expect(within(unknown).getByText('Неизвестно')).toBeInTheDocument()
  })

  it('пустое состояние объясняет назначение и предлагает добавить', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([])
    renderPage()

    expect(await screen.findByText('Хранилищ пока нет')).toBeInTheDocument()
    expect(
      screen.getByText(/реестр OCI или файловое хранилище/),
    ).toBeInTheDocument()
    expect(
      screen.getAllByRole('button', { name: /Добавить хранилище/ }),
    ).toHaveLength(1)
  })

  it('ошибка чтения списка показывается карточкой с повтором', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    const list = vi
      .spyOn(api, 'listStores')
      .mockRejectedValueOnce(new ApiError(500, errorBody('api.unknown')))
      .mockResolvedValueOnce([NEXUS])
    renderPage()

    expect(
      await screen.findByText('Не удалось прочитать хранилища'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(
      await screen.findByRole('article', {
        name: 'Хранилище: Корпоративный Nexus',
      }),
    ).toBeInTheDocument()
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('в демо-режиме показывает пояснение и скрывает изменения, список остаётся', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(true))
    vi.spyOn(api, 'listStores').mockResolvedValue([BACKUP])
    renderPage()

    expect(await screen.findByText('Резервные тары')).toBeInTheDocument()
    expect(
      screen.getByText(
        /Демо-режим: добавление, изменение и удаление хранилищ недоступны/,
      ),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /Добавить хранилище/ }),
    ).not.toBeInTheDocument()
    const backup = screen.getByRole('article', {
      name: 'Хранилище: Резервные тары',
    })
    expect(
      within(backup).queryByRole('button', { name: /Изменить/ }),
    ).not.toBeInTheDocument()
    expect(
      within(backup).queryByRole('button', { name: /Удалить/ }),
    ).not.toBeInTheDocument()
    expect(
      within(backup).getByRole('button', { name: 'Проверить' }),
    ).toBeInTheDocument()
  })
})

describe('StoresPage — удаление', () => {
  it('подтверждает удаление, поясняет сохранность файлов и перечитывает список', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    const list = vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    const remove = vi.spyOn(api, 'deleteStore').mockResolvedValue(undefined)
    renderPage()

    const nexus = await screen.findByRole('article', {
      name: 'Хранилище: Корпоративный Nexus',
    })
    await user.click(within(nexus).getByRole('button', { name: /Удалить/ }))

    const dialog = await screen.findByRole('dialog', {
      name: 'Удалить подключение хранилища «Корпоративный Nexus»?',
    })
    expect(dialog).toHaveTextContent(
      'Подключение будет удалено из библиотеки. Ключ реестра в sbx и в хранилище учётных данных ОС будет удалён.',
    )
    expect(dialog).toHaveTextContent(
      'Файлы и образы в самом хранилище не затрагиваются',
    )
    expect(remove).not.toHaveBeenCalled()

    await user.click(
      within(dialog).getByRole('button', { name: 'Удалить подключение' }),
    )
    await waitFor(() => {
      expect(remove).toHaveBeenCalledWith('corp-nexus')
    })
    expect(
      await screen.findByText(
        'Подключение хранилища «Корпоративный Nexus» удалено',
      ),
    ).toBeInTheDocument()
    await waitFor(() => {
      expect(list.mock.calls.length).toBeGreaterThanOrEqual(2)
    })
  })

  it('ошибка store.credential_failed показывается карточкой с подсказкой', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'deleteStore').mockRejectedValue(
      new ApiError(500, {
        code: 'store.credential_failed',
        params: { reason: 'sbx_unavailable' },
        technical: 'store credential sbx failed',
        details: [],
        hints: ['store.hint.credential_failed'],
        output: '',
      }),
    )
    renderPage()

    const nexus = await screen.findByRole('article', {
      name: 'Хранилище: Корпоративный Nexus',
    })
    await user.click(within(nexus).getByRole('button', { name: /Удалить/ }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Удалить подключение хранилища «Корпоративный Nexus»?',
    })
    await user.click(
      within(dialog).getByRole('button', { name: 'Удалить подключение' }),
    )

    expect(
      await screen.findByText('Не удалось удалить подключение хранилища'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Не удалось сохранить учётные данные хранилища'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Хранилище ключей sbx недоступно'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        /Проверьте вход в sbx \(sbx login\) и доступность хранилища учётных данных/,
      ),
    ).toBeInTheDocument()
  })
})

describe('StoresPage — проверка после сохранения', () => {
  it('после создания открывается проверка соединения; «Изменить» открывает форму правки', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    let stores: StoreSummary[] = []
    vi.spyOn(api, 'listStores').mockImplementation(async () => stores)
    vi.spyOn(api, 'listCertificates').mockResolvedValue([])
    const createdDocument: StoreDocument = {
      schema: 1,
      title: 'Новое хранилище',
      kind: 'oci',
      endpoint: 'nexus.corp.local',
      namespace: 'sbx',
      auth: { method: 'credentials', username: 'sbx-deploy' },
    }
    const save = vi
      .spyOn(api, 'saveStore')
      .mockImplementation(async (id, document) => {
        const saved: StoreDocument = document as StoreDocument
        stores = [
          {
            id,
            title: saved.title,
            kind: saved.kind,
            endpoint: saved.endpoint,
            namespace: saved.namespace,
            pathPrefix: saved.pathPrefix ?? null,
            ca: saved.ca ?? null,
            file: saved.file ?? null,
            auth: saved.auth,
            publicationCount: 0,
            credentialPresent: true,
            baseHash: 'h-new',
          },
        ]
        return envelope(saved, 'h-new')
      })
    const check = vi
      .spyOn(api, 'checkStore')
      .mockResolvedValue(checkOperation('op-check-new', 'novoe-khranilishche'))
    vi.spyOn(api, 'getStore').mockResolvedValue(
      envelope(createdDocument, 'h-new'),
    )
    renderPage()

    expect(await screen.findByText('Хранилищ пока нет')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Добавить хранилище/ }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Новое хранилище',
    })
    await user.type(
      within(dialog).getByLabelText(/^Название/),
      'Новое хранилище',
    )
    await user.type(within(dialog).getByLabelText(/^Адрес/), 'nexus.corp.local')
    await user.type(within(dialog).getByLabelText(/^Логин/), 'sbx-deploy')
    await user.type(within(dialog).getByLabelText(/^Пароль/), 's3cr3t-MARKER')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))

    const checkDialog = await screen.findByRole('dialog', {
      name: 'Проверка соединения: Новое хранилище',
    })
    expect(save).toHaveBeenCalledWith(
      'novoe-khranilishche',
      createdDocument,
      undefined,
      's3cr3t-MARKER',
    )
    expect(check).toHaveBeenCalledWith('novoe-khranilishche')
    expect(
      screen.getByText('Хранилище «Новое хранилище» сохранено'),
    ).toBeInTheDocument()

    await user.click(
      within(checkDialog).getByRole('button', { name: 'Изменить' }),
    )
    expect(
      screen.queryByRole('dialog', {
        name: 'Проверка соединения: Новое хранилище',
      }),
    ).not.toBeInTheDocument()
    const editDialog = await screen.findByRole('dialog', {
      name: 'Хранилище: Новое хранилище',
    })
    const idInput = await within(editDialog).findByLabelText('Идентификатор')
    expect(idInput).toHaveValue('novoe-khranilishche')
    expect(idInput).toBeDisabled()
  })

  it('при правке существующего хранилища проверка соединения не запускается', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'listCertificates').mockResolvedValue([])
    const document: StoreDocument = {
      schema: 1,
      title: 'Корпоративный Nexus',
      kind: 'oci',
      endpoint: 'nexus.corp.local:8443',
      namespace: 'sbx',
      pathPrefix: '/repository/sbx-templates',
      auth: { method: 'credentials', username: 'sbx-deploy' },
      ca: 'corp-root-ca',
    }
    vi.spyOn(api, 'getStore').mockResolvedValue(envelope(document, 'h-nexus'))
    const save = vi
      .spyOn(api, 'saveStore')
      .mockResolvedValue(envelope(document, 'h-nexus-2'))
    const check = vi.spyOn(api, 'checkStore')
    renderPage()

    const nexus = await screen.findByRole('article', {
      name: 'Хранилище: Корпоративный Nexus',
    })
    await user.click(within(nexus).getByRole('button', { name: /Изменить/ }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Хранилище: Корпоративный Nexus',
    })
    await within(dialog).findByLabelText('Идентификатор')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))

    await waitFor(() => {
      expect(save).toHaveBeenCalled()
    })
    expect(
      await screen.findByText('Хранилище «Корпоративный Nexus» сохранено'),
    ).toBeInTheDocument()
    expect(check).not.toHaveBeenCalled()
    expect(
      screen.queryByRole('dialog', { name: /Проверка соединения/ }),
    ).not.toBeInTheDocument()
  })
})

describe('StoresPage — нечитаемые файлы библиотеки', () => {
  it('показывает предупреждение со ссылкой на «Библиотеку»', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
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
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    const base = await api.currentLibrary()
    vi.spyOn(api, 'currentLibrary').mockResolvedValue({
      ...base,
      brokenCount: 0,
    })
    renderPage()

    expect(
      await screen.findByRole('article', {
        name: 'Хранилище: Корпоративный Nexus',
      }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'Открыть «Библиотеку»' }),
    ).not.toBeInTheDocument()
  })
})

const COMPANY_PREVIEW = {
  found: true,
  storeId: 'corp-nexus',
  title: 'Профиль компании «Демо»',
  version: '2027.01',
  updatedAt: '2027-01-01T10:00:00Z',
  digest: 'sha256:demo',
  changes: [
    {
      id: 'sbx.proxy',
      current: '',
      target: 'http://proxy.corp.example:8080',
      changed: true,
    },
  ],
  applied: false,
}

function mockNewStoreCreation() {
  vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
  let stores: StoreSummary[] = []
  vi.spyOn(api, 'listStores').mockImplementation(async () => stores)
  vi.spyOn(api, 'listCertificates').mockResolvedValue([])
  const createdDocument: StoreDocument = {
    schema: 1,
    title: 'Новое хранилище',
    kind: 'oci',
    endpoint: 'nexus.corp.local',
    namespace: 'sbx',
    auth: { method: 'credentials', username: 'sbx-deploy' },
  }
  vi.spyOn(api, 'saveStore').mockImplementation(async (id, document) => {
    const saved: StoreDocument = document as StoreDocument
    stores = [
      {
        id,
        title: saved.title,
        kind: saved.kind,
        endpoint: saved.endpoint,
        namespace: saved.namespace,
        pathPrefix: saved.pathPrefix ?? null,
        ca: saved.ca ?? null,
        file: saved.file ?? null,
        auth: saved.auth,
        publicationCount: 0,
        credentialPresent: true,
        baseHash: 'h-new',
      },
    ]
    return envelope(saved, 'h-new')
  })
  vi.spyOn(api, 'checkStore').mockResolvedValue(
    checkOperation('op-check-new', 'novoe-khranilishche'),
  )
  vi.spyOn(api, 'getStore').mockResolvedValue(
    envelope(createdDocument, 'h-new'),
  )
}

async function createStoreInPage(
  user: ReturnType<typeof userEvent.setup>,
): Promise<void> {
  await screen.findByText('Хранилищ пока нет')
  await user.click(screen.getByRole('button', { name: /Добавить хранилище/ }))
  const dialog = await screen.findByRole('dialog', {
    name: 'Новое хранилище',
  })
  await user.type(within(dialog).getByLabelText(/^Название/), 'Новое хранилище')
  await user.type(within(dialog).getByLabelText(/^Адрес/), 'nexus.corp.local')
  await user.type(within(dialog).getByLabelText(/^Логин/), 'sbx-deploy')
  await user.type(within(dialog).getByLabelText(/^Пароль/), 's3cr3t-MARKER')
  await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
}

describe('StoresPage — профиль компании (T-3.14.16)', () => {
  it('действие «Профиль компании…» на карточке открывает предпросмотр', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    const preview = vi
      .spyOn(api, 'getCompanyProfilePreview')
      .mockResolvedValue(COMPANY_PREVIEW)
    renderPage()

    const nexus = await screen.findByRole('article', {
      name: 'Хранилище: Корпоративный Nexus',
    })
    await user.click(
      within(nexus).getByRole('button', { name: 'Профиль компании…' }),
    )

    expect(
      await screen.findByRole('dialog', { name: 'Профиль компании' }),
    ).toBeInTheDocument()
    expect(preview).toHaveBeenCalledWith('corp-nexus')
    expect(await screen.findByText('Что изменится')).toBeInTheDocument()
    expect(screen.getByText('Прокси')).toBeInTheDocument()
  })

  it('после сохранения хранилища с профилем открывается предпросмотр', async () => {
    const user = userEvent.setup()
    mockNewStoreCreation()
    const profile = vi.spyOn(api, 'getCompanyProfile').mockResolvedValue({
      found: true,
      title: 'Профиль компании «Демо»',
      version: '2027.01',
      updatedAt: '2027-01-01T10:00:00Z',
      digest: 'sha256:demo',
    })
    const preview = vi
      .spyOn(api, 'getCompanyProfilePreview')
      .mockResolvedValue({
        ...COMPANY_PREVIEW,
        storeId: 'novoe-khranilishche',
      })
    renderPage()

    await createStoreInPage(user)
    // Проверка соединения прошла — поверх страницы открывается предпросмотр
    expect(
      await screen.findByRole('dialog', { name: 'Профиль компании' }),
    ).toBeInTheDocument()
    expect(profile).toHaveBeenCalledWith('novoe-khranilishche')
    expect(preview).toHaveBeenCalledWith('novoe-khranilishche')
    expect(await screen.findByText('Что изменится')).toBeInTheDocument()
  })

  it('профиля нет — после сохранения остаётся только проверка соединения', async () => {
    const user = userEvent.setup()
    mockNewStoreCreation()
    const profile = vi.spyOn(api, 'getCompanyProfile').mockResolvedValue({
      found: false,
      title: null,
      version: null,
      updatedAt: null,
      digest: null,
    })
    const preview = vi.spyOn(api, 'getCompanyProfilePreview')
    renderPage()

    await createStoreInPage(user)
    expect(
      await screen.findByRole('dialog', {
        name: 'Проверка соединения: Новое хранилище',
      }),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(profile).toHaveBeenCalledWith('novoe-khranilishche'),
    )
    expect(preview).not.toHaveBeenCalled()
    expect(
      screen.queryByRole('dialog', { name: 'Профиль компании' }),
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('dialog', {
        name: 'Проверка соединения: Новое хранилище',
      }),
    ).toBeInTheDocument()
  })
})
