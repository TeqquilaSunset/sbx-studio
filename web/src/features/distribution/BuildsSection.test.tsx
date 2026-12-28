// Тесты экрана «История сборок» (T-3.5.5, SC-30, FR-IMG-18): список записей,
// пустое состояние, нет Docker (builder.*), карточка с подробностями и
// журналом с фильтром, экспорт записи через выбор папки, удаление с
// подтверждением, обновление после завершения операции image.build.

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { ApiError, api, queryKeys } from '@/shared/api'
import type {
  BuildRecord,
  BuildRecordDetail,
  Operation,
  OperationStatus,
} from '@/shared/api/contracts'

import { BuildsSection } from './BuildsSection'

const RECORD_DONE: BuildRecord = {
  ref: 'build-dotnet10',
  image: 'dotnet10',
  name: 'dotnet10',
  status: 'completed',
  startedAt: '2026-12-16T10:00:00.000Z',
  completedAt: '2026-12-16T10:00:07.000Z',
  durationSec: 7,
  stepsCompleted: 10,
  stepsTotal: 10,
  stepsCached: 4,
}

const RECORD_EXTERNAL: BuildRecord = {
  ref: 'build-external',
  image: null,
  name: 'external-tooling',
  status: 'error',
  startedAt: null,
  completedAt: null,
  durationSec: 0,
  stepsCompleted: 3,
  stepsTotal: 10,
  stepsCached: 0,
}

const DETAIL: BuildRecordDetail = {
  ...RECORD_DONE,
  platform: ['linux/amd64', 'linux/arm64'],
  materials: [
    {
      uri: 'docker.io/library/ubuntu:24.04',
      digests: [`sha256:${'1'.repeat(64)}`],
    },
  ],
  attachments: [
    {
      digest: `sha256:${'2'.repeat(64)}`,
      type: 'application/vnd.in-toto+json',
    },
  ],
  context: 'builds/dotnet10',
}

const LOG = '#1 RUN apt-get update\n#2 RUN dotnet build\n#3 exporting done'

function buildOperation(statusValue: OperationStatus): Operation {
  return {
    id: 'op-build-1',
    type: 'image.build',
    status: statusValue,
    title: { code: 'op.image.build', params: { name: 'dotnet10' } },
    object: 'dotnet10',
    queueClass: 'build',
    createdAt: '2026-12-16T10:00:00.000Z',
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt: null,
    steps: [],
    progress: null,
    cancellable: true,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <BuildsSection />
      </QueryClientProvider>
    ),
  })
  const imagesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/images',
    component: () => null,
  })
  const diagnosticsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/diagnostics',
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([imagesRoute, diagnosticsRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return { client }
}

function mockBrowse() {
  return vi.spyOn(api, 'browseDirectories').mockImplementation(async (path) => {
    if (!path) {
      return {
        path: null,
        parent: null,
        entries: [
          { name: 'C:', path: 'C:/', kind: 'drive', hasManifest: false },
        ],
      }
    }
    return { path, parent: null, entries: [] }
  })
}

beforeEach(() => {
  vi.spyOn(api, 'listImages').mockResolvedValue([
    {
      id: 'dotnet10',
      title: '.NET 10',
      hash: 'hash-dotnet10',
      modifiedAt: '2026-12-16T10:00:00.000Z',
    },
  ])
})

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('История сборок (SC-30, T-3.5.5)', () => {
  it('таблица записей: образ ссылкой, состояние, начало, длительность, шаги и обновление', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listOperations').mockResolvedValue([])
    const listBuilds = vi
      .spyOn(api, 'listBuilds')
      .mockResolvedValue([RECORD_DONE, RECORD_EXTERNAL])
    renderSection()

    const row = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        '[data-build-ref="build-dotnet10"]',
      )
      if (!found) throw new Error('no done record row')
      return found
    })
    for (const column of [
      'Образ',
      'Состояние',
      'Начало',
      'Длительность',
      'Шаги',
      'Действия',
    ]) {
      expect(
        screen.getByRole('columnheader', { name: column }),
      ).toBeInTheDocument()
    }
    expect(within(row).getByRole('link', { name: 'dotnet10' })).toHaveAttribute(
      'href',
      '/images?image=dotnet10',
    )
    expect(within(row).getByText('завершена')).toBeInTheDocument()
    expect(within(row).getByText(/16\.12\.2026/)).toBeInTheDocument()
    expect(within(row).getByText(/7\s*с/)).toBeInTheDocument()
    expect(within(row).getByText('10/10, из кеша 4')).toBeInTheDocument()

    const external = document.querySelector<HTMLElement>(
      '[data-build-ref="build-external"]',
    )
    if (!external) throw new Error('no external record row')
    expect(within(external).getByText('external-tooling')).toBeInTheDocument()
    expect(within(external).getByText('ошибка')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Обновить' }))
    await waitFor(() => expect(listBuilds).toHaveBeenCalledTimes(2))
  })

  it('образ удалён из библиотеки — имя простым текстом без ссылки', async () => {
    vi.spyOn(api, 'listOperations').mockResolvedValue([])
    vi.spyOn(api, 'listBuilds').mockResolvedValue([RECORD_DONE])
    vi.mocked(api.listImages).mockResolvedValue([])
    renderSection()

    const row = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        '[data-build-ref="build-dotnet10"]',
      )
      if (!found) throw new Error('no record row')
      return found
    })
    expect(within(row).getByText('dotnet10')).toBeInTheDocument()
    expect(
      within(row).queryByRole('link', { name: 'dotnet10' }),
    ).not.toBeInTheDocument()
  })

  it('пусто — подсказка, что здесь появится', async () => {
    vi.spyOn(api, 'listOperations').mockResolvedValue([])
    vi.spyOn(api, 'listBuilds').mockResolvedValue([])
    renderSection()

    expect(await screen.findByText('Записей сборок нет')).toBeInTheDocument()
    expect(
      screen.getByText(/Соберите образ — запись появится в истории сборок/),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Собрать образ' })).toHaveAttribute(
      'href',
      '/images',
    )
  })

  it('нет Docker (builder.*) — карточка с пояснением об инфраструктуре Docker', async () => {
    vi.spyOn(api, 'listOperations').mockResolvedValue([])
    vi.spyOn(api, 'listBuilds').mockRejectedValue(
      new ApiError(503, {
        code: 'builder.daemon_unreachable',
        params: { exitCode: 1 },
        technical: 'docker desktop is not running',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderSection()

    expect(
      await screen.findByText('История сборок недоступна'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Docker Desktop не запущен: сборщик китов недоступен.'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Нужна запущенная инфраструктура Docker: Docker Desktop и сборщик китов приложения.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Открыть Доктора' }),
    ).toHaveAttribute('href', '/diagnostics')
    expect(
      screen.queryByRole('button', { name: 'Обновить' }),
    ).not.toBeInTheDocument()
  })

  it('карточка записи: подробности, журнал с фильтром, удаление с подтверждением', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listOperations').mockResolvedValue([])
    let deleted = false
    vi.spyOn(api, 'listBuilds').mockImplementation(async () =>
      deleted ? [] : [RECORD_DONE],
    )
    vi.spyOn(api, 'buildRecord').mockResolvedValue(DETAIL)
    vi.spyOn(api, 'buildLog').mockResolvedValue(LOG)
    const deleteBuildRecord = vi
      .spyOn(api, 'deleteBuildRecord')
      .mockImplementation(async () => {
        deleted = true
      })
    renderSection()

    const row = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        '[data-build-ref="build-dotnet10"]',
      )
      if (!found) throw new Error('no record row')
      return found
    })
    await user.click(within(row).getByRole('button', { name: 'Открыть' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Запись сборки build-dotnet10',
    })
    expect(
      await within(dialog).findByText('linux/amd64, linux/arm64'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('docker.io/library/ubuntu:24.04'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(`sha256:${'1'.repeat(64)}`),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('application/vnd.in-toto+json'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(`sha256:${'2'.repeat(64)}`),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('builds/dotnet10')).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Скачать трассировку' }),
    ).toBeInTheDocument()

    // Журнал свёрнут по умолчанию
    expect(within(dialog).queryByTestId('build-log')).toBeNull()
    await user.click(within(dialog).getByRole('button', { name: 'Журнал' }))
    const log = await within(dialog).findByTestId('build-log')
    expect(log).toHaveTextContent('#1 RUN apt-get update')
    expect(log).toHaveTextContent('#2 RUN dotnet build')
    expect(
      within(dialog).getByRole('button', { name: 'Скачать журнал' }),
    ).toBeEnabled()
    const filter = within(dialog).getByLabelText(
      'Фильтр строк журнала по тексту',
    )
    await user.type(filter, 'dotnet')
    expect(log).not.toHaveTextContent('apt-get')
    expect(log).toHaveTextContent('#2 RUN dotnet build')
    await user.clear(filter)
    await user.type(filter, 'nothing-matches')
    expect(
      await within(dialog).findByText('Строк по фильтру нет'),
    ).toBeInTheDocument()

    await user.click(
      within(dialog).getByRole('button', { name: 'Удалить запись' }),
    )
    const confirm = await screen.findByRole('dialog', {
      name: 'Удаление записи сборки build-dotnet10',
    })
    expect(
      within(confirm).getByText(
        'запись сборки build-dotnet10 и её журнал на сборщике',
      ),
    ).toBeInTheDocument()
    expect(deleteBuildRecord).not.toHaveBeenCalled()
    await user.click(
      within(confirm).getByRole('button', { name: 'Удалить запись' }),
    )
    await waitFor(() =>
      expect(deleteBuildRecord).toHaveBeenCalledWith('build-dotnet10'),
    )
    expect(await screen.findByText('Записей сборок нет')).toBeInTheDocument()
  })

  it('экспорт записи: выбор папки браузером каталогов и уведомление с путём', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listOperations').mockResolvedValue([])
    vi.spyOn(api, 'listBuilds').mockResolvedValue([RECORD_DONE])
    vi.spyOn(api, 'buildRecord').mockResolvedValue(DETAIL)
    vi.spyOn(api, 'buildLog').mockResolvedValue(LOG)
    mockBrowse()
    const exportBuildRecord = vi
      .spyOn(api, 'exportBuildRecord')
      .mockResolvedValue({ path: 'C:/exports/build-dotnet10.json' })
    renderSection()

    const row = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        '[data-build-ref="build-dotnet10"]',
      )
      if (!found) throw new Error('no record row')
      return found
    })
    await user.click(within(row).getByRole('button', { name: 'Открыть' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Запись сборки build-dotnet10',
    })
    await within(dialog).findByText('linux/amd64, linux/arm64')
    await user.click(
      within(dialog).getByRole('button', { name: 'Экспортировать запись' }),
    )
    const picker = await screen.findByRole('dialog', { name: 'Выбор папки' })
    await user.click(await within(picker).findByRole('button', { name: 'C:' }))
    await user.click(
      await within(picker).findByRole('button', {
        name: 'Выбрать эту папку',
      }),
    )

    await waitFor(() =>
      expect(exportBuildRecord).toHaveBeenCalledWith('build-dotnet10', {
        destination: 'C:/',
      }),
    )
    const reopened = await screen.findByRole('dialog', {
      name: 'Запись сборки build-dotnet10',
    })
    expect(
      await within(reopened).findByText('Запись сборки экспортирована'),
    ).toBeInTheDocument()
    expect(
      within(reopened).getByText(
        'Файл сохранён: C:/exports/build-dotnet10.json',
      ),
    ).toBeInTheDocument()
  })

  it('список перечитывается после завершения операции image.build', async () => {
    vi.spyOn(api, 'listOperations').mockResolvedValue([
      buildOperation('running'),
    ])
    const listBuilds = vi.spyOn(api, 'listBuilds').mockResolvedValue([])
    const { client } = renderSection()

    await screen.findByText('Записей сборок нет')
    await waitFor(() => {
      const cached = client.getQueryData<Operation[]>(queryKeys.operations)
      expect(cached?.[0]?.status).toBe('running')
    })
    expect(listBuilds).toHaveBeenCalledTimes(1)

    await act(async () => {
      client.setQueryData(queryKeys.operations, [buildOperation('succeeded')])
    })
    await waitFor(() => expect(listBuilds).toHaveBeenCalledTimes(2))
  })
})
