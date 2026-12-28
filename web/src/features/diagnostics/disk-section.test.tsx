// Тесты блока «Занятое место» (T-3.6.2, FR-DIA-05): сводки и том с
// «неизвестно» вместо null, выключенная кнопка без кандидатов, демо-режим,
// демон не работает — запуск демона, диалог очистки до операции и
// cleanup.preview_changed с кнопкой «Показать перечень заново».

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
import type { Operation, SystemStatus } from '@/shared/api/contracts'
import type {
  DiskCleanupPreview,
  DiskUsage,
} from '@/shared/api/domains/diagnostics'

import { DiskSection } from './disk-section'

function status(overrides: Partial<SystemStatus> = {}): SystemStatus {
  return {
    version: '0.1.0',
    demo: false,
    pid: 1,
    port: 52341,
    startedAt: '2026-12-19T10:00:00.000Z',
    sbx: {
      clientVersion: 'v0.57.0',
      serverVersion: 'v0.57.0',
      daemonState: 'running',
    },
    warning: null,
    devOrigin: null,
    ...overrides,
  }
}

const USAGE: DiskUsage = {
  checkedAt: '2026-12-19T10:00:00.000Z',
  volume: { freeBytes: 128_849_018_880, totalBytes: 512_110_190_592 },
  summaries: [
    {
      type: 'Images',
      size: 4_500_971_520,
      reclaimable: 1_206_859_776,
      active: 12,
      totalCount: 20,
    },
    {
      type: 'Containers',
      size: 2_013_265_920,
      reclaimable: 602_931_200,
      active: 3,
      totalCount: 7,
    },
    {
      type: 'Local Volumes',
      size: 1_258_291_200,
      reclaimable: 314_572_800,
      active: 2,
      totalCount: 5,
    },
    {
      type: 'Kit Registry Cache',
      size: 838_860_800,
      reclaimable: 838_860_800,
      active: null,
      totalCount: null,
    },
  ],
  images: [
    {
      id: 'sha256:4f2a',
      names: ['kit-demo0000demo:1.0.0'],
      size: 2_147_483_648,
    },
  ],
  containers: [],
  volumes: [],
}

function preview(
  candidates: DiskCleanupPreview['candidates'],
): DiskCleanupPreview {
  return {
    checkedAt: '2026-12-19T10:00:00.000Z',
    candidates,
    skippedUnknownStop: 0,
  }
}

const CANDIDATES = preview([
  {
    name: 'sbx-kit-builder',
    agent: null,
    stoppedAt: null,
    mounts: [],
    workspaces: [],
    kind: 'kit_builder',
  },
  {
    name: 'dotnet10',
    agent: 'opencode',
    stoppedAt: '2026-12-19T09:40:00.000Z',
    mounts: ['/var/lib/sbx/volumes/dotnet10-nuget'],
    workspaces: [],
    kind: 'regular',
  },
])

const CLEANUP_OPERATION: Operation = {
  id: 'op-disk-cleanup',
  type: 'system.disk_cleanup',
  status: 'succeeded',
  title: { code: 'op.system.disk_cleanup', params: {} },
  object: null,
  queueClass: 'settings',
  createdAt: '2026-12-19T10:00:00.000Z',
  startedAt: '2026-12-19T10:00:00.000Z',
  finishedAt: '2026-12-19T10:00:01.000Z',
  steps: ['preview', 'command', 'verify'].map((id) => ({
    id,
    title: { code: `step.disk_cleanup.${id}`, params: {} },
    status: 'succeeded',
    detail: {},
    startedAt: '2026-12-19T10:00:00.000Z',
    finishedAt: '2026-12-19T10:00:01.000Z',
  })),
  progress: null,
  cancellable: false,
  logSize: 0,
  logLines: 0,
  error: null,
}

function daemonNotRunning(): ApiError {
  return new ApiError(503, {
    code: 'daemon.not_running',
    params: {},
    technical: 'test: daemon is down',
    details: [],
    hints: [],
    output: '',
  })
}

function renderSection(path = '/') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const rootRoute = createRootRoute({ component: () => <DiskSection /> })
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

afterEach(async () => {
  vi.restoreAllMocks()
  window.location.hash = ''
})

describe('DiskSection (T-3.6.2, FR-DIA-05)', () => {
  it('якорь #disk прокручивает блок в поле зрения — при входе и при повторном действии на месте', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getDiskUsage').mockResolvedValue(USAGE)
    vi.spyOn(api, 'getCleanupPreview').mockResolvedValue(preview([]))
    const scrollIntoView = vi
      .spyOn(Element.prototype, 'scrollIntoView')
      .mockImplementation(() => {})
    const router = renderSection('/#disk')

    await waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
    })
    expect(scrollIntoView.mock.contexts[0]).toBe(
      document.getElementById('disk-place'),
    )

    // Блок уже смонтирован: действие нажали снова на том же экране — адрес
    // тот же, но переход новый (другой ключ записи истории) — прокрутка
    // повторяется
    scrollIntoView.mockClear()
    await router.navigate({ to: '/', hash: 'disk' })
    await waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
    })
  })

  it('три карточки сводок со списками и строка «Кеш реестра китов: …»', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getDiskUsage').mockResolvedValue(USAGE)
    vi.spyOn(api, 'getCleanupPreview').mockResolvedValue(preview([]))
    renderSection()

    const card = await screen.findByTestId('disk-card')
    expect(within(card).getByText('Занятое место')).toBeInTheDocument()
    await within(card).findByText('Образы')
    const summaries = within(card).getByTestId('disk-summaries')
    expect(within(summaries).getAllByTestId('disk-summary')).toHaveLength(3)
    expect(within(summaries).getByText('Образы')).toBeInTheDocument()
    expect(within(summaries).getByText('Контейнеры')).toBeInTheDocument()
    expect(within(summaries).getByText('Тома')).toBeInTheDocument()
    // Сводка без списка подробностей — строкой под карточками
    expect(within(summaries).queryByText('Кеш реестра китов')).toBeNull()
    expect(within(card).getByTestId('disk-summary-line')).toHaveTextContent(
      /Кеш реестра китов: 800\sМБ/,
    )
    // Место на томе
    expect(within(card).getByTestId('disk-volume')).toHaveTextContent(
      'свободно',
    )
    // Разворот с подробностями по образам
    expect(within(card).getByText('Образы (1)')).toBeInTheDocument()
  })

  it('сводка без списка и без размера — строка «неизвестно»', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getDiskUsage').mockResolvedValue({
      ...USAGE,
      summaries: [
        {
          type: 'Kit Registry Cache',
          size: null,
          reclaimable: null,
          active: null,
          totalCount: null,
        },
      ],
    })
    vi.spyOn(api, 'getCleanupPreview').mockResolvedValue(preview([]))
    renderSection()

    const card = await screen.findByTestId('disk-card')
    expect(
      await within(card).findByTestId('disk-summary-line'),
    ).toHaveTextContent('Кеш реестра китов: неизвестно')
  })

  it('без кандидатов кнопка «Очистить» выключена с пояснением', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getDiskUsage').mockResolvedValue(USAGE)
    vi.spyOn(api, 'getCleanupPreview').mockResolvedValue(preview([]))
    renderSection()

    const button = await screen.findByRole('button', { name: 'Очистить' })
    // Пояснение появляется, когда перечень прочитан и кандидатов нет
    await waitFor(() => {
      expect(button).toHaveAttribute('title', expect.stringContaining('нечего'))
    })
    expect(button).toHaveAttribute(
      'aria-description',
      expect.stringContaining('нечего'),
    )
    expect(button).toBeDisabled()
  })

  it('в демо-режиме очистка скрыта с пояснением, место показано', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status({ demo: true }))
    vi.spyOn(api, 'getDiskUsage').mockResolvedValue(USAGE)
    renderSection()

    const card = await screen.findByTestId('disk-card')
    await within(card).findByText('Образы')
    expect(
      within(card).getByText(/В демо-режиме очистка недоступна/),
    ).toBeInTheDocument()
    expect(within(card).queryByRole('button')).toBeNull()
  })

  it('daemon.not_running: кнопка запуска демона подаёт операцию', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getDiskUsage').mockRejectedValue(daemonNotRunning())
    const daemonAction = vi.spyOn(api, 'daemonAction').mockResolvedValue({
      ...CLEANUP_OPERATION,
      id: 'op-daemon-start',
      type: 'system.daemon.start',
      title: { code: 'op.system.daemon.start', params: {} },
      steps: [
        {
          id: 'command',
          title: { code: 'step.daemon.command', params: {} },
          status: 'succeeded',
          detail: {},
          startedAt: '2026-12-19T10:00:00.000Z',
          finishedAt: '2026-12-19T10:00:01.000Z',
        },
      ],
    })
    vi.spyOn(api, 'getOperation').mockImplementation(async (id) => ({
      ...CLEANUP_OPERATION,
      id,
      type: 'system.daemon.start',
    }))
    renderSection()

    const card = await screen.findByTestId('disk-card')
    await within(card).findByText('Занятое место не прочитано')
    const cleanup = within(card).getByRole('button', { name: 'Очистить' })
    expect(cleanup).toBeDisabled()
    expect(cleanup).toHaveAttribute(
      'title',
      'Запустите демон sbx, чтобы очистить место',
    )
    expect(cleanup).toHaveAttribute(
      'aria-description',
      'Запустите демон sbx, чтобы очистить место',
    )
    await user.click(
      within(card).getByRole('button', { name: 'Запустить демон' }),
    )
    await waitFor(() => {
      expect(daemonAction).toHaveBeenCalledWith('start')
    })
    expect(await screen.findByText('Демон sbx запущен')).toBeInTheDocument()
  })

  it('диалог очистки: перечень целиком, флажок подтверждения и подача операции', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getDiskUsage').mockResolvedValue(USAGE)
    vi.spyOn(api, 'getCleanupPreview').mockResolvedValue(CANDIDATES)
    const submitCleanup = vi
      .spyOn(api, 'submitDiskCleanup')
      .mockResolvedValue(CLEANUP_OPERATION)
    vi.spyOn(api, 'getOperation').mockResolvedValue(CLEANUP_OPERATION)
    renderSection()

    await screen.findByTestId('disk-card')
    await user.click(await screen.findByRole('button', { name: 'Очистить' }))

    const dialog = await screen.findByRole('dialog', { name: 'Очистка места' })
    expect(within(dialog).getByText('sbx-kit-builder')).toBeInTheDocument()
    expect(within(dialog).getByText('сборщик китов sbx')).toBeInTheDocument()
    expect(
      within(dialog).getByText(/будет создан заново при следующей сборке/i),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('dotnet10')).toBeInTheDocument()
    // Флажков по кандидатам нет: подтверждение — один флажок «Удалить перечисленное»
    expect(
      dialog.querySelectorAll('[data-cleanup-name] input[type="checkbox"]'),
    ).toHaveLength(0)
    expect(
      within(dialog).getByText('Будут удалены все перечисленные объекты.'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(/SSH-подключения к удаляемым песочницам/i),
    ).toBeInTheDocument()
    const action = within(dialog).getByRole('button', { name: 'Очистить' })
    expect(action).toBeDisabled()
    await user.click(
      within(dialog).getByRole('checkbox', { name: 'Удалить перечисленное' }),
    )
    expect(action).toBeEnabled()
    await user.click(action)

    await waitFor(() => {
      expect(submitCleanup).toHaveBeenCalledWith([
        'sbx-kit-builder',
        'dotnet10',
      ])
    })
    expect(await screen.findByText('Очистка выполнена')).toBeInTheDocument()
    // Диалог закрыт после подачи
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
  })

  it('cleanup.preview_changed: карточка с пояснением и «Показать перечень заново»', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getDiskUsage').mockResolvedValue(USAGE)
    vi.spyOn(api, 'getCleanupPreview').mockResolvedValue(CANDIDATES)
    vi.spyOn(api, 'submitDiskCleanup').mockRejectedValue(
      new ApiError(400, {
        code: 'cleanup.preview_changed',
        params: { added: 1, removed: 2 },
        technical: 'test: preview changed',
        details: [],
        hints: [],
        output: '',
      }),
    )
    const refetch = vi.spyOn(api, 'getCleanupPreview')
    renderSection()

    await screen.findByTestId('disk-card')
    await user.click(await screen.findByRole('button', { name: 'Очистить' }))
    const dialog = await screen.findByRole('dialog', { name: 'Очистка места' })
    await user.click(
      within(dialog).getByRole('checkbox', { name: 'Удалить перечисленное' }),
    )
    await user.click(within(dialog).getByRole('button', { name: 'Очистить' }))

    expect(
      await screen.findByText('Перечень очистки изменился'),
    ).toBeInTheDocument()
    expect(screen.getByText(/добавилось 1, пропало 2/)).toBeInTheDocument()

    // Кнопка перечитывает перечень и снова открывает диалог без флажка
    await user.click(
      screen.getByRole('button', { name: 'Показать перечень заново' }),
    )
    await waitFor(() => {
      expect(refetch).toHaveBeenCalledTimes(2)
    })
    const reopened = await screen.findByRole('dialog', {
      name: 'Очистка места',
    })
    expect(
      within(reopened).getByRole('checkbox', {
        name: 'Удалить перечисленное',
      }),
    ).not.toBeChecked()
  })

  it('операция упала на сверке перечня — та же карточка вместо панели операции', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getDiskUsage').mockResolvedValue(USAGE)
    vi.spyOn(api, 'getCleanupPreview').mockResolvedValue(CANDIDATES)
    vi.spyOn(api, 'submitDiskCleanup').mockResolvedValue({
      ...CLEANUP_OPERATION,
      status: 'failed',
      steps: CLEANUP_OPERATION.steps!.map((step, index) => ({
        ...step,
        status: index === 0 ? 'failed' : 'pending',
      })),
      error: {
        code: 'cleanup.preview_changed',
        params: { added: 2, removed: 0 },
        technical: 'test: preview changed in operation',
        details: [],
        hints: [],
        output: '',
      },
    })
    vi.spyOn(api, 'getOperation').mockImplementation(async (id) => ({
      ...CLEANUP_OPERATION,
      id,
      status: 'failed',
      steps: CLEANUP_OPERATION.steps!.map((step, index) => ({
        ...step,
        status: index === 0 ? 'failed' : 'pending',
      })),
      error: {
        code: 'cleanup.preview_changed',
        params: { added: 2, removed: 0 },
        technical: 'test: preview changed in operation',
        details: [],
        hints: [],
        output: '',
      },
    }))
    renderSection()

    await screen.findByTestId('disk-card')
    await user.click(await screen.findByRole('button', { name: 'Очистить' }))
    const dialog = await screen.findByRole('dialog', { name: 'Очистка места' })
    await user.click(
      within(dialog).getByRole('checkbox', { name: 'Удалить перечисленное' }),
    )
    await user.click(within(dialog).getByRole('button', { name: 'Очистить' }))

    // Карточка пришла из ошибки упавшей операции (не из отказа подачи)
    expect(
      await screen.findByText('Перечень очистки изменился'),
    ).toBeInTheDocument()
    expect(screen.getByText(/добавилось 2, пропало 0/)).toBeInTheDocument()
  })
})
