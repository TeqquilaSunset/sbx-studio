// Тесты раздела «Тары» (SC-20, T-2.3.7…10, FR-DST-01/03/07): таблица,
// пустое состояние, экспорт образа (без шаблона недоступен), импорт тара с
// выбором папки браузером каталогов, ошибка операции и обновление списков.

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
  Operation,
  SystemStatus,
  TarPassport,
  TarView,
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

const PASSPORT: TarPassport = {
  schema: 1,
  image: 'dotnet10',
  version: '1.0.0',
  title: '.NET 10 SDK',
  agentKind: 'opencode',
  agentRelease: '2.5.1',
  serverPort: 4096,
  networkAllow: ['api.nuget.org'],
  env: ['DOTNET_CLI_TELEMETRY_OPTOUT'],
  provider: null,
  certificates: [],
  sbxVersion: 'v0.56.0',
  librarySchema: 1,
  createdAt: '2026-12-16T09:30:00.000Z',
  size: 2048,
  sha256: 'a'.repeat(64),
  template: 'docker.io/library/dotnet10:1.0.0',
  tar: 'dotnet10-1.0.0.tar',
}

const TAR_FULL: TarView = {
  name: 'dotnet10-1.0.0.tar',
  size: 2048,
  createdAt: '2026-12-16T09:30:00.000Z',
  sha256: 'a'.repeat(64),
  passport: PASSPORT,
  template: 'docker.io/library/dotnet10:1.0.0',
  image: 'dotnet10',
}

const TAR_BARE: TarView = {
  name: 'old-0.1.0.tar',
  size: 1024,
  createdAt: '2026-12-15T10:00:00.000Z',
  sha256: null,
  passport: null,
  template: null,
  image: null,
}

const TEMPLATE_DOTNET: TemplateView = {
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

function operation(
  id: string,
  type: string,
  statusValue: Operation['status'] = 'succeeded',
  error: Operation['error'] = null,
): Operation {
  return {
    id,
    type,
    status: statusValue,
    title: { code: `op.${type}`, params: {} },
    object: null,
    queueClass: 'distribution',
    createdAt: '2026-12-16T10:00:00.000Z',
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt: '2026-12-16T10:00:01.000Z',
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error,
  }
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
  const operationRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/operations/$id',
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([imagesRoute, operationRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return { client }
}

function stubClipboard(): ReturnType<typeof vi.fn> {
  const writeText = vi.fn<(text: string) => Promise<void>>()
  writeText.mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
  return writeText
}

afterEach(async () => {
  vi.restoreAllMocks()
  Reflect.deleteProperty(navigator, 'clipboard')
  await i18n.changeLanguage('ru')
})

describe('TarsSection — таблица и пустое состояние', () => {
  it('пустое состояние: «Таров пока нет» и кнопки экспорта и импорта', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([])
    renderSection()

    expect(await screen.findByText('Таров пока нет')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Экспортировать' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Импортировать' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Экспортировать тар' }),
    ).toBeInTheDocument()
  })

  it('таблица: имя, размер, дата, сумма с копированием, паспорт, шаблон, образ', async () => {
    const user = userEvent.setup()
    const writeText = stubClipboard()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([TAR_FULL, TAR_BARE])
    renderSection()

    expect(await screen.findByText('dotnet10-1.0.0.tar')).toBeInTheDocument()
    for (const column of [
      'Имя',
      'Размер',
      'Дата',
      'Сумма',
      'Паспорт',
      'Шаблон',
      'Образ',
    ]) {
      expect(
        screen.getByRole('columnheader', { name: column }),
      ).toBeInTheDocument()
    }

    const row = document.querySelector<HTMLElement>(
      '[data-tar-name="dotnet10-1.0.0.tar"]',
    )
    if (!row) throw new Error('no full tar row')
    expect(within(row).getByText(/2\s*КБ/)).toBeInTheDocument()
    expect(within(row).getByText('16.12.2026')).toBeInTheDocument()
    expect(within(row).getByText(`${'a'.repeat(12)}…`)).toBeInTheDocument()
    expect(within(row).getByText('есть')).toBeInTheDocument()
    expect(
      within(row).getByText('docker.io/library/dotnet10:1.0.0'),
    ).toBeInTheDocument()
    const imageLink = within(row).getByRole('link', { name: 'dotnet10' })
    expect(imageLink).toHaveAttribute('href', '/images?image=dotnet10')

    await user.click(within(row).getByRole('button', { name: 'Копировать' }))
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('a'.repeat(64))
    })

    const bare = document.querySelector<HTMLElement>(
      '[data-tar-name="old-0.1.0.tar"]',
    )
    if (!bare) throw new Error('no bare tar row')
    expect(within(bare).getByText('нет')).toBeInTheDocument()
    expect(within(bare).getByText('не загружен')).toBeInTheDocument()
    expect(within(bare).getAllByText('—').length).toBeGreaterThan(0)
  })
})

describe('TarsSection — экспорт и импорт', () => {
  it('образ без шаблона недоступен; экспорт с шаблоном запускает операцию и обновляет список', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    let listCalls = 0
    vi.spyOn(api, 'listTars').mockImplementation(async () => {
      listCalls += 1
      return listCalls === 1 ? [] : [TAR_FULL]
    })
    vi.spyOn(api, 'listImages').mockResolvedValue([
      {
        id: 'dotnet10',
        title: '.NET 10',
        hash: 'h1',
        modifiedAt: '2026-12-16T10:00:00.000Z',
      },
      {
        id: 'legacy',
        title: 'Старый образ',
        hash: 'h2',
        modifiedAt: '2026-12-16T10:00:00.000Z',
      },
    ])
    vi.spyOn(api, 'listTemplates').mockResolvedValue([TEMPLATE_DOTNET])
    const exportOp = operation('op-export', 'image.export')
    const exportImage = vi.spyOn(api, 'exportImage').mockResolvedValue(exportOp)
    vi.spyOn(api, 'getOperation').mockResolvedValue(exportOp)
    renderSection()

    await screen.findByText('Таров пока нет')
    await user.click(screen.getByRole('button', { name: 'Экспортировать тар' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Экспорт образа в тар',
    })
    const legacy = await within(dialog).findByRole('radio', {
      name: /legacy/,
    })
    expect(legacy).toBeDisabled()
    expect(
      within(dialog).getByText('Сначала соберите образ'),
    ).toBeInTheDocument()

    const dotnet = within(dialog).getByRole('radio', { name: /dotnet10/ })
    expect(dotnet).toBeEnabled()
    expect(
      within(dialog).getByText('шаблон: docker.io/library/dotnet10:1.0.0'),
    ).toBeInTheDocument()
    const confirm = within(dialog).getByRole('button', {
      name: 'Экспортировать',
    })
    expect(confirm).toBeDisabled()
    await user.click(dotnet)
    expect(confirm).toBeEnabled()
    await user.click(confirm)

    await waitFor(() => expect(exportImage).toHaveBeenCalledWith('dotnet10'))
    expect(
      await screen.findByText('Экспортирую dotnet10 в тар'),
    ).toBeInTheDocument()
    // Список таров перечитан по завершении операции
    expect(await screen.findByText('dotnet10-1.0.0.tar')).toBeInTheDocument()
  })

  it('импорт: папка браузером каталогов, имя файла, операция и обновление списка', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    let listCalls = 0
    vi.spyOn(api, 'listTars').mockImplementation(async () => {
      listCalls += 1
      return listCalls === 1 ? [] : [TAR_FULL]
    })
    vi.spyOn(api, 'browseDirectories').mockImplementation(async (path) => {
      if (!path) {
        return {
          path: null,
          parent: null,
          entries: [
            { name: 'C:', path: 'C:/', kind: 'drive', hasManifest: false },
          ],
        }
      }
      if (path === 'C:/') {
        return {
          path: 'C:/',
          parent: null,
          entries: [
            {
              name: 'tars',
              path: 'C:/tars',
              kind: 'folder',
              hasManifest: false,
            },
          ],
        }
      }
      return { path, parent: 'C:/', entries: [] }
    })
    const importOp = operation('op-load', 'template.load')
    const importTemplate = vi
      .spyOn(api, 'importTemplate')
      .mockResolvedValue(importOp)
    vi.spyOn(api, 'getOperation').mockResolvedValue(importOp)
    renderSection()

    await screen.findByText('Таров пока нет')
    await user.click(screen.getByRole('button', { name: 'Импортировать тар' }))
    const dialog = await screen.findByRole('dialog', { name: 'Импорт тара' })
    const confirm = within(dialog).getByRole('button', {
      name: 'Импортировать',
    })
    expect(confirm).toBeDisabled()

    await user.click(
      within(dialog).getByRole('button', { name: 'Выбрать папку' }),
    )
    const picker = await screen.findByRole('dialog', { name: 'Выбор папки' })
    await user.click(await within(picker).findByRole('button', { name: /C:/ }))
    await user.click(
      await within(picker).findByRole('button', { name: 'tars' }),
    )
    await user.click(
      within(picker).getByRole('button', { name: 'Выбрать эту папку' }),
    )

    const reopened = await screen.findByRole('dialog', { name: 'Импорт тара' })
    expect(within(reopened).getByText('C:/tars')).toBeInTheDocument()

    const file = within(reopened).getByLabelText('Имя файла')
    await user.type(file, 'bad.txt')
    expect(
      within(reopened).getByText('Имя файла — <имя>-<версия>.tar'),
    ).toBeInTheDocument()
    expect(
      within(reopened).getByRole('button', { name: 'Импортировать' }),
    ).toBeDisabled()

    await user.clear(file)
    await user.type(file, 'dotnet10-1.0.0.tar')
    const submit = within(reopened).getByRole('button', {
      name: 'Импортировать',
    })
    expect(submit).toBeEnabled()
    await user.click(submit)

    await waitFor(() =>
      expect(importTemplate).toHaveBeenCalledWith('C:/tars/dotnet10-1.0.0.tar'),
    )
    expect(
      await screen.findByText('Импортирую dotnet10-1.0.0.tar'),
    ).toBeInTheDocument()
    expect(await screen.findByText('dotnet10-1.0.0.tar')).toBeInTheDocument()
  })

  it('ошибка операции импорта — карточка с причиной и ссылкой на журнал', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([])
    vi.spyOn(api, 'browseDirectories').mockResolvedValue({
      path: 'C:/tars',
      parent: 'C:/',
      entries: [],
    })
    const failed = operation('op-load', 'template.load', 'failed', {
      code: 'tar.checksum_mismatch',
      params: { expected: 'aaa', actual: 'bbb' },
      technical: 'checksum mismatch',
      details: [],
      hints: [],
      output: '',
    })
    vi.spyOn(api, 'importTemplate').mockResolvedValue(failed)
    vi.spyOn(api, 'getOperation').mockResolvedValue(failed)
    renderSection()

    await screen.findByText('Таров пока нет')
    await user.click(screen.getByRole('button', { name: 'Импортировать тар' }))
    const dialog = await screen.findByRole('dialog', { name: 'Импорт тара' })
    await user.click(
      within(dialog).getByRole('button', { name: 'Выбрать папку' }),
    )
    const picker = await screen.findByRole('dialog', { name: 'Выбор папки' })
    await user.click(
      within(picker).getByRole('button', { name: 'Выбрать эту папку' }),
    )
    const reopened = await screen.findByRole('dialog', { name: 'Импорт тара' })
    await user.type(
      within(reopened).getByLabelText('Имя файла'),
      'bad-1.0.0.tar',
    )
    await user.click(
      within(reopened).getByRole('button', { name: 'Импортировать' }),
    )

    expect(
      await screen.findByText(/Контрольная сумма тара не совпала/),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Открыть журнал операции' }),
    ).toHaveAttribute('href', '/operations/op-load')
  })

  it('в демо-режиме меняющих кнопок нет, показано объяснение', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(true))
    vi.spyOn(api, 'listTars').mockResolvedValue([])
    renderSection()

    expect(await screen.findByText('Таров пока нет')).toBeInTheDocument()
    expect(
      screen.getByText(/Демо-режим: экспорт и импорт таров недоступны/),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Экспортировать тар' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Импортировать тар' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Экспортировать' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Импортировать' }),
    ).not.toBeInTheDocument()
  })

  it('ошибка запроса списка таров показывается с повтором', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockRejectedValue(
      new ApiError(500, {
        code: 'internal.error',
        params: {},
        technical: 'boom',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderSection()

    expect(
      await screen.findByText('Не удалось загрузить данные'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Повторить' }),
    ).toBeInTheDocument()
  })
})
