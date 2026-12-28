// Тесты экрана «Библиотека» (FR-LIB-09): оглавление и пять разделов со
// счётчиками и переходами, ссылки на образы, проверка библиотеки и
// независимые ошибки/пустоты разделов.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { ApiError, api } from '@/shared/api'
import type { ValidateOut } from '@/shared/api/contracts'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

import { LibraryPage } from './LibraryPage'

function renderAt(path: string) {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = createAppRouter(history)
  const view = render(<RouterProvider router={router} />)
  return { router, unmount: view.unmount }
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  vi.restoreAllMocks()
})

describe('LibraryPage', () => {
  it('показывает текущую библиотеку, оглавление без счётчиков и пять разделов со счётчиками и переходами', async () => {
    const [images, groups, providers, certificates, stores] = await Promise.all(
      [
        api.listImages(),
        api.listNetworkGroups(),
        api.listProviders(),
        api.listCertificates(),
        api.listStores(),
      ],
    )
    const sections = [
      { name: 'Образы', href: '/images', count: images.length },
      { name: 'Сетевые группы', href: '/network', count: groups.length },
      {
        name: 'Провайдеры',
        href: '/environment/providers',
        count: providers.length,
      },
      {
        name: 'Сертификаты',
        href: '/environment/certificates',
        count: certificates.length,
      },
      {
        name: 'Хранилища',
        href: '/distribution/stores',
        count: stores.length,
      },
    ]
    renderAt('/library')

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Библиотека' }),
    ).toBeInTheDocument()
    expect(await screen.findByText('Демо-библиотека')).toBeInTheDocument()

    const contents = screen.getByRole('navigation', {
      name: 'Состав библиотеки',
    })
    expect(within(contents).getAllByRole('link')).toHaveLength(5)

    for (const section of sections) {
      const link = within(contents).getByRole('link', { name: section.name })
      expect(link.textContent).toBe(section.name)
      const name = new RegExp(`^${section.name}`)
      const region = await screen.findByRole('region', { name })
      const heading = within(region).getByRole('heading', { level: 2, name })
      await waitFor(() =>
        expect(heading.textContent).toContain(
          i18n.t('count', { ns: 'library', count: section.count }),
        ),
      )
      expect(
        within(region).getByRole('link', { name: 'Открыть' }),
      ).toHaveAttribute('href', section.href)
    }

    const imagesRegion = screen.getByRole('region', { name: /^Образы/ })
    const imagesTable = await within(imagesRegion).findByRole('table')
    const bodyRows = within(imagesTable)
      .getAllByRole('row')
      .filter((row) => within(row).queryAllByRole('columnheader').length === 0)
    const links = within(imagesTable).getAllByRole('link')
    expect(links.length).toBeGreaterThan(0)
    expect(bodyRows).toHaveLength(links.length)
  })

  it('заголовок колонки «Изменён» переведён, а не показан сырым ключом', async () => {
    const first = renderAt('/library')
    const imagesRegion = await screen.findByRole('region', { name: /^Образы/ })
    const table = await within(imagesRegion).findByRole('table')
    expect(
      within(table).getByRole('columnheader', { name: 'Изменён' }),
    ).toBeInTheDocument()
    expect(screen.queryByText('columns.modified')).toBeNull()
    first.unmount()

    await api.patchSettings({ language: 'en' })
    renderAt('/library')
    const englishRegion = await screen.findByRole('region', {
      name: /^Images/,
    })
    const englishTable = await within(englishRegion).findByRole('table')
    expect(
      within(englishTable).getByRole('columnheader', { name: 'Modified' }),
    ).toBeInTheDocument()
    expect(screen.queryByText('columns.modified')).toBeNull()
  })

  it('образ открывается в редакторе: ссылка ведёт на /images?image=<id>', async () => {
    const [firstImage] = await api.listImages()
    expect(firstImage).toBeDefined()
    if (!firstImage) throw new Error('в заглушке нет образов')

    renderAt('/library')
    const imagesRegion = await screen.findByRole('region', { name: /^Образы/ })
    const table = await within(imagesRegion).findByRole('table')
    const [firstLink] = within(table).getAllByRole('link')
    expect(firstLink).toBeDefined()
    expect(firstLink).toHaveAttribute('href', `/images?image=${firstImage.id}`)
  })

  it('показывает число нечитаемых файлов со ссылкой на проверку библиотеки', async () => {
    const user = userEvent.setup()
    const base = await api.currentLibrary()
    vi.spyOn(api, 'currentLibrary').mockResolvedValue({
      ...base,
      brokenCount: 2,
    })
    const validate = vi
      .spyOn(api, 'validateLibrary')
      .mockResolvedValue({ ok: true, issues: [] })

    renderAt('/library')

    const status = await screen.findByText('Не читается файлов: 2')
    expect(status.closest('[role="status"]')).not.toBeNull()
    const link = within(
      status.closest('[role="status"]') as HTMLElement,
    ).getByRole('button', { name: 'Проверить библиотеку' })
    await user.click(link)

    await waitFor(() => expect(validate).toHaveBeenCalledOnce())
  })

  it('ошибка проверки библиотеки: код, технические подробности, повтор и журнал операций', async () => {
    const user = userEvent.setup()
    const validate = vi.spyOn(api, 'validateLibrary').mockRejectedValue(
      new ApiError(503, {
        code: 'system.no_sbx',
        params: {},
        technical: 'sbx binary not found',
        details: [],
        hints: [],
        output: '',
      }),
    )

    renderAt('/library')
    await user.click(
      await screen.findByRole('button', { name: 'Проверить библиотеку' }),
    )

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Проверка не выполнена')
    expect(alert).toHaveTextContent('Код ошибки: system.no_sbx')
    expect(alert).toHaveTextContent('Технические подробности')
    expect(alert).toHaveTextContent('sbx binary not found')
    expect(
      within(alert).getByRole('link', { name: 'Открыть журнал операций' }),
    ).toHaveAttribute('href', '/operations')
    await user.click(
      within(alert).getByRole('button', { name: 'Проверить библиотеку' }),
    )
    await waitFor(() => expect(validate).toHaveBeenCalledTimes(2))
  })

  it('колонка «Проверки» показывает «Ошибка проверки» при проваленной сборке', async () => {
    const base = await api.imageReport('dotnet10')
    expect(base).not.toBeNull()
    vi.spyOn(api, 'imageReport').mockImplementation(async (id) =>
      id === 'dotnet10' && base !== null ? { ...base, failed: 1 } : null,
    )
    vi.spyOn(api, 'listImageStates').mockResolvedValue([
      {
        id: 'dotnet10',
        version: '1.0.0',
        built: true,
        outdated: false,
        changedInputs: [],
        lastBuiltAt: '2026-12-16T08:15:00.000Z',
        report: null,
        references: { profiles: [], sandboxes: [], tars: [], templates: [] },
      },
    ])

    renderAt('/library')

    const region = await screen.findByRole('region', { name: /^Образы/ })
    const table = await within(region).findByRole('table')
    expect(
      await within(table).findByText('Ошибка проверки'),
    ).toBeInTheDocument()
  })

  it('кеш сеанса проверок даёт «Ошибку проверки» в «Библиотеке»', async () => {
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    client.setQueryData(['library', 'images', 'legacy', 'validate'], {
      ok: false,
      issues: [{ code: 'schema.field_invalid', params: {} }],
    })
    const rootRoute = createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <LibraryPage />
        </QueryClientProvider>
      ),
    })
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ['/library'] }),
    })
    const view = render(<RouterProvider router={router} />)

    const region = await screen.findByRole('region', { name: /^Образы/ })
    const table = await within(region).findByRole('table')
    expect(
      await within(table).findByText('Ошибка проверки'),
    ).toBeInTheDocument()
    view.unmount()
  })

  it('проверка библиотеки показывает итог: ошибки списком с файлом, затем — „Ошибок нет“', async () => {
    const user = userEvent.setup()
    const failed: ValidateOut = {
      ok: false,
      issues: [
        {
          file: 'images/legacy.yaml',
          line: 3,
          code: 'schema.invalid',
          params: { message: 'broken' },
        },
      ],
    }
    const passed: ValidateOut = { ok: true, issues: [] }
    vi.spyOn(api, 'validateLibrary')
      .mockResolvedValueOnce(failed)
      .mockResolvedValue(passed)

    const first = renderAt('/library')
    await user.click(
      await screen.findByRole('button', { name: 'Проверить библиотеку' }),
    )
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Найдено ошибок: 1')
    expect(alert).toHaveTextContent('images/legacy.yaml:3')
    expect(within(alert).getByRole('list')).toBeInTheDocument()
    first.unmount()

    renderAt('/library')
    await user.click(
      await screen.findByRole('button', { name: 'Проверить библиотеку' }),
    )
    const okText = await screen.findByText('Ошибок нет')
    const status = okText.closest('[role="status"]')
    expect(status).not.toBeNull()
    expect(status).toHaveTextContent('Ошибок нет')
  })

  it('ошибка одного раздела показывается только у него; пустой раздел — подсказка', async () => {
    vi.spyOn(api, 'listStores').mockRejectedValue(
      new ApiError(503, {
        code: 'system.no_sbx',
        params: {},
        technical: 'stub',
        details: [],
        hints: [],
        output: '',
      }),
    )

    const first = renderAt('/library')
    const imagesRegion = await screen.findByRole('region', { name: /^Образы/ })
    expect(await within(imagesRegion).findByRole('table')).toBeInTheDocument()
    expect(
      within(imagesRegion).queryByText('Не удалось загрузить данные'),
    ).toBeNull()

    const storesRegion = await screen.findByRole('region', {
      name: /^Хранилища/,
    })
    await waitFor(
      () => {
        expect(
          within(storesRegion).getByText('Не удалось загрузить данные'),
        ).toBeInTheDocument()
      },
      { timeout: 3_000 },
    )
    expect(
      within(storesRegion).getByRole('button', { name: 'Повторить' }),
    ).toBeInTheDocument()
    first.unmount()

    vi.restoreAllMocks()
    vi.spyOn(api, 'listCertificates').mockResolvedValue([])
    renderAt('/library')
    const certificatesRegion = await screen.findByRole('region', {
      name: /^Сертификаты/,
    })
    expect(
      await within(certificatesRegion).findByText(
        'Сертификатов нет. Импортировать сертификат можно в разделе «Окружение».',
      ),
    ).toBeInTheDocument()
  })
})
