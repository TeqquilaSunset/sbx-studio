// Тесты экрана «Сертификаты»: список со сроками, видами, использованием и
// проблемами, предупреждение со ссылкой на «Доктора», импорт (файл/текст),
// ошибка закрытого ключа, карточка с цепочкой и PEM, удаление с
// подтверждением и карточкой использующих при certificate.in_use.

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
import { ApiError, api } from '@/shared/api'
import type {
  CertInfo,
  CertificateDetail,
  CertificateView,
} from '@/shared/api/contracts'

import { CertificatesPage } from './CertificatesPage'

const PEM = `-----BEGIN CERTIFICATE-----
MIIBUzCB+wIJAJ1234567890MA0GCSqGSIb3DQEBCwUAMBQxEjAQBgNVBAMMCXRlc3QtY2Ex
-----END CERTIFICATE-----
`

function info(overrides: Partial<CertInfo> = {}): CertInfo {
  return {
    subject: 'CN=Corp Root CA,O=Corp',
    issuer: 'CN=Corp Root CA,O=Corp',
    notBefore: '2026-01-01T00:00:00.000Z',
    notAfter: '2028-09-20T00:00:00.000Z',
    fingerprint: 'aa'.repeat(32),
    kind: 'root',
    serial: '2b3b',
    daysLeft: 900,
    expiresSoon: false,
    expired: false,
    ...overrides,
  }
}

function certificate(
  name: string,
  overrides: Partial<CertificateView> = {},
): CertificateView {
  const first = overrides.chain?.[0] ?? info()
  return {
    name,
    chain: [first],
    firstNotBefore: first.notBefore,
    lastNotAfter: first.notAfter,
    daysLeft: first.daysLeft,
    expiresSoon: first.expiresSoon,
    expired: first.expired,
    usedBy: { images: [], providers: [] },
    problem: null,
    ...overrides,
  }
}

function detail(
  name: string,
  overrides: Partial<CertificateDetail> = {},
): CertificateDetail {
  const base = certificate(name)
  return { ...base, pem: PEM, ...overrides }
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <CertificatesPage />
      </QueryClientProvider>
    ),
  })
  const routes = [
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/images',
      validateSearch: (search: Record<string, unknown>): { image?: string } =>
        typeof search['image'] === 'string' ? { image: search['image'] } : {},
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/diagnostics',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/environment/providers',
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
  return { client }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('CertificatesPage', () => {
  it('показывает сроки, виды, использование, проблемы и ссылку на Доктора', async () => {
    const statusSpy = vi.spyOn(api, 'systemStatus')
    const rows = [
      certificate('corp-root-ca', {
        chain: [
          info({
            kind: 'root',
            subject: 'CN=CORP-PDC-CA,O=Corp',
            issuer: 'CN=CORP-PDC-CA,O=Corp',
          }),
        ],
        usedBy: { images: ['demo-image'], providers: ['demo-cloud'] },
      }),
      certificate('nexus-ca', {
        chain: [
          info({
            kind: 'intermediate',
            subject: 'CN=NEXUS-CA',
            issuer: 'CN=CORP-PDC-CA',
            daysLeft: 30,
            expiresSoon: true,
            notAfter: '2027-01-15T00:00:00.000Z',
          }),
        ],
        expiresSoon: true,
        daysLeft: 30,
      }),
      certificate('old-root', {
        chain: [
          info({
            subject: 'CN=CORP-OLD-CA',
            issuer: 'CN=CORP-OLD-CA',
            daysLeft: -3,
            expired: true,
            notAfter: '2026-12-13T00:00:00.000Z',
          }),
        ],
        expired: true,
        daysLeft: -3,
      }),
      certificate('bad-ca', {
        problem: {
          code: 'certificate.private_key',
          params: { name: 'bad-ca' },
        },
      }),
    ]
    vi.spyOn(api, 'listCertificates').mockResolvedValue(rows)
    renderPage()

    expect(
      await screen.findByRole('heading', { name: 'Сертификаты', level: 1 }),
    ).toBeInTheDocument()
    const table = await screen.findByRole('table', {
      name: 'Сертификаты библиотеки',
    })
    expect(within(table).getByText('corp-root-ca')).toBeInTheDocument()
    expect(
      within(table).getAllByText('CN=CORP-PDC-CA,O=Corp').length,
    ).toBeGreaterThanOrEqual(1)
    expect(
      within(table).getAllByText('корневой').length,
    ).toBeGreaterThanOrEqual(2)
    expect(within(table).getByText('промежуточный')).toBeInTheDocument()
    expect(within(table).getAllByText('истекает').length).toBeGreaterThan(0)
    expect(within(table).getByText('истёк')).toBeInTheDocument()
    expect(within(table).getByText('проблема')).toBeInTheDocument()
    expect(within(table).getByText(/В файле закрытый ключ/)).toBeInTheDocument()
    expect(within(table).getByText(/осталось 30 дней/)).toBeInTheDocument()
    expect(within(table).getByText(/истёк 3 дня назад/)).toBeInTheDocument()

    const imageLink = within(table).getByRole('link', {
      name: 'Образ demo-image',
    })
    expect(imageLink).toHaveAttribute('href', '/images?image=demo-image')
    expect(
      within(table).getByRole('link', { name: 'Провайдер demo-cloud' }),
    ).toHaveAttribute('href', '/environment/providers')

    expect(
      screen.getByText('Есть сертификаты с истекающим или истёкшим сроком'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Открыть Доктора' }),
    ).toHaveAttribute('href', '/diagnostics')
    // Страница хранилища работает без обращения к sbx/окружению
    expect(statusSpy).not.toHaveBeenCalled()
  })

  it('импортирует текст сертификата и обновляет список', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listCertificates')
      .mockResolvedValueOnce([])
      .mockResolvedValue([certificate('corp-ca')])
    const importCertificate = vi
      .spyOn(api, 'importCertificate')
      .mockResolvedValue(detail('corp-ca'))
    renderPage()

    await user.click(
      (
        await screen.findAllByRole('button', { name: 'Импортировать' })
      )[0] as HTMLElement,
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Импорт сертификата',
    })
    await user.type(within(dialog).getByLabelText('Имя в хранилище'), 'corp-ca')
    await user.click(
      within(dialog).getByLabelText('Файл или текст сертификата'),
    )
    await user.paste(PEM)
    await user.click(
      within(dialog).getByRole('button', { name: 'Импортировать' }),
    )

    await waitFor(() =>
      expect(importCertificate).toHaveBeenCalledWith('corp-ca', PEM),
    )
    expect(
      await screen.findByText(
        'Сертификат corp-ca импортирован в хранилище библиотеки',
      ),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('dialog', { name: 'Импорт сертификата' }),
    ).not.toBeInTheDocument()
    expect(await screen.findByText('corp-ca')).toBeInTheDocument()
  })

  it('у сертификата с вековым сроком показывает длительный срок, а не дни', async () => {
    vi.spyOn(api, 'listCertificates').mockResolvedValue([
      certificate('century-ca', {
        chain: [
          info({
            daysLeft: 36487,
            notAfter: '2126-11-21T00:00:00.000Z',
          }),
        ],
        daysLeft: 36487,
      }),
    ])
    renderPage()

    const table = await screen.findByRole('table', {
      name: 'Сертификаты библиотеки',
    })
    expect(
      within(table).getByText('действителен более 100 лет'),
    ).toBeInTheDocument()
    expect(within(table).queryByText(/36487/)).not.toBeInTheDocument()
  })

  it('импортирует бинарный DER-файл строкой Latin-1 без потери байтов', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listCertificates').mockResolvedValue([])
    const importCertificate = vi
      .spyOn(api, 'importCertificate')
      .mockResolvedValue(detail('der-ca'))
    renderPage()

    await user.click(
      (
        await screen.findAllByRole('button', { name: 'Импортировать' })
      )[0] as HTMLElement,
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Импорт сертификата',
    })
    await user.type(within(dialog).getByLabelText('Имя в хранилище'), 'der-ca')
    const bytes = new Uint8Array([0x30, 0x82, 0x01, 0x0a, 0xff, 0x00, 0x41])
    const file = new File([bytes], 'ca.der', {
      type: 'application/x-x509-ca-cert',
    })
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => bytes.buffer,
    })
    await user.upload(
      within(dialog).getByLabelText('Выбрать файл') as HTMLInputElement,
      file,
    )
    await within(dialog).findByText('Файл ca.der прочитан')
    await user.click(
      within(dialog).getByRole('button', { name: 'Импортировать' }),
    )

    await waitFor(() =>
      expect(importCertificate).toHaveBeenCalledWith(
        'der-ca',
        Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''),
      ),
    )
  })

  it('закрытый ключ блокирует импорт и показывает карточку ошибки без содержимого', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listCertificates').mockResolvedValue([])
    vi.spyOn(api, 'importCertificate').mockRejectedValue(
      new ApiError(400, {
        code: 'certificate.private_key',
        params: { name: 'secret-key' },
        technical: 'rejected',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderPage()
    await user.click(
      (
        await screen.findAllByRole('button', { name: 'Импортировать' })
      )[0] as HTMLElement,
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Импорт сертификата',
    })
    await user.type(
      within(dialog).getByLabelText('Имя в хранилище'),
      'secret-key',
    )
    const content =
      '-----BEGIN PRIVATE KEY-----\nTOP-SECRET-MATERIAL\n-----END PRIVATE KEY-----'
    await user.click(
      within(dialog).getByLabelText('Файл или текст сертификата'),
    )
    await user.paste(content)
    await user.click(
      within(dialog).getByRole('button', { name: 'Импортировать' }),
    )

    const alert = await within(dialog).findByRole('alert')
    expect(alert).toHaveTextContent(
      'В файле закрытый ключ или контейнер PKCS#12 — импорт заблокирован',
    )
    expect(alert.textContent ?? '').not.toContain('TOP-SECRET-MATERIAL')
  })

  it('показывает карточку сертификата с цепочкой, отпечатком и PEM', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listCertificates').mockResolvedValue([
      certificate('corp-ca'),
    ])
    vi.spyOn(api, 'readCertificate').mockResolvedValue(
      detail('corp-ca', {
        chain: [
          info({ subject: 'CN=Corp CA', issuer: 'CN=Corp CA' }),
          info({
            kind: 'leaf',
            subject: 'CN=app.corp',
            issuer: 'CN=Corp CA',
            fingerprint: 'bb'.repeat(32),
          }),
        ],
      }),
    )
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Просмотреть' }))
    const card = await screen.findByRole('region', {
      name: 'Сертификат: corp-ca',
    })
    expect(within(card).getByText('Цепочка сертификатов')).toBeInTheDocument()
    expect(within(card).getByText('CN=app.corp')).toBeInTheDocument()
    expect(within(card).getByText('лист')).toBeInTheDocument()
    expect(within(card).getByText('bb'.repeat(32))).toBeInTheDocument()
    expect(within(card).getByText(/BEGIN CERTIFICATE/)).toBeInTheDocument()
    await user.click(
      within(card).getByRole('button', { name: 'Закрыть карточку' }),
    )
    expect(
      screen.queryByRole('region', { name: 'Сертификат: corp-ca' }),
    ).not.toBeInTheDocument()
  })

  it('карточка сертификата показывает предупреждение чтения (СИСТ-2)', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listCertificates').mockResolvedValue([
      certificate('corp-ca'),
    ])
    vi.spyOn(api, 'readCertificate').mockResolvedValue(
      detail('corp-ca', {
        warnings: [
          {
            code: 'library.history_failed',
            params: { file: 'certs/corp-ca.pem' },
          },
        ],
      }),
    )
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Просмотреть' }))
    const card = await screen.findByRole('region', {
      name: 'Сертификат: corp-ca',
    })
    expect(
      await within(card).findByText(
        'Файл сохранён, но предыдущая версия не записана в историю: certs/corp-ca.pem',
      ),
    ).toBeInTheDocument()
  })

  it('удаляет сертификат с подтверждением', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listCertificates')
      .mockResolvedValueOnce([certificate('old-ca')])
      .mockResolvedValue([])
    const remove = vi.spyOn(api, 'deleteCertificate').mockResolvedValue()
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Удалить' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Удалить сертификат old-ca?',
    })
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(remove).toHaveBeenCalledWith('old-ca'))
    expect(
      await screen.findByText('Сертификат old-ca удалён'),
    ).toBeInTheDocument()
  })

  it('certificate.in_use показывает карточку со списком использующих', async () => {
    const user = userEvent.setup()
    const used = certificate('corp-ca', {
      usedBy: { images: ['demo-image'], providers: ['demo-cloud'] },
    })
    vi.spyOn(api, 'listCertificates').mockResolvedValue([used])
    vi.spyOn(api, 'deleteCertificate').mockRejectedValue(
      new ApiError(409, {
        code: 'certificate.in_use',
        params: {
          name: 'corp-ca',
          usedBy: 'image:demo-image, provider:demo-cloud',
        },
        technical: 'in use',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Удалить' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Удалить сертификат corp-ca?',
    })
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))

    expect(
      await screen.findByText('Сертификат используется'),
    ).toBeInTheDocument()
    expect(
      screen.getAllByRole('link', { name: 'Образ demo-image' }).length,
    ).toBeGreaterThan(0)
    expect(
      screen.getAllByRole('link', { name: 'Провайдер demo-cloud' }).length,
    ).toBeGreaterThan(0)
    expect(
      screen.getAllByText(/Сертификат «corp-ca» используется/).length,
    ).toBeGreaterThan(0)
  })

  it('показывает предупреждение о нечитаемых файлах библиотеки со ссылкой на «Библиотеку»', async () => {
    const base = await api.currentLibrary()
    vi.spyOn(api, 'currentLibrary').mockResolvedValue({
      ...base,
      brokenCount: 5,
    })
    renderPage()

    expect(
      await screen.findByText('5 файлов библиотеки не читаются'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Открыть «Библиотеку»' }),
    ).toHaveAttribute('href', '/library')
  })
})
