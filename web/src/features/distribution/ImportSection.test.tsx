// Тесты раздела «Импорт тара» (SC-20, T-3.11.10, FR-DST-03): раздел всегда
// виден на «Раздаче», импорт с выбором папки браузером каталогов и именем
// файла, ошибка операции с карточкой причины, открытие по якорю import=1 и
// демо-режим — пояснение вместо кнопки.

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
  OperationStep,
  SystemStatus,
  TarView,
  TemplateView,
} from '@/shared/api/contracts'

import { ImportSection } from './ImportSection'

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

const TAR_FULL: TarView = {
  name: 'dotnet10-1.0.0.tar',
  size: 2048,
  createdAt: '2026-12-16T09:30:00.000Z',
  sha256: 'a'.repeat(64),
  passport: null,
  template: 'docker.io/library/dotnet10:1.0.0',
  image: 'dotnet10',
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

function step(
  id: string,
  statusValue: OperationStep['status'],
  detail: OperationStep['detail'] = {},
): OperationStep {
  return {
    id,
    title: { code: `step.store.fetch.${id}`, params: {} },
    status: statusValue,
    detail,
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt: statusValue === 'running' ? null : '2026-12-16T10:00:01.000Z',
  }
}

function renderSection(initialImportOpen = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <ImportSection initialImportOpen={initialImportOpen} />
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
        path: '/images',
        validateSearch: (search: Record<string, unknown>) => search,
        component: () => null,
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/images/new',
        component: () => null,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return { client }
}

async function startImport(
  user: ReturnType<typeof userEvent.setup>,
  fileName = 'dotnet10-1.0.0.tar',
): Promise<void> {
  await screen.findByRole('heading', { name: 'Импорт тара', level: 2 })
  await user.click(screen.getByRole('button', { name: 'Импортировать тар' }))
  const dialog = await screen.findByRole('dialog', { name: 'Импорт тара' })
  await user.click(
    within(dialog).getByRole('button', { name: 'Выбрать папку' }),
  )
  const picker = await screen.findByRole('dialog', { name: 'Выбор папки' })
  await user.click(
    await within(picker).findByRole('button', { name: 'Выбрать эту папку' }),
  )
  const reopened = await screen.findByRole('dialog', { name: 'Импорт тара' })
  await user.type(within(reopened).getByLabelText('Имя файла'), fileName)
  await user.click(
    within(reopened).getByRole('button', { name: 'Импортировать' }),
  )
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('ImportSection — импорт тара (SC-20, T-3.11.10)', () => {
  it('раздел виден всегда: заголовок, описание и кнопка импорта; списки не нужны', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([TAR_FULL])
    vi.spyOn(api, 'listTemplates').mockResolvedValue([TEMPLATE_DOTNET])
    renderSection()

    expect(
      await screen.findByRole('heading', { name: 'Импорт тара', level: 2 }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Импортировать тар' }),
    ).toBeInTheDocument()
    // Таблицы таров на «Раздаче» больше нет — тар живёт в карточке образа
    expect(
      screen.queryByRole('columnheader', { name: 'Имя' }),
    ).not.toBeInTheDocument()
    expect(screen.queryByText('dotnet10-1.0.0.tar')).not.toBeInTheDocument()
  })

  it('импорт: папка браузером каталогов, имя файла, операция и строка состояния', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([])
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

    await screen.findByRole('heading', { name: 'Импорт тара', level: 2 })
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
    await user.type(file, 'dotnet10-1.0.0.tar.gz')
    expect(within(reopened).getByText('Нужен файл .tar')).toBeInTheDocument()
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
  })

  it('идущий импорт можно отменить на месте', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([])
    vi.spyOn(api, 'browseDirectories').mockResolvedValue({
      path: 'C:/tars',
      parent: 'C:/',
      entries: [],
    })
    const running: Operation = {
      ...operation('op-load-cancel', 'template.load', 'running'),
      cancellable: true,
    }
    const cancelling: Operation = {
      ...running,
      status: 'cancelling',
      cancellable: false,
    }
    vi.spyOn(api, 'importTemplate').mockResolvedValue(running)
    vi.spyOn(api, 'getOperation').mockResolvedValue(running)
    const cancelOperation = vi
      .spyOn(api, 'cancelOperation')
      .mockResolvedValue(cancelling)
    renderSection()

    await screen.findByRole('heading', { name: 'Импорт тара', level: 2 })
    await user.click(screen.getByRole('button', { name: 'Импортировать тар' }))
    const dialog = await screen.findByRole('dialog', { name: 'Импорт тара' })
    await user.click(
      within(dialog).getByRole('button', { name: 'Выбрать папку' }),
    )
    const picker = await screen.findByRole('dialog', { name: 'Выбор папки' })
    await user.click(
      await within(picker).findByRole('button', { name: 'Выбрать эту папку' }),
    )
    const reopened = await screen.findByRole('dialog', { name: 'Импорт тара' })
    await user.type(
      within(reopened).getByLabelText('Имя файла'),
      'dotnet10-1.0.0.tar',
    )
    await user.click(
      within(reopened).getByRole('button', { name: 'Импортировать' }),
    )

    const panel = await screen.findByTestId('import-operation-status')
    await user.click(within(panel).getByRole('button', { name: 'Отменить' }))
    await waitFor(() =>
      expect(cancelOperation).toHaveBeenCalledWith('op-load-cancel'),
    )
    await waitFor(() =>
      expect(
        within(panel).queryByRole('button', { name: 'Отменить' }),
      ).toBeNull(),
    )
    expect(within(panel).getByText('прерывается')).toBeInTheDocument()
  })

  it('якорь import=1 открывает диалог сразу', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([])
    renderSection(true)

    expect(
      await screen.findByRole('dialog', { name: 'Импорт тара' }),
    ).toBeInTheDocument()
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

    await screen.findByRole('heading', { name: 'Импорт тара', level: 2 })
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

  it('итог импорта: созданный образ — ссылка «Открыть образ»', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([])
    vi.spyOn(api, 'browseDirectories').mockResolvedValue({
      path: 'C:/tars',
      parent: 'C:/',
      entries: [],
    })
    const succeeded: Operation = {
      ...operation('op-load-ok', 'template.load', 'succeeded'),
      steps: [
        step('load', 'succeeded'),
        step('image', 'succeeded', { image: 'dotnet10', created: true }),
      ],
    }
    vi.spyOn(api, 'importTemplate').mockResolvedValue(succeeded)
    vi.spyOn(api, 'getOperation').mockResolvedValue(succeeded)
    renderSection()

    await startImport(user)

    expect(
      await screen.findByText('Тар dotnet10-1.0.0.tar импортирован'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Образ «dotnet10» создан в библиотеке.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Открыть образ' })).toHaveAttribute(
      'href',
      '/images?image=dotnet10',
    )
  })

  it('итог импорта без паспорта: подсказка и действие «Создать образ»', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([])
    vi.spyOn(api, 'browseDirectories').mockResolvedValue({
      path: 'C:/tars',
      parent: 'C:/',
      entries: [],
    })
    const succeeded: Operation = {
      ...operation('op-load-nopass', 'template.load', 'succeeded'),
      steps: [
        step('load', 'succeeded'),
        step('image', 'skipped', {
          reason: 'no_passport',
          hint: 'template.hint.create_image',
        }),
      ],
    }
    vi.spyOn(api, 'importTemplate').mockResolvedValue(succeeded)
    vi.spyOn(api, 'getOperation').mockResolvedValue(succeeded)
    renderSection()

    await startImport(user)

    expect(
      await screen.findByText(
        'Паспорт не найден — образ не создан. Создайте образ вручную или импортируйте тар с паспортом.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Создать образ' })).toHaveAttribute(
      'href',
      '/images/new',
    )
    expect(
      screen.queryByRole('link', { name: 'Открыть образ' }),
    ).not.toBeInTheDocument()
  })

  it('существующий образ: диалог «Заменить образ?» и повтор импорта с replace', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([])
    vi.spyOn(api, 'browseDirectories').mockResolvedValue({
      path: 'C:/tars',
      parent: 'C:/',
      entries: [],
    })
    const failed: Operation = {
      ...operation('op-load-old', 'template.load', 'failed', {
        code: 'image.already_exists',
        params: { name: 'dotnet10' },
        technical: 'image already exists',
        details: [],
        hints: [],
        output: '',
      }),
    }
    const replaced: Operation = {
      ...operation('op-load-new', 'template.load', 'succeeded'),
      steps: [
        step('load', 'succeeded'),
        step('image', 'succeeded', { image: 'dotnet10', created: false }),
      ],
    }
    const importTemplate = vi
      .spyOn(api, 'importTemplate')
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(replaced)
    vi.spyOn(api, 'getOperation').mockImplementation(async (id) =>
      id === failed.id ? failed : replaced,
    )
    renderSection()

    await startImport(user)

    const confirm = await screen.findByRole('dialog', {
      name: 'Заменить образ?',
    })
    expect(
      within(confirm).getByText(
        'Образ «dotnet10» уже есть в библиотеке. Заменить его образом из тара?',
      ),
    ).toBeInTheDocument()
    expect(
      within(confirm).getByText(
        'Файл образа «dotnet10» и его описание заменятся образом из тара.',
      ),
    ).toBeInTheDocument()
    await user.click(within(confirm).getByRole('button', { name: 'Заменить' }))

    await waitFor(() =>
      expect(importTemplate).toHaveBeenLastCalledWith(
        'C:/tars/dotnet10-1.0.0.tar',
        true,
      ),
    )
    expect(
      await screen.findByText('Образ «dotnet10» заменён в библиотеке.'),
    ).toBeInTheDocument()
  })

  it('в демо-режиме кнопки нет, показано объяснение', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(true))
    vi.spyOn(api, 'listTars').mockResolvedValue([])
    renderSection(true)

    expect(
      await screen.findByText(/Демо-режим: импорт таров недоступен/),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Импортировать тар' }),
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('ошибка запроса статуса не мешает разделу', async () => {
    vi.spyOn(api, 'systemStatus').mockRejectedValue(
      new ApiError(500, {
        code: 'internal.error',
        params: {},
        technical: 'boom',
        details: [],
        hints: [],
        output: '',
      }),
    )
    vi.spyOn(api, 'listTars').mockResolvedValue([])
    renderSection()

    expect(
      await screen.findByRole('heading', { name: 'Импорт тара', level: 2 }),
    ).toBeInTheDocument()
  })
})
