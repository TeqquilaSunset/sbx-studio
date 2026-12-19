// Тесты блока «Диагностический архив» (T-3.6.7, FR-DIA-09, NFR-OBS-04):
// диалог состава — галочки, недоступная часть выключена с причиной,
// папка по умолчанию; успешная подача — путь, размер и файлы из шага
// write; archive.destination_invalid — причина текстом у поля.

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
import type { ArchivePlan } from '@/shared/api/domains/diagnostics'

import { ArchiveSection } from './archive-section'

function status(): SystemStatus {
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
  }
}

const PLAN: ArchivePlan = {
  entries: [
    {
      id: 'app_log',
      available: true,
      includedByDefault: true,
      sizeBytes: 65_536,
      reason: null,
    },
    {
      id: 'daemon_log',
      available: false,
      includedByDefault: true,
      sizeBytes: null,
      reason: 'daemon.not_running',
    },
    {
      id: 'environment',
      available: true,
      includedByDefault: true,
      sizeBytes: 2_048,
      reason: null,
    },
  ],
  defaultDestination: 'C:/sbx-demo/Downloads',
}

const ARCHIVE_OPERATION: Operation = {
  id: 'op-archive',
  type: 'system.diagnostics_export',
  status: 'succeeded',
  title: { code: 'op.system.diagnostics_export', params: {} },
  object: null,
  queueClass: 'settings',
  createdAt: '2026-12-19T10:00:00.000Z',
  startedAt: '2026-12-19T10:00:00.000Z',
  finishedAt: '2026-12-19T10:00:02.000Z',
  steps: [
    {
      id: 'collect',
      title: { code: 'step.archive.collect', params: {} },
      status: 'succeeded',
      detail: {},
      startedAt: '2026-12-19T10:00:00.000Z',
      finishedAt: '2026-12-19T10:00:01.000Z',
    },
    {
      id: 'write',
      title: { code: 'step.archive.write', params: {} },
      status: 'succeeded',
      detail: {
        path: 'C:/sbx-demo/Downloads/sbx-studio-diagnostics.zip',
        sizeBytes: 48_211,
        files: 7,
      },
      startedAt: '2026-12-19T10:00:01.000Z',
      finishedAt: '2026-12-19T10:00:02.000Z',
    },
  ],
  progress: null,
  cancellable: false,
  logSize: 0,
  logLines: 0,
  error: null,
}

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const rootRoute = createRootRoute({ component: () => <ArchiveSection /> })
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ArchiveSection (T-3.6.7, FR-DIA-09)', () => {
  it('диалог: части с галочками, недоступная выключена с причиной, папка по умолчанию', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getArchivePlan').mockResolvedValue(PLAN)
    renderSection()

    await screen.findByTestId('archive-card')
    await user.click(
      await screen.findByRole('button', { name: 'Собрать архив' }),
    )

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Что включить')).toBeInTheDocument()
    const daemonLog = within(dialog).getByText('Журнал демона sbx')
    expect(daemonLog).toBeInTheDocument()
    // Причина недоступности — переведённым текстом из common.json
    expect(
      within(dialog).getByText(/Демон sbx не работает/),
    ).toBeInTheDocument()
    // Часть недоступна — выключена
    const checkboxes = within(dialog).getAllByRole('checkbox')
    expect(checkboxes).toHaveLength(3)
    expect(checkboxes[1]).toBeDisabled()
    // Доступные включены по умолчанию
    expect(checkboxes[0]).toBeChecked()
    expect(checkboxes[2]).toBeChecked()
    // Папка назначения — по умолчанию от ядра
    const input = within(dialog).getByRole('textbox')
    expect(input).toHaveValue('C:/sbx-demo/Downloads')
    // Пояснение про сокрытие
    expect(
      within(dialog).getByText(/Секреты и личные данные/),
    ).toBeInTheDocument()
  })

  it('успешная подача: путь, размер и файлы из шага write с копированием', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getArchivePlan').mockResolvedValue(PLAN)
    const submit = vi
      .spyOn(api, 'submitArchive')
      .mockResolvedValue(ARCHIVE_OPERATION)
    renderSection()

    await screen.findByTestId('archive-card')
    await user.click(
      await screen.findByRole('button', { name: 'Собрать архив' }),
    )
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))

    await waitFor(() => {
      expect(submit).toHaveBeenCalledWith({
        destination: 'C:/sbx-demo/Downloads',
        entries: ['app_log', 'environment'],
      })
    })
    const result = await screen.findByTestId('archive-result')
    expect(
      within(result).getByText(/sbx-studio-diagnostics\.zip/),
    ).toBeVisible()
    expect(
      within(result).getByText(/Размер: 47,1 КБ · файлов: 7/),
    ).toBeInTheDocument()
    // Подпись пути и кнопка копирования (CopyableRow)
    expect(within(result).getByText('Путь к архиву')).toBeInTheDocument()
    expect(
      within(result).getByRole('button', { name: /Копировать/ }),
    ).toBeInTheDocument()
    // Диалог закрыт
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
  })

  it('archive.destination_invalid — причина текстом у поля, диалог остаётся', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getArchivePlan').mockResolvedValue(PLAN)
    vi.spyOn(api, 'submitArchive').mockRejectedValue(
      new ApiError(400, {
        code: 'archive.destination_invalid',
        params: { reason: 'not_absolute' },
        technical: 'test: destination invalid',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderSection()

    await screen.findByTestId('archive-card')
    await user.click(
      await screen.findByRole('button', { name: 'Собрать архив' }),
    )
    const dialog = await screen.findByRole('dialog')
    const input = within(dialog).getByRole('textbox')
    await user.clear(input)
    await user.type(input, 'relative/path')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))

    expect(await screen.findByText('Путь должен быть абсолютным')).toBeVisible()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
})
