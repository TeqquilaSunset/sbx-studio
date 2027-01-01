// Тесты формы хранилища (T-3.1.11, T-3.12.16): создание через простой диалог
// с Nexus по умолчанию — адрес одной строкой разбирается в реестр или
// файловое хранилище, идентификатор генерируется из названия, остальное в
// «Расширенных»; «Другое» показывает полную форму; создание файлового
// анонимного хранилища без ключа, правка с baseHash и «новым ключом», конфликт
// library.file_changed с перечитыванием, ошибки library.validation_failed у
// полей, store.credential_failed карточкой и ручной ввод сертификата, если
// список недоступен.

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
  it('по умолчанию выбран Nexus; поля «Расширенных» скрыты и заполнены значениями по умолчанию', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'listCertificates').mockResolvedValue([CERT])
    renderPage()

    const dialog = await openCreate(user)
    const preset = within(dialog).getByLabelText('Тип')
    expect(preset).toHaveValue('nexus')
    expect(
      within(preset).getByRole('option', { name: 'Nexus' }),
    ).toBeInTheDocument()
    expect(
      within(preset).getByRole('option', { name: 'Другое' }),
    ).toBeInTheDocument()

    for (const label of [
      'Идентификатор',
      'Пространство имён',
      'Префикс пути',
      'Сертификат центра сертификации',
    ]) {
      expect(within(dialog).queryByLabelText(label)).not.toBeInTheDocument()
    }
    const summary = within(dialog).getByText('Расширенные')
    expect(summary.closest('details')).not.toHaveAttribute('open')

    await user.click(summary)
    const namespaceInput =
      await within(dialog).findByLabelText('Пространство имён')
    expect(namespaceInput).toHaveValue('sbx')
    await waitFor(() => {
      expect(within(dialog).getByLabelText('Идентификатор')).toHaveValue(
        'store',
      )
    })
    expect(
      within(dialog).getByLabelText('Сертификат центра сертификации'),
    ).toBeInTheDocument()
  })

  it('собирает документ OCI-реестра из типа Nexus, названия, адреса и ключа', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'listCertificates').mockResolvedValue([CERT])
    const expected: StoreDocument = {
      schema: 1,
      title: 'Корпоративный Nexus',
      kind: 'oci',
      endpoint: 'nexus.corp.local:8443',
      namespace: 'sbx',
      auth: { method: 'credentials', username: 'sbx-deploy' },
    }
    const save = vi
      .spyOn(api, 'saveStore')
      .mockResolvedValue(envelope(expected, 'h-new'))
    renderPage()

    const dialog = await openCreate(user)
    await user.type(
      within(dialog).getByLabelText(/^Название/),
      'Корпоративный Nexus',
    )
    await user.type(
      within(dialog).getByLabelText(/^Адрес/),
      'nexus.corp.local:8443',
    )
    expect(
      within(dialog).getByText('Реестр: nexus.corp.local:8443'),
    ).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText(/^Логин/), 'sbx-deploy')
    const secretInput = within(dialog).getByLabelText(/^Пароль/)
    expect(secretInput).toHaveAttribute('type', 'password')
    await user.type(secretInput, 's3cr3t-MARKER')

    const saveButton = within(dialog).getByRole('button', { name: 'Сохранить' })
    expect(saveButton).toBeEnabled()
    await user.click(saveButton)

    await waitFor(() => {
      expect(save).toHaveBeenCalledWith(
        'korporativnyi-nexus',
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
      await screen.findByText('Хранилище «Корпоративный Nexus» сохранено'),
    ).toBeInTheDocument()
    expect(screen.queryByDisplayValue('s3cr3t-MARKER')).not.toBeInTheDocument()
  })

  it('адрес с путём /repository/… разбирается в файловое хранилище Nexus raw', async () => {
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
      auth: { method: 'credentials' },
      file: { type: 'nexus-raw', repository: 'sbx-templates' },
    }
    const save = vi
      .spyOn(api, 'saveStore')
      .mockResolvedValue(envelope(expected, 'h-file'))
    renderPage()

    const dialog = await openCreate(user)
    await user.type(
      within(dialog).getByLabelText(/^Название/),
      'Резервные тары',
    )
    await user.type(
      within(dialog).getByLabelText(/^Адрес/),
      'https://nexus.corp.local/repository/sbx-templates',
    )
    expect(
      within(dialog).getByText(
        'Файловое хранилище: https://nexus.corp.local, репозиторий sbx-templates',
      ),
    ).toBeInTheDocument()

    await user.click(within(dialog).getByText('Расширенные'))
    const kindSelect = await within(dialog).findByLabelText('Вид хранилища')
    expect(kindSelect).toHaveValue('file')
    expect(kindSelect).toBeDisabled()
    const typeSelect = within(dialog).getByLabelText('Тип файлового хранилища')
    expect(typeSelect).toHaveValue('nexus-raw')
    expect(typeSelect).toBeDisabled()
    for (const name of [
      'Nexus raw',
      'S3',
      'WebDAV',
      'HTTP',
      'GitHub Release',
    ]) {
      expect(
        within(typeSelect).getByRole('option', { name }),
      ).toBeInTheDocument()
    }
    expect(within(dialog).getByLabelText('Репозиторий')).toHaveValue(
      'sbx-templates',
    )

    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => {
      expect(save).toHaveBeenCalledWith('rezervnye-tary', expected)
    })
    expect(save.mock.calls[0]).toHaveLength(2)
  })

  it('неразбираемый адрес показывает ошибку под полем и не даёт сохранить', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'listCertificates').mockResolvedValue([CERT])
    renderPage()

    const dialog = await openCreate(user)
    await user.type(within(dialog).getByLabelText(/^Название/), 'Хранилище')
    await user.type(within(dialog).getByLabelText(/^Адрес/), 'host/a b')

    expect(
      within(dialog).getByText(
        'Не разобрать адрес: укажите домен, домен с портом или адрес с путём /repository/<имя>.',
      ),
    ).toBeInTheDocument()
    expect(within(dialog).queryByRole('status')).not.toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Сохранить' }),
    ).toBeDisabled()
  })

  it('ручная правка идентификатора в «Расширенных» отключает генерацию из названия', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'listCertificates').mockResolvedValue([CERT])
    const expected: StoreDocument = {
      schema: 1,
      title: 'Другое имя',
      kind: 'oci',
      endpoint: 'nexus.corp.local',
      namespace: 'sbx',
      auth: { method: 'credentials', username: 'sbx-deploy' },
    }
    const save = vi
      .spyOn(api, 'saveStore')
      .mockResolvedValue(envelope(expected, 'h-manual'))
    renderPage()

    const dialog = await openCreate(user)
    const titleInput = within(dialog).getByLabelText(/^Название/)
    await user.type(titleInput, 'Корпоративный Nexus')
    await user.click(within(dialog).getByText('Расширенные'))
    const idInput = await within(dialog).findByLabelText('Идентификатор')
    await waitFor(() => {
      expect(idInput).toHaveValue('korporativnyi-nexus')
    })
    await user.clear(idInput)
    await user.type(idInput, 'my-store')
    await user.clear(titleInput)
    await user.type(titleInput, 'Другое имя')
    expect(idInput).toHaveValue('my-store')

    await user.type(within(dialog).getByLabelText(/^Адрес/), 'nexus.corp.local')
    await user.type(within(dialog).getByLabelText(/^Логин/), 'sbx-deploy')
    await user.type(within(dialog).getByLabelText(/^Пароль/), 's3cr3t-MARKER')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => {
      expect(save).toHaveBeenCalledWith(
        'my-store',
        expected,
        undefined,
        's3cr3t-MARKER',
      )
    })
  })

  it('«Другое» показывает вид и адрес полной формы в основной части без разбора адреса', async () => {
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
      auth: { method: 'credentials' },
      file: { type: 'webdav', repository: 'sbx-tars' },
    }
    const save = vi
      .spyOn(api, 'saveStore')
      .mockResolvedValue(envelope(expected, 'h-other'))
    renderPage()

    const dialog = await openCreate(user)
    await user.selectOptions(within(dialog).getByLabelText('Тип'), 'other')
    const kindSelect = within(dialog).getByLabelText('Вид хранилища')
    expect(kindSelect).toBeEnabled()
    await user.type(
      within(dialog).getByLabelText(/^Название/),
      'Резервные тары',
    )
    await user.selectOptions(kindSelect, 'file')
    await user.type(
      within(dialog).getByLabelText(/^Адрес/),
      'https://nexus.corp.local',
    )
    expect(within(dialog).queryByRole('status')).not.toBeInTheDocument()
    expect(
      within(dialog).queryByText(/Не разобрать адрес/),
    ).not.toBeInTheDocument()

    await user.click(within(dialog).getByText('Расширенные'))
    const typeSelect = await within(dialog).findByLabelText(
      'Тип файлового хранилища',
    )
    expect(typeSelect).toBeEnabled()
    await user.selectOptions(typeSelect, 'webdav')
    await user.type(within(dialog).getByLabelText('Репозиторий'), 'sbx-tars')

    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => {
      expect(save).toHaveBeenCalledWith('rezervnye-tary', expected)
    })
  })

  it('пресет Nexus не затирает поля, введённые вручную в «Другом»', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'listCertificates').mockResolvedValue([CERT])
    const expected: StoreDocument = {
      schema: 1,
      title: 'Ручной Nexus',
      kind: 'file',
      endpoint: 'https://manual.example',
      namespace: 'sbx',
      pathPrefix: '/manual',
      auth: { method: 'credentials' },
      file: { type: 'webdav', repository: 'manual-repo' },
    }
    const save = vi
      .spyOn(api, 'saveStore')
      .mockResolvedValue(
        envelope({ ...expected, title: 'Ручной Nexus' }, 'h-manual'),
      )
    renderPage()

    const dialog = await openCreate(user)
    await user.type(within(dialog).getByLabelText(/^Название/), 'Ручной Nexus')
    await user.type(
      within(dialog).getByLabelText(/^Адрес/),
      'nexus.corp.local:8443',
    )
    await user.selectOptions(within(dialog).getByLabelText('Тип'), 'other')
    await user.selectOptions(
      within(dialog).getByLabelText('Вид хранилища'),
      'file',
    )
    const endpoint = within(dialog).getByLabelText(/^Адрес/)
    await user.clear(endpoint)
    await user.type(endpoint, 'https://manual.example')

    await user.click(within(dialog).getByText('Расширенные'))
    await user.type(within(dialog).getByLabelText('Префикс пути'), '/manual')
    await user.selectOptions(
      within(dialog).getByLabelText('Тип файлового хранилища'),
      'webdav',
    )
    await user.type(within(dialog).getByLabelText('Репозиторий'), 'manual-repo')

    // Возврат к пресету Nexus не перетирает введённое вручную
    await user.selectOptions(within(dialog).getByLabelText('Тип'), 'nexus')
    expect(within(dialog).getByLabelText('Вид хранилища')).toHaveValue('file')
    expect(within(dialog).getByLabelText('Префикс пути')).toHaveValue('/manual')
    expect(within(dialog).getByLabelText('Репозиторий')).toHaveValue(
      'manual-repo',
    )

    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    expect(save.mock.calls[0]?.[1]).toEqual(expected)
  })

  it('сертификат центра сертификации выбирается в «Расширенных» и попадает в документ', async () => {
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
      pathPrefix: '/repo/sbx-templates',
      auth: { method: 'credentials', username: 'sbx-deploy' },
      ca: 'demo-ca',
    }
    const save = vi
      .spyOn(api, 'saveStore')
      .mockResolvedValue(envelope(expected, 'h-new'))
    renderPage()

    const dialog = await openCreate(user)
    await user.click(within(dialog).getByText('Расширенные'))
    const caSelect = await within(dialog).findByLabelText(
      'Сертификат центра сертификации',
    )
    await within(dialog).findByRole('option', { name: 'demo-ca' })
    await user.selectOptions(caSelect, 'demo-ca')

    await user.type(
      within(dialog).getByLabelText(/^Название/),
      'Корпоративный OCI',
    )
    await user.type(
      within(dialog).getByLabelText(/^Адрес/),
      'nexus.corp.local:8443/repo/sbx-templates',
    )
    expect(
      within(dialog).getByText('Реестр: nexus.corp.local:8443'),
    ).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText(/^Логин/), 'sbx-deploy')
    await user.type(within(dialog).getByLabelText(/^Пароль/), 's3cr3t-MARKER')

    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => {
      expect(save).toHaveBeenCalledWith(
        'korporativnyi-oci',
        expected,
        undefined,
        's3cr3t-MARKER',
      )
    })
  })

  it('если список сертификатов не прочитан, в «Расширенных» сертификат вводится вручную', async () => {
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
      auth: { method: 'credentials', username: 'sbx-deploy' },
      ca: 'manual-ca',
    }
    const save = vi
      .spyOn(api, 'saveStore')
      .mockResolvedValue(envelope(expected, 'h-ca'))
    renderPage()

    const dialog = await openCreate(user)
    await user.type(within(dialog).getByLabelText(/^Название/), 'Ручной ЦС')
    await user.type(within(dialog).getByLabelText(/^Адрес/), 'nexus.corp.local')
    await user.click(within(dialog).getByText('Расширенные'))
    expect(
      await within(dialog).findByText(
        /Не удалось прочитать список сертификатов — укажите имя сертификата вручную/,
      ),
    ).toBeInTheDocument()
    await user.type(
      within(dialog).getByLabelText('Сертификат центра сертификации'),
      'manual-ca',
    )
    await user.type(within(dialog).getByLabelText(/^Логин/), 'sbx-deploy')
    await user.type(within(dialog).getByLabelText(/^Пароль/), 's3cr3t-MARKER')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => {
      expect(save).toHaveBeenCalledWith(
        'ruchnoi-tss',
        expected,
        undefined,
        's3cr3t-MARKER',
      )
    })
  })

  it('для OCI-хранилища нет выбора «анонимно»: логин и пароль обязательны', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'listCertificates').mockResolvedValue([CERT])
    renderPage()

    const dialog = await openCreate(user)
    expect(
      within(dialog).queryByLabelText('Способ входа'),
    ).not.toBeInTheDocument()
    expect(within(dialog).getByLabelText(/^Логин/)).toBeInTheDocument()
    const passwordInput = within(dialog).getByLabelText(/^Пароль/)
    expect(passwordInput).toHaveAttribute('type', 'password')

    await user.type(within(dialog).getByLabelText(/^Название/), 'Nexus')
    await user.type(within(dialog).getByLabelText(/^Адрес/), 'nexus.corp.local')
    expect(within(dialog).getByText('Укажите логин')).toBeInTheDocument()
    expect(within(dialog).getByText('Укажите пароль')).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Сохранить' }),
    ).toBeDisabled()
  })

  it('ввод адреса http:// показывает предупреждение про HTTPS', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'listCertificates').mockResolvedValue([CERT])
    renderPage()

    const dialog = await openCreate(user)
    await user.type(
      within(dialog).getByLabelText(/^Адрес/),
      'http://nexus.corp.local',
    )
    expect(
      within(dialog).getByText(
        'HTTP без TLS: sbx не отправляет учётные данные по HTTP — нужен HTTPS (https://…).',
      ),
    ).toBeInTheDocument()
  })

  it('файловое хранилище: анонимный вход по-прежнему скрывает логин и пароль', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'listCertificates').mockResolvedValue([CERT])
    const expected: StoreDocument = {
      schema: 1,
      title: 'Анонимное хранилище',
      kind: 'file',
      endpoint: 'https://nexus.corp.local',
      namespace: 'sbx',
      auth: { method: 'anonymous' },
      file: { type: 'nexus-raw', repository: 'sbx-images' },
    }
    const save = vi
      .spyOn(api, 'saveStore')
      .mockResolvedValue(envelope(expected, 'h-anon'))
    renderPage()

    const dialog = await openCreate(user)
    await user.type(
      within(dialog).getByLabelText(/^Название/),
      'Анонимное хранилище',
    )
    await user.type(
      within(dialog).getByLabelText(/^Адрес/),
      'https://nexus.corp.local/repository/sbx-images',
    )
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
      expect(save).toHaveBeenCalledWith('anonimnoe-khranilishche', expected)
    })
    expect(save.mock.calls[0]).toHaveLength(2)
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
    const secretInput = within(dialog).getByLabelText(/^Пароль/)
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

  it.each([
    ['os_store_unavailable', 'Хранилище учётных данных ОС недоступно'],
    ['sbx_unavailable', 'Хранилище ключей sbx недоступно'],
    ['access_denied', 'Нет доступа к хранилищу учётных данных'],
    ['unknown', 'Причина не определена'],
  ])(
    'заполненный новый ключ передаётся в secret; store.credential_failed (%s) — карточкой с причиной',
    async (reason, reasonText) => {
      const user = userEvent.setup()
      vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
      vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
      vi.spyOn(api, 'listCertificates').mockResolvedValue([CERT])
      vi.spyOn(api, 'getStore').mockResolvedValue(
        envelope(NEXUS_DOCUMENT, 'h1'),
      )
      const save = vi.spyOn(api, 'saveStore').mockRejectedValue(
        new ApiError(
          500,
          errorBody('store.credential_failed', {
            params: { reason },
            hints: ['store.hint.credential_failed'],
          }),
        ),
      )
      renderPage()

      const dialog = await openEdit(user)
      await within(dialog).findByLabelText('Идентификатор')
      await user.type(within(dialog).getByLabelText(/^Пароль/), 'new-secret')
      await user.click(
        within(dialog).getByRole('button', { name: 'Сохранить' }),
      )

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
          'Не удалось сохранить учётные данные хранилища',
        ),
      ).toBeInTheDocument()
      expect(within(dialog).getByText(reasonText)).toBeInTheDocument()
      expect(
        within(dialog).getByText(
          /Проверьте вход в sbx \(sbx login\) и доступность хранилища учётных данных/,
        ),
      ).toBeInTheDocument()
      expect(
        screen.getByRole('dialog', { name: 'Хранилище: Корпоративный Nexus' }),
      ).toBeInTheDocument()
    },
  )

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
    await user.type(within(dialog).getByLabelText(/^Пароль/), '   ')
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

  it('library.no_current без подключённой библиотеки показывается понятной ошибкой', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([])
    vi.spyOn(api, 'listCertificates').mockResolvedValue([])
    vi.spyOn(api, 'saveStore').mockRejectedValue(
      new ApiError(409, errorBody('library.no_current')),
    )
    renderPage()

    const dialog = await openCreate(user)
    await user.type(
      within(dialog).getByLabelText(/^Название/),
      'Корпоративный Nexus',
    )
    await user.type(
      within(dialog).getByLabelText(/^Адрес/),
      'nexus.corp.local:8443',
    )
    await user.type(within(dialog).getByLabelText(/^Логин/), 'sbx-deploy')
    await user.type(within(dialog).getByLabelText(/^Пароль/), 's3cr3t-MARKER')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))

    expect(
      await within(dialog).findByText('Не удалось сохранить хранилище'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Текущая библиотека не выбрана'),
    ).toBeInTheDocument()
  })
})
