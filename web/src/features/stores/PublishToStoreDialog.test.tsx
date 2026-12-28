// Тесты диалога публикации выпуска в хранилище (T-3.1.12): выбор хранилища,
// предпросмотр паспорта, предупреждение анонимного хранилища, подтверждение
// второго класса, перезапись тега с вводом версии, прогресс/отмена/ошибки
// операции и итог публикации.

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
  ErrorBody,
  Operation,
  OperationStep,
  PublicationView,
  StorePublishPreview,
  StoreSummary,
  SystemStatus,
} from '@/shared/api/contracts'

import { PublishToStoreDialog } from './PublishToStoreDialog'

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

const PASSPORT = {
  schema: 1,
  image: 'dotnet10',
  version: '1.0.0',
  title: '.NET 10 SDK + OpenCode',
  agentKind: 'opencode',
  agentRelease: '2.5.0',
  serverPort: 4096,
  networkAllow: [
    'api.nuget.org',
    'www.nuget.org',
    'opencode.ai',
    '*.opencode.ai',
    'registry.npmjs.org',
  ],
  env: ['DOTNET_CLI_TELEMETRY_OPTOUT'],
  provider: 'zai',
  certificates: [],
  sbxVersion: 'v0.56.0',
  librarySchema: 1,
  createdAt: '2026-12-16T09:30:00.000Z',
  size: 1539819044,
  sha256: `sha256:${'0b8efc4b0495'.padEnd(64, '0')}`,
}

function preview(store: StoreSummary): StorePublishPreview {
  const anonymous = store.auth.method === 'anonymous'
  return {
    store: store.id,
    storeTitle: store.title,
    image: 'dotnet10',
    version: '1.0.0',
    title: '.NET 10 SDK + OpenCode',
    anonymous,
    passport: { ...PASSPORT },
  }
}

const PUBLICATION: PublicationView = {
  store: 'corp-nexus',
  storeTitle: 'Корпоративный Nexus',
  image: 'dotnet10',
  version: '1.0.0',
  title: '.NET 10 SDK + OpenCode',
  reference: 'nexus.corp.local:8443/sbx/dotnet10:1.0.0',
  digest: PASSPORT.sha256,
  size: 1610612736,
  publishedAt: '2026-12-16T10:05:00.000Z',
  stale: false,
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
    title: { code: `step.store.publish.${id}`, params: {} },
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
    type: 'store.publish',
    status: statusValue,
    title: {
      code: 'op.store.publish',
      params: { image: 'dotnet10', version: '1.0.0' },
    },
    object: 'dotnet10:1.0.0',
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

function renderDialog(onClose = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <PublishToStoreDialog
          open
          imageId="dotnet10"
          imageTitle=".NET 10 SDK + OpenCode"
          onClose={onClose}
        />
      </QueryClientProvider>
    ),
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
        path: '/operations/$id',
        component: () => null,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return { client, onClose }
}

async function openDialog(): Promise<HTMLElement> {
  return screen.findByRole('dialog', { name: 'Опубликовать в хранилище' })
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('PublishToStoreDialog — выбор и предпросмотр', () => {
  it('показывает хранилища и состав паспорта выбранного хранилища', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS, BACKUP])
    const previewSpy = vi
      .spyOn(api, 'publishPreview')
      .mockImplementation(async (store: string) =>
        preview(store === 'backup-tars' ? BACKUP : NEXUS),
      )
    renderDialog()

    const dialog = await openDialog()
    expect(
      await within(dialog).findByText('Корпоративный Nexus'),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('Резервные тары')).toBeInTheDocument()
    expect(
      within(dialog).getByText('Реестр OCI · nexus.corp.local:8443'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Файловое хранилище · Nexus raw · https://nexus.corp.local',
      ),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('Без входа')).toBeInTheDocument()

    expect(
      await within(dialog).findByText('Состав паспорта'),
    ).toBeInTheDocument()
    expect(previewSpy).toHaveBeenCalledWith('corp-nexus', 'dotnet10')
    expect(within(dialog).getByText('opencode 2.5.0')).toBeInTheDocument()
    expect(within(dialog).getByText('4096')).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        '5: api.nuget.org, www.nuget.org, opencode.ai, *.opencode.ai, registry.npmjs.org',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('DOTNET_CLI_TELEMETRY_OPTOUT'),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('zai')).toBeInTheDocument()
    expect(within(dialog).getByText('v0.56.0')).toBeInTheDocument()
    expect(within(dialog).getByText(/1,4\s*ГБ/)).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Опубликовать' }),
    ).toBeEnabled()

    await user.click(
      within(dialog).getByRole('radio', { name: /Резервные тары/ }),
    )
    await waitFor(() => {
      expect(previewSpy).toHaveBeenLastCalledWith('backup-tars', 'dotnet10')
    })
  })

  it('анонимное хранилище: предупреждение и подтверждение блокируют публикацию', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS, BACKUP])
    vi.spyOn(api, 'publishPreview').mockImplementation(async (store: string) =>
      preview(store === 'backup-tars' ? BACKUP : NEXUS),
    )
    const publishSpy = vi
      .spyOn(api, 'publishToStore')
      .mockResolvedValue(operation('op-pub-anon', 'succeeded'))
    vi.spyOn(api, 'getOperation').mockResolvedValue(
      operation('op-pub-anon', 'succeeded'),
    )
    vi.spyOn(api, 'publications').mockResolvedValue([PUBLICATION])
    renderDialog()

    const dialog = await openDialog()
    await within(dialog).findByText('Состав паспорта')
    await user.click(
      within(dialog).getByRole('radio', { name: /Резервные тары/ }),
    )
    expect(
      await within(dialog).findByText('Хранилище без входа'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(/раскрывает состав паспорта/),
    ).toBeInTheDocument()
    const publishButton = within(dialog).getByRole('button', {
      name: 'Опубликовать',
    })
    expect(publishButton).toBeDisabled()

    await user.click(
      within(dialog).getByRole('checkbox', {
        name: 'Понимаю, что состав паспорта будет доступен без входа',
      }),
    )
    expect(publishButton).toBeEnabled()
    await user.click(publishButton)

    expect(
      await within(dialog).findByText('Опубликовать выпуск dotnet10 1.0.0?'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        /Выпуск будет отправлен в хранилище «Резервные тары»/,
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(/действие второго класса опасности/),
    ).toBeInTheDocument()
    await user.click(
      within(dialog).getByRole('button', { name: 'Опубликовать' }),
    )
    await waitFor(() => {
      expect(publishSpy).toHaveBeenCalledWith('backup-tars', {
        image: 'dotnet10',
        version: '1.0.0',
      })
    })
  })

  it('нет хранилищ: подсказка и ссылка на экран хранилищ', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([])
    renderDialog()

    const dialog = await openDialog()
    expect(
      await within(dialog).findByText('Нет подключённых хранилищ'),
    ).toBeInTheDocument()
    const link = within(dialog).getByRole('link', {
      name: 'Добавить хранилище',
    })
    expect(link).toHaveAttribute('href', '/distribution/stores')
    expect(
      within(dialog).getByRole('button', { name: 'Опубликовать' }),
    ).toBeDisabled()
  })

  it('в демо-режиме показывает пояснение и запрещает публикацию', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(true))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'publishPreview').mockResolvedValue(preview(NEXUS))
    const publishSpy = vi.spyOn(api, 'publishToStore')
    renderDialog()

    const dialog = await openDialog()
    expect(
      await within(dialog).findByText(
        'Демо-режим: публикация в хранилище недоступна без настоящего sbx.',
      ),
    ).toBeInTheDocument()
    await within(dialog).findByText('Состав паспорта')
    expect(
      within(dialog).getByRole('button', { name: 'Опубликовать' }),
    ).toBeDisabled()
    dialog.focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(publishSpy).not.toHaveBeenCalled()
    expect(
      within(dialog).queryByText('Опубликовать выпуск dotnet10 1.0.0?'),
    ).toBeNull()
  })
})

describe('PublishToStoreDialog — публикация и перезапись', () => {
  it('Ctrl+Enter переводит на подтверждение и отправляет выпуск', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'publishPreview').mockResolvedValue(preview(NEXUS))
    const publishSpy = vi
      .spyOn(api, 'publishToStore')
      .mockResolvedValue(operation('op-pub-1', 'running'))
    vi.spyOn(api, 'getOperation').mockResolvedValue(
      operation('op-pub-1', 'running'),
    )
    renderDialog()

    const dialog = await openDialog()
    await within(dialog).findByText('Состав паспорта')
    dialog.focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(
      await within(dialog).findByText('Опубликовать выпуск dotnet10 1.0.0?'),
    ).toBeInTheDocument()
    expect(publishSpy).not.toHaveBeenCalled()

    dialog.focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() =>
      expect(publishSpy).toHaveBeenCalledWith('corp-nexus', {
        image: 'dotnet10',
        version: '1.0.0',
      }),
    )
  })

  it('подтверждение, прогресс по байтам, успех и итог публикации', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'publishPreview').mockResolvedValue(preview(NEXUS))
    const running = operation('op-pub-1', 'running', {
      steps: [
        step('prepare', 'succeeded'),
        step('passport', 'running'),
        step('upload', 'pending'),
        step('verify', 'pending'),
        step('record', 'pending'),
      ],
      progress: {
        done: 1024,
        total: 4096,
        unit: 'bytes',
        rate: 2048,
      },
      cancellable: true,
    })
    const succeeded = operation('op-pub-1', 'succeeded', {
      steps: running.steps?.map((item) => ({
        ...item,
        status: 'succeeded' as const,
      })),
      cancellable: false,
    })
    const publishSpy = vi
      .spyOn(api, 'publishToStore')
      .mockResolvedValue(running)
    vi.spyOn(api, 'getOperation')
      .mockResolvedValueOnce(running)
      .mockResolvedValue(succeeded)
    const publicationsSpy = vi
      .spyOn(api, 'publications')
      .mockResolvedValue([PUBLICATION])
    renderDialog()

    const dialog = await openDialog()
    await within(dialog).findByText('Состав паспорта')
    await user.click(
      within(dialog).getByRole('button', { name: 'Опубликовать' }),
    )
    expect(
      await within(dialog).findByText('Опубликовать выпуск dotnet10 1.0.0?'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Опубликовать выпуск dotnet10 1.0.0?'),
    ).toBeInTheDocument()
    await user.click(
      within(dialog).getByRole('button', { name: 'Опубликовать' }),
    )

    await waitFor(() => {
      expect(publishSpy).toHaveBeenCalledWith('corp-nexus', {
        image: 'dotnet10',
        version: '1.0.0',
      })
    })
    expect(
      await within(dialog).findByText('Публикую dotnet10:1.0.0'),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('Сборка паспорта')).toBeInTheDocument()
    expect(within(dialog).getByText('Отправка блоков')).toBeInTheDocument()
    expect(within(dialog).getByText(/1\s*КБ из 4\s*КБ/)).toBeInTheDocument()
    expect(within(dialog).getByRole('progressbar')).toHaveAttribute(
      'aria-valuenow',
      '25',
    )

    const result = await within(dialog).findByTestId(
      'publish-result',
      {},
      { timeout: 3000 },
    )
    expect(within(result).getByText('Выпуск опубликован')).toBeInTheDocument()
    expect(
      within(result).getByText('nexus.corp.local:8443/sbx/dotnet10:1.0.0'),
    ).toBeInTheDocument()
    expect(within(result).getByText('sha256:0b8e…')).toBeInTheDocument()
    expect(within(result).getByText(/1,5\s*ГБ/)).toBeInTheDocument()
    expect(within(dialog).queryByRole('progressbar')).not.toBeInTheDocument()
    await waitFor(() => {
      expect(publicationsSpy).toHaveBeenCalledWith('dotnet10', 'corp-nexus')
    })
    expect(
      within(dialog).getAllByRole('button', { name: 'Закрыть' }).length,
    ).toBeGreaterThan(0)
  })

  it('существующий тег: блок перезаписи, ввод версии и повтор с replace и confirmedTag', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'publishPreview').mockResolvedValue(preview(NEXUS))
    const publishSpy = vi
      .spyOn(api, 'publishToStore')
      .mockRejectedValueOnce(
        new ApiError(
          409,
          errorBody('store.tag_exists', {
            image: 'dotnet10',
            version: '1.0.0',
          }),
        ),
      )
      .mockResolvedValueOnce(operation('op-pub-replace', 'succeeded'))
    vi.spyOn(api, 'getOperation').mockResolvedValue(
      operation('op-pub-replace', 'succeeded'),
    )
    vi.spyOn(api, 'publications').mockResolvedValue([
      { ...PUBLICATION, reference: 'nexus.corp.local:8443/sbx/dotnet10:1.0.0' },
    ])
    renderDialog()

    const dialog = await openDialog()
    await within(dialog).findByText('Состав паспорта')
    await user.click(
      within(dialog).getByRole('button', { name: 'Опубликовать' }),
    )
    await within(dialog).findByText('Опубликовать выпуск dotnet10 1.0.0?')
    await user.click(
      within(dialog).getByRole('button', { name: 'Опубликовать' }),
    )

    expect(
      await within(dialog).findByText('Выпуск с этим тегом уже есть'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Выпуск dotnet10:1.0.0 уже существует в хранилище. Перезапись — действие третьего класса опасности.',
      ),
    ).toBeInTheDocument()
    const replaceButton = within(dialog).getByRole('button', {
      name: 'Перезаписать и опубликовать',
    })
    expect(replaceButton).toBeDisabled()
    const input = within(dialog).getByLabelText('Тег для подтверждения')
    await user.type(input, '0.9.0')
    expect(replaceButton).toBeDisabled()
    await user.clear(input)
    await user.type(input, '1.0.0')
    expect(replaceButton).toBeEnabled()
    await user.click(replaceButton)

    await waitFor(() => {
      expect(publishSpy).toHaveBeenLastCalledWith('corp-nexus', {
        image: 'dotnet10',
        version: '1.0.0',
        replace: true,
        confirmedTag: '1.0.0',
      })
    })
  })

  it('store.replace_unconfirmed показывается карточкой ошибки', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'publishPreview').mockResolvedValue(preview(NEXUS))
    vi.spyOn(api, 'publishToStore').mockRejectedValue(
      new ApiError(400, errorBody('store.replace_unconfirmed')),
    )
    renderDialog()

    const dialog = await openDialog()
    await within(dialog).findByText('Состав паспорта')
    await user.click(
      within(dialog).getByRole('button', { name: 'Опубликовать' }),
    )
    await within(dialog).findByText('Опубликовать выпуск dotnet10 1.0.0?')
    await user.click(
      within(dialog).getByRole('button', { name: 'Опубликовать' }),
    )

    expect(
      await within(dialog).findByText('Не удалось опубликовать выпуск'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Перезапись тега не подтверждена — введите версию выпуска',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Опубликовать' }),
    ).toBeInTheDocument()
  })

  it('ошибка операции показывает карточку и не оставляет прогресс', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'publishPreview').mockResolvedValue(preview(NEXUS))
    const failed = operation('op-pub-fail', 'failed', {
      steps: [step('upload', 'failed')],
      error: errorBody('store.transfer_failed'),
    })
    vi.spyOn(api, 'publishToStore').mockResolvedValue(failed)
    vi.spyOn(api, 'getOperation').mockResolvedValue(failed)
    renderDialog()

    const dialog = await openDialog()
    await within(dialog).findByText('Состав паспорта')
    await user.click(
      within(dialog).getByRole('button', { name: 'Опубликовать' }),
    )
    await within(dialog).findByText('Опубликовать выпуск dotnet10 1.0.0?')
    await user.click(
      within(dialog).getByRole('button', { name: 'Опубликовать' }),
    )

    expect(
      await within(dialog).findByText('Операция публикации не выполнена'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Передача с хранилищем не удалась: подробности в журнале операций',
      ),
    ).toBeInTheDocument()
    expect(within(dialog).queryByRole('progressbar')).not.toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Повторить' }),
    ).toBeInTheDocument()
    expect(
      within(dialog).getAllByRole('button', { name: 'Закрыть' }).length,
    ).toBeGreaterThan(0)
  })

  it('версия в подтверждении фиксируется; при изменении данных — сообщение и подтверждение закрыто', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    let version = '1.0.0'
    vi.spyOn(api, 'publishPreview').mockImplementation(async () => ({
      ...preview(NEXUS),
      ...(version === '1.0.0'
        ? {}
        : { version, passport: { ...PASSPORT, version } }),
    }))
    const { client } = renderDialog()

    const dialog = await openDialog()
    await within(dialog).findByText('Состав паспорта')
    await user.click(
      within(dialog).getByRole('button', { name: 'Опубликовать' }),
    )
    expect(
      await within(dialog).findByText('Опубликовать выпуск dotnet10 1.0.0?'),
    ).toBeInTheDocument()

    version = '1.0.1'
    await client.invalidateQueries({ queryKey: ['stores', 'preview'] })

    expect(
      await within(dialog).findByText(
        'Данные изменились — откройте подтверждение заново.',
      ),
    ).toBeInTheDocument()
    // Подтверждение показывает версию из снимка, а не новую
    expect(
      within(dialog).getByText('Опубликовать выпуск dotnet10 1.0.0?'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Опубликовать' }),
    ).toBeDisabled()
  })

  it('закрытие во время идущей операции требует подтверждения', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
    vi.spyOn(api, 'publishPreview').mockResolvedValue(preview(NEXUS))
    const running = operation('op-pub-run', 'running', {
      steps: [step('prepare', 'succeeded'), step('upload', 'running')],
      progress: { done: 1024, total: 4096, unit: 'bytes', rate: 2048 },
      cancellable: true,
    })
    vi.spyOn(api, 'publishToStore').mockResolvedValue(running)
    vi.spyOn(api, 'getOperation').mockResolvedValue(running)
    const { onClose } = renderDialog()

    const dialog = await openDialog()
    await within(dialog).findByText('Состав паспорта')
    await user.click(
      within(dialog).getByRole('button', { name: 'Опубликовать' }),
    )
    await within(dialog).findByText('Опубликовать выпуск dotnet10 1.0.0?')
    await user.click(
      within(dialog).getByRole('button', { name: 'Опубликовать' }),
    )
    expect(
      await within(dialog).findByText('Публикую dotnet10:1.0.0'),
    ).toBeInTheDocument()

    await user.click(
      within(dialog).getAllByRole('button', { name: 'Закрыть' }).at(-1)!,
    )
    const confirm = await screen.findByRole('dialog', {
      name: 'Закрыть диалог во время публикации?',
    })
    expect(confirm).toHaveTextContent(
      'Операция продолжится в журнале операций.',
    )
    expect(onClose).not.toHaveBeenCalled()

    await user.click(
      within(confirm).getAllByRole('button', { name: 'Закрыть' }).at(-1)!,
    )
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
