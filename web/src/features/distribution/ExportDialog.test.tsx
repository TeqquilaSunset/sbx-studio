// Тесты упаковки кита в zip из диалога экспорта (T-3.5.3, FR-DST-06):
// действие рядом с экспортом тара, уведомление с путём и суммой, карточка
// render.not_rendered с переходом к сборке образа.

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
  KitZipView,
  Operation,
  StoreSummary,
  SystemStatus,
  TemplateView,
} from '@/shared/api/contracts'

import { ExportDialog } from './ExportDialog'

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

const TEMPLATE: TemplateView = {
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

// Диалог открывается напрямую: с «Раздачи» таблицы таров больше нет,
// точка входа — карточка образа (вкладка «Шаблон и тар»)
function renderDialog(initialImageId?: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <ExportDialog
          open
          initialImageId={initialImageId ?? null}
          onClose={() => {}}
          onStarted={() => {}}
        />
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

async function openExportDialog(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await screen.findByRole('dialog', {
    name: 'Экспорт образа в тар',
  })
  const radio = await within(dialog).findByRole('radio', { name: /dotnet10/ })
  await user.click(radio)
  return dialog
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('Упаковка кита в zip (T-3.5.3)', () => {
  it('упаковывает кит выбранного образа и показывает путь и сумму', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([])
    vi.spyOn(api, 'listTemplates').mockResolvedValue([TEMPLATE])
    vi.spyOn(api, 'listImages').mockResolvedValue([
      {
        id: 'dotnet10',
        title: '.NET 10',
        hash: 'h1',
        modifiedAt: '2026-12-16T10:00:00.000Z',
      },
    ])
    const zip: KitZipView = {
      name: 'dotnet10-1.0.0-kit.zip',
      path: 'C:/lib/.studio/dist/dotnet10-1.0.0-kit.zip',
      size: 4096,
      sha256: 'b'.repeat(64),
      createdAt: '2026-12-16T10:00:00.000Z',
      image: 'dotnet10',
      version: '1.0.0',
      files: ['kit.yaml', 'Dockerfile'],
    }
    const zipKit = vi.spyOn(api, 'zipKit').mockResolvedValue(zip)
    renderDialog()

    const dialog = await openExportDialog(user)
    const button = within(dialog).getByRole('button', {
      name: 'Упаковать кит в zip',
    })
    expect(button).toBeEnabled()
    await user.click(button)

    await waitFor(() => expect(zipKit).toHaveBeenCalledWith('dotnet10'))
    expect(
      await within(dialog).findByText(
        'Кит упакован в zip: dotnet10-1.0.0-kit.zip',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Путь: C:/lib/.studio/dist/dotnet10-1.0.0-kit.zip',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(`Сумма sha256: ${'b'.repeat(64)}`),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('dialog', { name: 'Экспорт образа в тар' }),
    ).toBeInTheDocument()
  })

  it('render.not_rendered — карточка с действием на сборку', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([])
    vi.spyOn(api, 'listTemplates').mockResolvedValue([TEMPLATE])
    vi.spyOn(api, 'listImages').mockResolvedValue([
      {
        id: 'dotnet10',
        title: '.NET 10',
        hash: 'h1',
        modifiedAt: '2026-12-16T10:00:00.000Z',
      },
    ])
    vi.spyOn(api, 'zipKit').mockRejectedValue(
      new ApiError(409, {
        code: 'render.not_rendered',
        params: { name: 'dotnet10' },
        technical: 'no render manifest',
        details: [],
        hints: ['render.hint.render_first'],
        output: '',
      }),
    )
    renderDialog()

    const dialog = await openExportDialog(user)
    await user.click(
      within(dialog).getByRole('button', { name: 'Упаковать кит в zip' }),
    )

    expect(
      await within(dialog).findByText('Упаковать кит в zip не удалось'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Для dotnet10 рендера ещё не было'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Запустите «Предпросмотр рендера» на вкладке «Проверки» и повторите',
      ),
    ).toBeInTheDocument()
    const goToBuild = within(dialog).getByRole('link', {
      name: 'Перейти к сборке',
    })
    expect(goToBuild).toHaveAttribute('href', '/images/dotnet10/build')
  })
})

const STORE_OCI: StoreSummary = {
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

const STORE_FILE: StoreSummary = {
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

const PUBLISH_RESULT = {
  reference: 'nexus.corp.local:8443/sbx/dotnet10-kit:1.0.0',
  digest: `sha256:${'d'.repeat(64)}`,
  size: 1024 * 1024,
}

function publishOperation(
  id: string,
  statusValue: Operation['status'],
  overrides: Partial<Operation> = {},
): Operation {
  return {
    id,
    type: 'dist.push',
    status: statusValue,
    title: {
      code: 'op.dist.push',
      params: {
        store: 'Корпоративный Nexus',
        image: 'dotnet10',
        version: '1.0.0',
      },
    },
    object: 'corp-nexus',
    queueClass: 'store:corp-nexus',
    createdAt: '2026-12-16T10:00:00.000Z',
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt: null,
    steps: [],
    progress: null,
    cancellable: true,
    logSize: 0,
    logLines: 0,
    error: null,
    ...overrides,
  }
}

function mockPublishDialogBase(stores: StoreSummary[] = [STORE_OCI]) {
  vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
  vi.spyOn(api, 'listTars').mockResolvedValue([])
  vi.spyOn(api, 'listTemplates').mockResolvedValue([TEMPLATE])
  vi.spyOn(api, 'listImages').mockResolvedValue([
    {
      id: 'dotnet10',
      title: '.NET 10',
      hash: 'h1',
      modifiedAt: '2026-12-16T10:00:00.000Z',
    },
  ])
  vi.spyOn(api, 'listStores').mockResolvedValue(stores)
}

async function chooseOciStore(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
) {
  const store = await within(dialog).findByRole('radio', {
    name: /Корпоративный Nexus/,
  })
  await user.click(store)
}

async function confirmPublish(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await screen.findByRole('dialog', {
    name: 'Опубликовать кит в хранилище?',
  })
  await user.click(within(dialog).getByRole('button', { name: 'Опубликовать' }))
}

describe('Публикация кита в хранилище (T-3.1.10)', () => {
  it('выбор OCI-хранилища, подтверждение, прогресс и отмена', async () => {
    const user = userEvent.setup()
    mockPublishDialogBase([STORE_OCI, STORE_FILE])
    const running = publishOperation('op-kit', 'running', {
      steps: [
        {
          id: 'builder',
          title: { code: 'step.dist.push.builder' },
          status: 'succeeded',
        },
        {
          id: 'build',
          title: { code: 'step.dist.push.build' },
          status: 'running',
        },
      ],
      progress: { done: 2048, total: 4096, unit: 'bytes', rate: 1024 },
    })
    const publishKit = vi.spyOn(api, 'publishKit').mockResolvedValue(running)
    vi.spyOn(api, 'getOperation').mockResolvedValue(running)
    const cancel = vi.spyOn(api, 'cancelOperation').mockResolvedValue({
      ...running,
      status: 'cancelling',
      cancellable: false,
    })
    renderDialog()

    const dialog = await openExportDialog(user)
    expect(
      await within(dialog).findByText('Публикация кита в хранилище'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Кит v3: Docker Buildx → OCI-образ `<образ>-kit:<версия>`',
      ),
    ).toBeInTheDocument()
    const storeRadio = await within(dialog).findByRole('radio', {
      name: /Корпоративный Nexus/,
    })
    expect(
      within(dialog).queryByRole('radio', { name: /Резервные тары/ }),
    ).not.toBeInTheDocument()
    const publishButton = within(dialog).getByRole('button', {
      name: 'Опубликовать кит…',
    })
    expect(publishButton).toBeDisabled()
    await user.click(storeRadio)
    expect(publishButton).toBeEnabled()
    await user.click(publishButton)

    const confirm = await screen.findByRole('dialog', {
      name: 'Опубликовать кит в хранилище?',
    })
    expect(
      within(confirm).getByText(
        /Кит образа «dotnet10» будет собран через Docker Buildx и отправлен в хранилище «Корпоративный Nexus»/,
      ),
    ).toBeInTheDocument()
    expect(
      within(confirm).getByText(
        'Новый OCI-образ кита dotnet10-kit в хранилище «Корпоративный Nexus»',
      ),
    ).toBeInTheDocument()
    await confirmPublish(user)

    await waitFor(() =>
      expect(publishKit).toHaveBeenCalledWith('dotnet10', {
        store: 'corp-nexus',
        replace: false,
      }),
    )
    const progressBlock = await within(dialog).findByTestId(
      'kit-publish-progress',
    )
    expect(
      within(progressBlock).getByText(
        'Сборка образа кита через Buildx в OCI-layout',
      ),
    ).toBeInTheDocument()
    expect(within(progressBlock).getByRole('progressbar')).toBeInTheDocument()
    expect(
      within(progressBlock).getByText(/2.*КБ из 4.*КБ · 1.*КБ\/с/),
    ).toBeInTheDocument()
    const exportButton = within(dialog).getByRole('button', {
      name: 'Экспортировать',
    })
    expect(exportButton).toBeDisabled()
    expect(exportButton).toHaveAttribute(
      'title',
      'Дождитесь окончания публикации кита',
    )
    expect(exportButton).toHaveAttribute(
      'aria-description',
      'Дождитесь окончания публикации кита',
    )
    const cancelButton = within(progressBlock).getByRole('button', {
      name: 'Отменить публикацию',
    })
    await user.click(cancelButton)
    await waitFor(() => expect(cancel).toHaveBeenCalledWith('op-kit'))
  })

  it('сбой отмены публикации показывает «Не удалось отменить операцию» и причину', async () => {
    const user = userEvent.setup()
    mockPublishDialogBase([STORE_OCI])
    const running = publishOperation('op-kit', 'running')
    vi.spyOn(api, 'publishKit').mockResolvedValue(running)
    vi.spyOn(api, 'getOperation').mockResolvedValue(running)
    vi.spyOn(api, 'cancelOperation').mockRejectedValue(
      new Error('network down'),
    )
    renderDialog()

    const dialog = await openExportDialog(user)
    await chooseOciStore(user, dialog)
    await user.click(
      within(dialog).getByRole('button', { name: 'Опубликовать кит…' }),
    )
    await confirmPublish(user)
    const progressBlock = await within(dialog).findByTestId(
      'kit-publish-progress',
    )
    await user.click(
      within(progressBlock).getByRole('button', {
        name: 'Отменить публикацию',
      }),
    )

    expect(
      await within(progressBlock).findByText('Не удалось отменить операцию'),
    ).toBeInTheDocument()
    expect(
      within(progressBlock).getByText(
        'Неизвестная ошибка — подробности в журнале операций',
      ),
    ).toBeInTheDocument()
  })

  it('store.tag_exists — перезапись с подтверждением версии и итог операции', async () => {
    const user = userEvent.setup()
    mockPublishDialogBase()
    const done = publishOperation('op-kit-done', 'succeeded', {
      cancellable: false,
      steps: [
        {
          id: 'builder',
          title: { code: 'step.dist.push.builder' },
          status: 'succeeded',
        },
        {
          id: 'build',
          title: { code: 'step.dist.push.build' },
          status: 'succeeded',
        },
        {
          id: 'push',
          title: { code: 'step.dist.push.push' },
          status: 'succeeded',
          detail: PUBLISH_RESULT,
        },
        {
          id: 'verify',
          title: { code: 'step.dist.push.verify' },
          status: 'succeeded',
          detail: PUBLISH_RESULT,
        },
      ],
    })
    const publishKit = vi
      .spyOn(api, 'publishKit')
      .mockRejectedValueOnce(
        new ApiError(409, {
          code: 'store.tag_exists',
          params: { image: 'dotnet10-kit', version: '1.0.0' },
          technical: 'tag exists',
          details: [],
          hints: ['store.hint.tag_exists'],
          output: '',
        }),
      )
      .mockResolvedValueOnce(done)
    vi.spyOn(api, 'getOperation').mockResolvedValue(done)
    renderDialog()

    const dialog = await openExportDialog(user)
    await chooseOciStore(user, dialog)
    await user.click(
      within(dialog).getByRole('button', { name: 'Опубликовать кит…' }),
    )
    await confirmPublish(user)

    expect(
      await within(dialog).findByText('Перезаписать тег кита'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Образ с тегом 1.0.0 уже есть в хранилище. Чтобы перезаписать его, введите версию ещё раз.',
      ),
    ).toBeInTheDocument()
    const overwrite = within(dialog).getByRole('button', {
      name: 'Перезаписать и опубликовать',
    })
    expect(overwrite).toBeDisabled()
    await user.type(
      within(dialog).getByLabelText('Версия для подтверждения'),
      '1.0.0',
    )
    expect(overwrite).toBeEnabled()
    await user.click(overwrite)

    await waitFor(() =>
      expect(publishKit).toHaveBeenLastCalledWith('dotnet10', {
        store: 'corp-nexus',
        replace: true,
        confirmedTag: '1.0.0',
      }),
    )
    const progressBlock = await within(dialog).findByTestId(
      'kit-publish-progress',
    )
    expect(
      await within(progressBlock).findByText('Кит опубликован: dotnet10-kit'),
    ).toBeInTheDocument()
    expect(
      within(progressBlock).getByText(PUBLISH_RESULT.reference),
    ).toBeInTheDocument()
    expect(
      within(progressBlock).getByText(PUBLISH_RESULT.digest),
    ).toBeInTheDocument()
    expect(within(progressBlock).getByText(/Размер:/)).toBeInTheDocument()
    expect(
      within(progressBlock).getByRole('link', { name: 'Открыть операцию' }),
    ).toHaveAttribute('href', '/operations/op-kit-done')
  })

  it('нет OCI-хранилищ — подсказка со ссылкой на экран хранилищ', async () => {
    const user = userEvent.setup()
    mockPublishDialogBase([STORE_FILE])
    renderDialog()

    const dialog = await openExportDialog(user)
    expect(
      await within(dialog).findByText('Нет подключённых OCI-хранилищ.'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('link', { name: 'Открыть хранилища' }),
    ).toHaveAttribute('href', '/distribution/stores')
    expect(
      within(dialog).getByRole('button', { name: 'Опубликовать кит…' }),
    ).toBeDisabled()
  })

  it('ошибка сборщика — карточка с переводом и подсказкой', async () => {
    const user = userEvent.setup()
    mockPublishDialogBase()
    vi.spyOn(api, 'publishKit').mockRejectedValue(
      new ApiError(503, {
        code: 'builder.docker_missing',
        params: {},
        technical: 'builder is not configured',
        details: [],
        hints: ['builder.hint.install_docker'],
        output: '',
      }),
    )
    renderDialog()

    const dialog = await openExportDialog(user)
    await chooseOciStore(user, dialog)
    await user.click(
      within(dialog).getByRole('button', { name: 'Опубликовать кит…' }),
    )
    await confirmPublish(user)

    expect(
      await within(dialog).findByText('Опубликовать кит не удалось'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Команда docker не найдена: сборщик китов недоступен.',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Установите Docker Desktop с Buildx и повторите публикацию кита',
      ),
    ).toBeInTheDocument()
  })

  it('в демо-режиме публикация кита недоступна с пояснением', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(true))
    vi.spyOn(api, 'listTemplates').mockResolvedValue([TEMPLATE])
    vi.spyOn(api, 'listImages').mockResolvedValue([
      {
        id: 'dotnet10',
        title: '.NET 10',
        hash: 'h1',
        modifiedAt: '2026-12-16T10:00:00.000Z',
      },
    ])
    vi.spyOn(api, 'listStores').mockResolvedValue([STORE_OCI])
    renderDialog()

    expect(
      await screen.findByText('Демо-режим: публикация кита недоступна.'),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Опубликовать кит…' }),
    ).not.toBeInTheDocument()
  })
})

describe('Точка входа карточки образа (T-3.11.10)', () => {
  it('образ из initialImageId выбран заранее, экспорт доступен сразу', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([])
    vi.spyOn(api, 'listTemplates').mockResolvedValue([TEMPLATE])
    vi.spyOn(api, 'listImages').mockResolvedValue([
      {
        id: 'dotnet10',
        title: '.NET 10',
        hash: 'h1',
        modifiedAt: '2026-12-16T10:00:00.000Z',
      },
    ])
    renderDialog('dotnet10')

    const dialog = await screen.findByRole('dialog', {
      name: 'Экспорт образа в тар',
    })
    const radio = await within(dialog).findByRole('radio', { name: /dotnet10/ })
    expect(radio).toBeChecked()
    expect(
      within(dialog).getByRole('button', { name: 'Экспортировать' }),
    ).toBeEnabled()
  })
})

describe('Диалог экспорта — Ctrl+Enter', () => {
  it('экспортирует выбранный образ; без выбора ничего не происходит', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([])
    vi.spyOn(api, 'listTemplates').mockResolvedValue([TEMPLATE])
    vi.spyOn(api, 'listImages').mockResolvedValue([
      {
        id: 'dotnet10',
        title: '.NET 10',
        hash: 'h1',
        modifiedAt: '2026-12-16T10:00:00.000Z',
      },
    ])
    const exportImage = vi.spyOn(api, 'exportImage').mockResolvedValue({
      id: 'op-export',
      type: 'image.export',
      status: 'running',
      title: { code: 'op.image.export', params: {} },
      object: 'dotnet10',
      queueClass: 'image:dotnet10',
      createdAt: '2026-12-16T10:00:00.000Z',
      startedAt: '2026-12-16T10:00:00.000Z',
      finishedAt: null,
      steps: [],
      progress: null,
      cancellable: false,
      logSize: 0,
      logLines: 0,
      error: null,
    })
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Экспорт образа в тар',
    })
    await within(dialog).findByRole('radio', { name: /dotnet10/ })
    dialog.focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(exportImage).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('radio', { name: /dotnet10/ }))
    dialog.focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() => expect(exportImage).toHaveBeenCalledWith('dotnet10'))
  })
})
