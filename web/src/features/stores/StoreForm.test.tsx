// Тесты формы хранилища (T-3.1.11): создание OCI-реестра с ключом и
// сертификатом, создание файлового анонимного хранилища без ключа, правка с
// baseHash и «новым ключом», конфликт library.file_changed с перечитыванием,
// ошибки library.validation_failed у полей, store.credential_failed карточкой
// и ручной ввод сертификата, если список недоступен.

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
  CertificateView,
  DocumentEnvelope,
  ErrorBody,
  StoreDocument,
  StoreSummary,
  SystemStatus,
} from '@/shared/api/contracts'

import { StoresPage } from '@/pages/stores'

const CERT: CertificateView = {
  name: 'demo-ca',
  chain: [],
  firstNotBefore: '2026-12-15T00:00:00.000Z',
  lastNotAfter: '2126-12-15T00:00:00.000Z',
  daysLeft: 36500,
  expiresSoon: false,
  expired: false,
  usedBy: { images: [], providers: [] },
  problem: null,
}

const NEXUS: StoreSummary = {
  id: 'corp-nexus',
  title: 'Корпоративный Nexus',
  kind: 'oci',
  endpoint: 'nexus.corp.local:8443',
  namespace: 'sbx',
  auth: { method: 'credentials', username: 'sbx-deploy' },
  baseHash: 'h1',
  pathPrefix: null,
  ca: null,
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
  auth: { method: 'anonymous' },
  baseHash: 'h-file',
  pathPrefix: null,
  ca: null,
  file: { type: 'nexus-raw', repository: 'sbx-images' },
  publicationCount: 6,
  credentialPresent: false,
}

const NEXUS_DOCUMENT: StoreDocument = {
  schema: 1,
  title: 'Корпоративный Nexus',
  kind: 'oci',
  endpoint: 'nexus.corp.local:8443',
  namespace: 'sbx',
  auth: { method: 'credentials', username: 'sbx-deploy' },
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

function envelope(document: StoreDocument, hash: string): DocumentEnvelope {
  return {
    document: document as unknown as Record<string, unknown>,
    hash,
    modifiedAt: '2026-12-16T10:00:00.000Z',
  }
}

function errorBody(code: string, extra: Partial<ErrorBody> = {}): ErrorBody {
  return {
    code,
    params: {},
    technical: code,
    details: [],
    hints: [],
    output: '',
    ...extra,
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
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return { client }
}

async function openCreate(user: ReturnType<typeof userEvent.setup>) {
  const buttons = await screen.findAllByRole('button', {
    name: /Добавить хранилище/,
  })
  await user.click(buttons[0] as HTMLElement)
  return screen.findByRole('dialog', { name: 'Новое хранилище' })
}

async function openEdit(
  user: ReturnType<typeof userEvent.setup>,
  title = 'Корпоративный Nexus',
) {
  const card = await screen.findByRole('article', {
    name: `Хранилище: ${title}`,
  })
  await user.click(within(card).getByRole('button', { name: /Изменить/ }))
  return screen.findByRole('dialog', { name: `Хранилище: ${title}` })
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('StoreForm — создание', () => {
  it('собирает документ OCI-реестра, передаёт ключ и выбирает сертификат', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'listCertificates').mockResolvedValue([CERT])
    const expected: StoreDocument = {
      schema: 1,
      title: 'Корпоративный OCI',
      kind: 'oci',
      endpoint: 'nexus.corp.local:8443',
      namespace: 'sbx',
      pathPrefix: '/repository/sbx-templates',
      auth: { method: 'credentials', username: 'sbx-deploy' },
      ca: 'demo-ca',
    }
    const save = vi
      .spyOn(api, 'saveStore')
      .mockResolvedValue(envelope(expected, 'h-new'))
    renderPage()

    const dialog = await openCreate(user)
    const saveButton = () =>
      within(dialog).getByRole('button', { name: 'Сохранить' })
    expect(saveButton()).toBeDisabled()

    const idInput = within(dialog).getByLabelText('Идентификатор')
    await user.type(idInput, 'Bad_Name')
    expect(
      within(dialog).getByText(
        'Идентификатор не подходит: нужно 2–41 символ из латинских букв, цифр и дефисов',
      ),
    ).toBeInTheDocument()
    expect(saveButton()).toBeDisabled()
    await user.clear(idInput)
    await user.type(idInput, 'corp-oci')

    await user.type(
      within(dialog).getByLabelText('Название'),
      'Корпоративный OCI',
    )
    await user.type(
      within(dialog).getByLabelText('Адрес'),
      'nexus.corp.local:8443',
    )
    await user.type(within(dialog).getByLabelText('Пространство имён'), 'sbx')
    await user.type(
      within(dialog).getByLabelText('Префикс пути'),
      '/repository/sbx-templates',
    )

    const caSelect = within(dialog).getByLabelText(
      'Сертификат центра сертификации',
    )
    await within(dialog).findByRole('option', { name: 'demo-ca' })
    await user.selectOptions(caSelect, 'demo-ca')

    await user.type(
      within(dialog).getByLabelText('Имя пользователя'),
      'sbx-deploy',
    )
    const secretInput = within(dialog).getByLabelText('Ключ или пароль')
    expect(secretInput).toHaveAttribute('type', 'password')
    await user.type(secretInput, 's3cr3t-MARKER')

    expect(saveButton()).toBeEnabled()
    await user.click(saveButton())

    await waitFor(() => {
      expect(save).toHaveBeenCalledWith(
        'corp-oci',
        expected,
        undefined,
        's3cr3t-MARKER',
      )
    })
    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: 'Новое хранилище' }),
      ).not.toBeInTheDocument()
    })
    expect(
      await screen.findByText('Хранилище «Корпоративный OCI» сохранено'),
    ).toBeInTheDocument()
    expect(screen.queryByDisplayValue('s3cr3t-MARKER')).not.toBeInTheDocument()
  })

  it('файловое хранилище: выбирает тип и репозиторий, анонимный вход скрывает ключ', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'listCertificates').mockResolvedValue([CERT])
    const expected: StoreDocument = {
      schema: 1,
      title: 'Резервные тары',
      kind: 'file',
      endpoint: 'https://nexus.corp.local',
      namespace: 'sbx',
      auth: { method: 'anonymous' },
      file: { type: 'webdav', repository: 'sbx-tars' },
    }
    const save = vi
      .spyOn(api, 'saveStore')
      .mockResolvedValue(envelope(expected, 'h-file'))
    renderPage()

    const dialog = await openCreate(user)
    expect(
      within(dialog).queryByLabelText('Тип файлового хранилища'),
    ).not.toBeInTheDocument()

    await user.type(
      within(dialog).getByLabelText('Идентификатор'),
      'backup-files',
    )
    await user.type(within(dialog).getByLabelText('Название'), 'Резервные тары')
    await user.selectOptions(
      within(dialog).getByLabelText('Вид хранилища'),
      'file',
    )
    await user.type(
      within(dialog).getByLabelText('Адрес'),
      'https://nexus.corp.local',
    )
    await user.type(within(dialog).getByLabelText('Пространство имён'), 'sbx')

    const typeSelect = within(dialog).getByLabelText('Тип файлового хранилища')
    expect(
      within(typeSelect).getByRole('option', { name: 'Nexus raw' }),
    ).toBeInTheDocument()
    expect(
      within(typeSelect).getByRole('option', { name: 'S3' }),
    ).toBeInTheDocument()
    expect(
      within(typeSelect).getByRole('option', { name: 'WebDAV' }),
    ).toBeInTheDocument()
    expect(
      within(typeSelect).getByRole('option', { name: 'HTTP' }),
    ).toBeInTheDocument()
    expect(
      within(typeSelect).getByRole('option', { name: 'GitHub Release' }),
    ).toBeInTheDocument()
    await user.selectOptions(typeSelect, 'webdav')
    await user.type(within(dialog).getByLabelText('Репозиторий'), 'sbx-tars')

    await user.selectOptions(
      within(dialog).getByLabelText('Способ входа'),
      'anonymous',
    )
    expect(
      within(dialog).queryByLabelText('Имя пользователя'),
    ).not.toBeInTheDocument()
    expect(
      within(dialog).queryByLabelText('Ключ или пароль'),
    ).not.toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'При анонимном входе сохранённый ключ и секрет реестра sbx будут удалены.',
      ),
    ).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => {
      expect(save).toHaveBeenCalledWith('backup-files', expected)
    })
    expect(save.mock.calls[0]).toHaveLength(2)
  })

  it('если список сертификатов не прочитан, сертификат вводится вручную', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'listCertificates').mockRejectedValue(
      new ApiError(500, errorBody('api.unknown')),
    )
    const expected: StoreDocument = {
      schema: 1,
      title: 'Ручной ЦС',
      kind: 'oci',
      endpoint: 'nexus.corp.local',
      namespace: 'sbx',
      auth: { method: 'credentials' },
      ca: 'manual-ca',
    }
    const save = vi
      .spyOn(api, 'saveStore')
      .mockResolvedValue(envelope(expected, 'h-ca'))
    renderPage()

    const dialog = await openCreate(user)
    expect(
      await within(dialog).findByText(
        /Не удалось прочитать список сертификатов — укажите имя сертификата вручную/,
      ),
    ).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('Идентификатор'), 'manual-ca')
    await user.type(within(dialog).getByLabelText('Название'), 'Ручной ЦС')
    await user.type(within(dialog).getByLabelText('Адрес'), 'nexus.corp.local')
    await user.type(within(dialog).getByLabelText('Пространство имён'), 'sbx')
    await user.type(
      within(dialog).getByLabelText('Сертификат центра сертификации'),
      'manual-ca',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => {
      expect(save).toHaveBeenCalledWith('manual-ca', expected)
    })
  })
})

describe('StoreForm — правка', () => {
  it('при правке идентификатор не меняется, пустой ключ не передаётся, основа передаётся', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'listCertificates').mockResolvedValue([CERT])
    vi.spyOn(api, 'getStore').mockResolvedValue(envelope(NEXUS_DOCUMENT, 'h1'))
    const updated: StoreDocument = {
      ...NEXUS_DOCUMENT,
      title: 'Корпоративный Nexus 2',
    }
    const save = vi
      .spyOn(api, 'saveStore')
      .mockResolvedValue(envelope(updated, 'h2'))
    renderPage()

    const dialog = await openEdit(user)
    const idInput = await within(dialog).findByLabelText('Идентификатор')
    expect(idInput).toHaveValue('corp-nexus')
    expect(idInput).toBeDisabled()
    const titleInput = within(dialog).getByLabelText('Название')
    await waitFor(() => {
      expect(titleInput).toHaveValue('Корпоративный Nexus')
    })
    const secretInput = within(dialog).getByLabelText('Новый ключ')
    expect(secretInput).toHaveValue('')
    expect(secretInput).toHaveAttribute('type', 'password')

    await user.clear(titleInput)
    await user.type(titleInput, 'Корпоративный Nexus 2')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => {
      expect(save).toHaveBeenCalledWith('corp-nexus', updated, 'h1')
    })
    expect(save.mock.calls[0]).toHaveLength(3)
    expect(
      await screen.findByText('Хранилище «Корпоративный Nexus 2» сохранено'),
    ).toBeInTheDocument()
  })

  it('заполненный новый ключ передаётся в secret; store.credential_failed — карточкой', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'listCertificates').mockResolvedValue([CERT])
    vi.spyOn(api, 'getStore').mockResolvedValue(envelope(NEXUS_DOCUMENT, 'h1'))
    const save = vi.spyOn(api, 'saveStore').mockRejectedValue(
      new ApiError(
        500,
        errorBody('store.credential_failed', {
          hints: ['store.hint.credential_failed'],
        }),
      ),
    )
    renderPage()

    const dialog = await openEdit(user)
    await within(dialog).findByLabelText('Идентификатор')
    await user.type(within(dialog).getByLabelText('Новый ключ'), 'new-secret')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))

    await waitFor(() => {
      expect(save).toHaveBeenCalledWith(
        'corp-nexus',
        NEXUS_DOCUMENT,
        'h1',
        'new-secret',
      )
    })
    expect(
      await within(dialog).findByText('Не удалось сохранить хранилище'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Не удалось получить или сохранить ключ хранилища в хранилище учётных данных ОС',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        /Проверьте вход в sbx \(sbx login\) и доступность хранилища учётных данных ОС/,
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('dialog', { name: 'Хранилище: Корпоративный Nexus' }),
    ).toBeInTheDocument()
  })

  it('library.file_changed показывает баннер с перечитыванием и новым baseHash', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'listCertificates').mockResolvedValue([CERT])
    const freshDocument: StoreDocument = {
      ...NEXUS_DOCUMENT,
      title: 'Обновлённый Nexus',
    }
    const getStore = vi
      .spyOn(api, 'getStore')
      .mockResolvedValueOnce(envelope(NEXUS_DOCUMENT, 'h1'))
      .mockResolvedValueOnce(envelope(freshDocument, 'h2'))
    const save = vi
      .spyOn(api, 'saveStore')
      .mockRejectedValueOnce(
        new ApiError(
          409,
          errorBody('library.file_changed', {
            params: { file: 'stores/corp-nexus.yaml' },
          }),
        ),
      )
      .mockResolvedValueOnce(envelope(freshDocument, 'h3'))
    renderPage()

    const dialog = await openEdit(user)
    await within(dialog).findByLabelText('Идентификатор')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))

    expect(
      await within(dialog).findByText('Файл изменён вне приложения'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        /Файл stores\/corp-nexus\.yaml изменён вне приложения/,
      ),
    ).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Перечитать' }))
    await waitFor(() => {
      expect(getStore).toHaveBeenCalledTimes(2)
    })
    // Чтение обновило кеш документа — форма перемонтирована с новой версией
    const refreshedDialog = await screen.findByRole('dialog', {
      name: 'Хранилище: Обновлённый Nexus',
    })
    await waitFor(() => {
      expect(within(refreshedDialog).getByLabelText('Название')).toHaveValue(
        'Обновлённый Nexus',
      )
    })
    expect(
      within(refreshedDialog).queryByText('Файл изменён вне приложения'),
    ).not.toBeInTheDocument()

    await user.click(
      within(refreshedDialog).getByRole('button', { name: 'Сохранить' }),
    )
    await waitFor(() => {
      expect(save).toHaveBeenCalledTimes(2)
    })
    expect(save.mock.calls[1]).toEqual(['corp-nexus', freshDocument, 'h2'])
  })

  it('library.validation_failed подсвечивает поля и показывает карточку', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([BACKUP])
    vi.spyOn(api, 'listCertificates').mockResolvedValue([CERT])
    const backupDocument: StoreDocument = {
      schema: 1,
      title: 'Резервные тары',
      kind: 'file',
      endpoint: 'https://nexus.corp.local',
      namespace: 'sbx',
      auth: { method: 'anonymous' },
      file: { type: 'nexus-raw', repository: 'sbx-images' },
    }
    vi.spyOn(api, 'getStore').mockResolvedValue(
      envelope(backupDocument, 'h-file'),
    )
    vi.spyOn(api, 'saveStore').mockRejectedValue(
      new ApiError(
        400,
        errorBody('library.validation_failed', {
          params: { file: 'stores/backup-tars.yaml' },
          details: [
            {
              key: 'endpoint',
              code: 'store.endpoint_invalid',
              params: { value: 'bad' },
            },
            {
              key: 'namespace',
              code: 'store.namespace_invalid',
              params: { value: '../x' },
            },
            {
              key: 'pathPrefix',
              code: 'store.path_prefix_invalid',
              params: { value: 'repo' },
            },
            {
              key: 'file.repository',
              code: 'store.repository_invalid',
              params: { value: '../tars' },
            },
          ],
        }),
      ),
    )
    renderPage()

    const dialog = await openEdit(user, 'Резервные тары')
    await within(dialog).findByLabelText('Идентификатор')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))

    expect(
      await within(dialog).findByText('Не удалось сохранить хранилище'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Проверка не прошла: stores/backup-tars.yaml'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getAllByText(/Адрес хранилища не подходит: «bad»/).length,
    ).toBeGreaterThan(0)
    expect(
      within(dialog).getAllByText(
        /Пространство имён хранилища недопустимо: «\.\.\/x»/,
      ).length,
    ).toBeGreaterThan(0)
    expect(
      within(dialog).getAllByText(/Префикс пути хранилища недопустим: «repo»/)
        .length,
    ).toBeGreaterThan(0)
    expect(
      within(dialog).getAllByText(
        /Репозиторий файлового хранилища недопустим: «\.\.\/tars»/,
      ).length,
    ).toBeGreaterThan(0)
  })

  it('store.secret_invalid показывается карточкой с переводом', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'listCertificates').mockResolvedValue([CERT])
    vi.spyOn(api, 'getStore').mockResolvedValue(envelope(NEXUS_DOCUMENT, 'h1'))
    vi.spyOn(api, 'saveStore').mockRejectedValue(
      new ApiError(400, errorBody('store.secret_invalid')),
    )
    renderPage()

    const dialog = await openEdit(user)
    await within(dialog).findByLabelText('Идентификатор')
    await user.type(within(dialog).getByLabelText('Новый ключ'), '   ')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))

    expect(
      await within(dialog).findByText('Не удалось сохранить хранилище'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Ключ реестра не подходит: введите непустое значение или не передавайте ключ при анонимном входе',
      ),
    ).toBeInTheDocument()
  })
})
