// Тесты вкладки «Шаблон и тар» (T-3.11.10, FR-IMG-09, FR-DST-01…05):
// состояние шаблона образа (есть/нет/используется) с удалением и защитой,
// сведения тара (размер, дата, сумма с копированием, паспорт), действия
// открывают правильные диалоги, в демо-режиме меняющие действия скрыты.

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
import { api } from '@/shared/api'
import type {
  Operation,
  SystemStatus,
  TarPassport,
  TarView,
  TemplateView,
} from '@/shared/api/contracts'

import { LifecycleTab } from './LifecycleTab'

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

const TAR_DOTNET: TarView = {
  name: 'dotnet10-1.0.0.tar',
  size: 2048,
  createdAt: '2026-12-16T09:30:00.000Z',
  sha256: 'a'.repeat(64),
  passport: PASSPORT,
  template: 'docker.io/library/dotnet10:1.0.0',
  image: 'dotnet10',
}

function template(images: string[], sandboxes: string[]): TemplateView {
  return {
    reference: 'docker.io/library/dotnet10:1.0.0',
    repository: 'docker.io/library/dotnet10',
    tag: '1.0.0',
    digest: 'sha256:dotnet',
    size: 1463351868,
    flavor: 'opencode',
    createdAt: '2026-12-16T09:00:00.000Z',
    images,
    sandboxes,
  }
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

function stubClipboard(): ReturnType<typeof vi.fn> {
  const writeText = vi.fn<(text: string) => Promise<void>>()
  writeText.mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
  return writeText
}

function renderTab() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <LifecycleTab imageId="dotnet10" />
      </QueryClientProvider>
    ),
  })
  const imageBuildRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/images/$imageId/build',
    component: () => null,
  })
  const operationRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/operations/$id',
    component: () => null,
  })
  const storesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/distribution/stores',
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      imageBuildRoute,
      operationRoute,
      storesRoute,
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
}

function mockBase(demo: boolean) {
  vi.spyOn(api, 'systemStatus').mockResolvedValue(status(demo))
  vi.spyOn(api, 'listImages').mockResolvedValue([
    {
      id: 'dotnet10',
      title: '.NET 10',
      hash: 'h1',
      modifiedAt: '2026-12-16T10:00:00.000Z',
    },
  ])
  vi.spyOn(api, 'listStores').mockResolvedValue([])
  // Блок публикаций проверяется отдельно (ImageEditorStore.test)
  vi.spyOn(api, 'publications').mockResolvedValue([])
}

afterEach(async () => {
  vi.restoreAllMocks()
  Reflect.deleteProperty(navigator, 'clipboard')
  await i18n.changeLanguage('ru')
})

describe('LifecycleTab — шаблон образа', () => {
  it('свободный шаблон: ссылка и «Удалить шаблон» с подтверждением', async () => {
    const user = userEvent.setup()
    mockBase(false)
    vi.spyOn(api, 'listTemplates').mockResolvedValue([
      template(['dotnet10'], []),
    ])
    vi.spyOn(api, 'listTars').mockResolvedValue([])
    const removeOp = operation('op-rm', 'template.remove')
    const removeTemplate = vi
      .spyOn(api, 'removeTemplate')
      .mockResolvedValue(removeOp)
    vi.spyOn(api, 'getOperation').mockResolvedValue(removeOp)
    renderTab()

    expect(
      await screen.findByText('docker.io/library/dotnet10:1.0.0'),
    ).toBeInTheDocument()
    // Под заголовками нет абзацев-описаний (T-3.12.33): только состояние
    expect(
      screen.queryByText(
        'Шаблон образа в хранилище sbx: появляется после успешной сборки.',
      ),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText('Файл <имя>-<версия>.tar в папке раздачи библиотеки.'),
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Удалить шаблон' }))

    const dialog = await screen.findByRole('dialog', {
      name: 'Удаление шаблона docker.io/library/dotnet10:1.0.0',
    })
    expect(
      within(dialog).getByText(
        'Шаблон удалится из локальных шаблонов; тар в папке раздачи останется.',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'шаблон docker.io/library/dotnet10:1.0.0 в локальных шаблонах',
      ),
    ).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))
    await waitFor(() =>
      expect(removeTemplate).toHaveBeenCalledWith(
        'docker.io/library/dotnet10:1.0.0',
      ),
    )
    expect(
      await screen.findByText('Удаляю шаблон docker.io/library/dotnet10:1.0.0'),
    ).toBeInTheDocument()
  })

  it('шаблон занят песочницами: кнопка недоступна с пояснением', async () => {
    mockBase(false)
    vi.spyOn(api, 'listTemplates').mockResolvedValue([
      template(['dotnet10'], ['dotnet10']),
    ])
    vi.spyOn(api, 'listTars').mockResolvedValue([])
    renderTab()

    expect(
      await screen.findByText('Используется песочницами: dotnet10'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Удалить шаблон' }),
    ).toBeDisabled()
  })

  it('шаблона нет: состояние с подсказкой о сборке', async () => {
    mockBase(false)
    vi.spyOn(api, 'listTemplates').mockResolvedValue([])
    vi.spyOn(api, 'listTars').mockResolvedValue([])
    renderTab()

    expect(
      await screen.findByText('Шаблона в хранилище sbx нет'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Соберите образ — шаблон появится/),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Удалить шаблон' }),
    ).not.toBeInTheDocument()
  })
})

describe('LifecycleTab — тар образа', () => {
  it('тар есть: размер, дата, сумма с копированием, паспорт', async () => {
    const user = userEvent.setup()
    const writeText = stubClipboard()
    mockBase(false)
    vi.spyOn(api, 'listTemplates').mockResolvedValue([
      template(['dotnet10'], []),
    ])
    vi.spyOn(api, 'listTars').mockResolvedValue([TAR_DOTNET])
    renderTab()

    expect(await screen.findByText('dotnet10-1.0.0.tar')).toBeInTheDocument()
    expect(screen.getByText(/2\s*КБ/)).toBeInTheDocument()
    expect(screen.getByText('16.12.2026')).toBeInTheDocument()
    expect(screen.getByText(`${'a'.repeat(12)}…`)).toBeInTheDocument()
    expect(screen.getByText('есть')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Копировать' }))
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('a'.repeat(64))
    })
  })

  it('действия открывают правильные диалоги: экспорт, копирование, публикация', async () => {
    const user = userEvent.setup()
    mockBase(false)
    vi.spyOn(api, 'listTemplates').mockResolvedValue([
      template(['dotnet10'], []),
    ])
    vi.spyOn(api, 'listTars').mockResolvedValue([TAR_DOTNET])
    vi.spyOn(api, 'releaseStatus').mockResolvedValue({
      available: true,
      loggedIn: true,
      account: 'octocat',
    })
    renderTab()

    await screen.findByText('dotnet10-1.0.0.tar')

    await user.click(
      screen.getByRole('button', { name: 'Экспортировать в тар…' }),
    )
    const exportDialog = await screen.findByRole('dialog', {
      name: 'Экспорт образа в тар',
    })
    // Образ карточки выбран заранее
    expect(
      within(exportDialog).getByRole('radio', { name: /dotnet10/ }),
    ).toBeChecked()
    await user.keyboard('{Escape}')

    await user.click(
      screen.getByRole('button', { name: 'Копировать в папку…' }),
    )
    const copyDialog = await screen.findByRole('dialog', {
      name: 'Копирование тара в папку',
    })
    expect(
      within(copyDialog).getByText('Тар: dotnet10-1.0.0.tar'),
    ).toBeInTheDocument()
    await user.keyboard('{Escape}')

    await user.click(
      screen.getByRole('button', { name: 'Опубликовать на GitHub…' }),
    )
    const publishDialog = await screen.findByRole('dialog', {
      name: 'Публикация релиза на GitHub',
    })
    expect(
      within(publishDialog).getByRole('checkbox', {
        name: 'dotnet10-1.0.0.tar',
      }),
    ).toBeChecked()
    expect(within(publishDialog).getByLabelText('Тег')).toHaveValue(
      'vdotnet10-1.0.0',
    )
  })

  it('тара нет: состояние с подсказкой, копирование и публикация скрыты', async () => {
    const user = userEvent.setup()
    mockBase(false)
    vi.spyOn(api, 'listTemplates').mockResolvedValue([
      template(['dotnet10'], []),
    ])
    vi.spyOn(api, 'listTars').mockResolvedValue([])
    renderTab()

    expect(await screen.findByText('Тара нет')).toBeInTheDocument()
    expect(screen.getByText(/Экспортируйте образ в тар/)).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Копировать в папку…' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Опубликовать на GitHub…' }),
    ).not.toBeInTheDocument()

    await user.click(
      screen.getByRole('button', { name: 'Экспортировать в тар…' }),
    )
    expect(
      await screen.findByRole('dialog', { name: 'Экспорт образа в тар' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Удалить' }),
    ).not.toBeInTheDocument()
  })

  it('удаление тара: подтверждение, removeTars с именем и обновление списка', async () => {
    const user = userEvent.setup()
    mockBase(false)
    vi.spyOn(api, 'listTemplates').mockResolvedValue([
      template(['dotnet10'], []),
    ])
    let tarsCalls = 0
    vi.spyOn(api, 'listTars').mockImplementation(async () => {
      tarsCalls += 1
      return tarsCalls === 1 ? [TAR_DOTNET] : []
    })
    const removeTars = vi
      .spyOn(api, 'removeTars')
      .mockResolvedValue([
        { name: TAR_DOTNET.name, removed: true, error: null },
      ])
    renderTab()

    await screen.findByText('dotnet10-1.0.0.tar')
    await user.click(screen.getByRole('button', { name: 'Удалить' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Удалить тар «dotnet10-1.0.0.tar»?',
    })
    expect(
      within(dialog).getByText(
        'Удаляются файлы таров, файлы сумм и паспорты в папке раздачи библиотеки. Шаблон среди локальных шаблонов и образ не затрагиваются. Действие нельзя отменить.',
      ),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('dotnet10-1.0.0.tar')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))

    await waitFor(() =>
      expect(removeTars).toHaveBeenCalledWith(['dotnet10-1.0.0.tar']),
    )
    expect(await screen.findByText('Тара нет')).toBeInTheDocument()
  })

  it('удаление тара не удалось: уведомление с именем и причиной', async () => {
    const user = userEvent.setup()
    mockBase(false)
    vi.spyOn(api, 'listTemplates').mockResolvedValue([
      template(['dotnet10'], []),
    ])
    vi.spyOn(api, 'listTars').mockResolvedValue([TAR_DOTNET])
    vi.spyOn(api, 'removeTars').mockResolvedValue([
      {
        name: TAR_DOTNET.name,
        removed: false,
        error: {
          code: 'tar.busy',
          params: { name: TAR_DOTNET.name },
          technical: 'tar is busy',
          details: [],
          hints: [],
          output: '',
        },
      },
    ])
    renderTab()

    await screen.findByText('dotnet10-1.0.0.tar')
    await user.click(screen.getByRole('button', { name: 'Удалить' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Удалить тар «dotnet10-1.0.0.tar»?',
    })
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))

    expect(
      await screen.findByText('Удалить тары не удалось'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'dotnet10-1.0.0.tar: Тар «dotnet10-1.0.0.tar» занят идущей операцией — дождитесь её окончания',
      ),
    ).toBeInTheDocument()
  })

  it('отменяемая идущая операция экспорта: кнопка отмены подаёт отмену', async () => {
    const user = userEvent.setup()
    mockBase(false)
    vi.spyOn(api, 'listTemplates').mockResolvedValue([
      template(['dotnet10'], []),
    ])
    vi.spyOn(api, 'listTars').mockResolvedValue([TAR_DOTNET])
    const running: Operation = {
      ...operation('op-export', 'image.export', 'running'),
      cancellable: true,
      progress: { done: 1, total: 4, unit: 'steps', rate: null },
    }
    vi.spyOn(api, 'exportImage').mockResolvedValue(running)
    vi.spyOn(api, 'getOperation').mockResolvedValue(running)
    const cancel = vi.spyOn(api, 'cancelOperation').mockResolvedValue({
      ...running,
      status: 'cancelling',
      cancellable: false,
    })
    renderTab()

    await screen.findByText('dotnet10-1.0.0.tar')
    await user.click(
      screen.getByRole('button', { name: 'Экспортировать в тар…' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Экспорт образа в тар',
    })
    await user.click(
      within(dialog).getByRole('button', { name: 'Экспортировать' }),
    )
    expect(await screen.findByText('выполняется')).toBeInTheDocument()
    const cancelButton = await screen.findByRole('button', {
      name: 'Отменить',
    })
    await user.click(cancelButton)
    await waitFor(() => expect(cancel).toHaveBeenCalledWith('op-export'))
  })

  it('неотменяемая идущая операция без кнопки, прерванная показывает строку', async () => {
    const user = userEvent.setup()
    mockBase(false)
    vi.spyOn(api, 'listTemplates').mockResolvedValue([
      template(['dotnet10'], []),
    ])
    vi.spyOn(api, 'listTars').mockResolvedValue([TAR_DOTNET])
    const running: Operation = {
      ...operation('op-export', 'image.export', 'running'),
      cancellable: false,
    }
    vi.spyOn(api, 'exportImage').mockResolvedValue(running)
    let resolveGet!: (operation: Operation) => void
    const pending = new Promise<Operation>((resolve) => {
      resolveGet = resolve
    })
    vi.spyOn(api, 'getOperation').mockReturnValue(pending)
    renderTab()

    await screen.findByText('dotnet10-1.0.0.tar')
    await user.click(
      screen.getByRole('button', { name: 'Экспортировать в тар…' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Экспорт образа в тар',
    })
    await user.click(
      within(dialog).getByRole('button', { name: 'Экспортировать' }),
    )
    expect(await screen.findByText('выполняется')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Отменить' }),
    ).not.toBeInTheDocument()

    resolveGet({
      ...running,
      status: 'interrupted',
      finishedAt: '2026-12-16T10:00:02.000Z',
    })
    expect(await screen.findByText('Операция прервана')).toBeInTheDocument()
  })
})

describe('LifecycleTab — демо-режим', () => {
  it('меняющие действия скрыты, показано объяснение', async () => {
    mockBase(true)
    vi.spyOn(api, 'listTemplates').mockResolvedValue([
      template(['dotnet10'], []),
    ])
    vi.spyOn(api, 'listTars').mockResolvedValue([TAR_DOTNET])
    renderTab()

    expect(
      await screen.findByText(
        /Демо-режим: удаление шаблона и действия с таром/,
      ),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Удалить шаблон' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Экспортировать в тар…' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Копировать в папку…' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Опубликовать на GitHub…' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Удалить' }),
    ).not.toBeInTheDocument()
    // Сведения при этом видны
    expect(
      screen.getByText('docker.io/library/dotnet10:1.0.0'),
    ).toBeInTheDocument()
    expect(screen.getByText('dotnet10-1.0.0.tar')).toBeInTheDocument()
  })
})
