// Тесты секции «Настройки sbx» (T-3.6.9…T-3.6.11): загрузка и ошибка,
// карточки и таблица, диалог изменения с операцией на месте, баннер
// перезапуска по детали verify, сброс с подтверждением, ошибка подачи
// в диалоге, демо-режим — только чтение.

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
import { i18n } from '@/app/i18n'
import { ApiError, api } from '@/shared/api'
import type { Operation, SystemStatus } from '@/shared/api/contracts'
import type {
  SbxSetting,
  SbxSettingsTable,
} from '@/shared/api/domains/sbx-settings'

import { SbxSettingsSection } from './SbxSettingsSection'

const STATUS: SystemStatus = {
  version: '0.1.0',
  demo: false,
  pid: 4242,
  port: 52341,
  startedAt: '2026-12-19T09:00:00.000Z',
  sbx: {
    clientVersion: 'v0.56.0',
    serverVersion: 'v0.56.0',
    daemonState: 'running',
  },
  warning: null,
  devOrigin: null,
}

function row(overrides: Partial<SbxSetting> = {}) {
  return {
    key: 'telemetry.disabled',
    value: false,
    defaultValue: false,
    source: 'default',
    type: 'bool' as const,
    description: 'Disable telemetry',
    requiresRestart: false,
    envVar: null,
    masked: false,
    locked: false,
    overridden: true,
    cards: ['telemetry'],
    ...overrides,
  }
}

const TABLE: SbxSettingsTable = {
  checkedAt: '2026-12-19T10:00:00.000Z',
  cards: [{ id: 'telemetry', keys: ['telemetry.disabled'] }],
  entries: [row()],
}

function succeededOperation(requiresRestart: boolean): Operation {
  return {
    id: 'op-setting-1',
    type: 'settings.apply',
    status: 'succeeded',
    title: { code: 'op.settings.apply', params: { key: 'telemetry.disabled' } },
    object: 'telemetry.disabled',
    queueClass: 'settings',
    createdAt: '2026-12-19T10:00:00.000Z',
    startedAt: '2026-12-19T10:00:00.000Z',
    finishedAt: '2026-12-19T10:00:01.000Z',
    steps: [
      {
        id: 'command',
        title: { code: 'step.sbx_setting.command', params: {} },
        status: 'succeeded',
        detail: {},
        startedAt: '2026-12-19T10:00:00.000Z',
        finishedAt: '2026-12-19T10:00:00.500Z',
      },
      {
        id: 'verify',
        title: { code: 'step.sbx_setting.verify', params: {} },
        status: 'succeeded',
        detail: { key: 'telemetry.disabled', requiresRestart, value: true },
        startedAt: '2026-12-19T10:00:00.500Z',
        finishedAt: '2026-12-19T10:00:01.000Z',
      },
    ],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  // Маршрутизатор нужен: панель операции содержит ссылку на журнал операции
  const rootRoute = createRootRoute({ component: () => <SbxSettingsSection /> })
  const opRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/operations/$id',
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([opRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return client
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  vi.restoreAllMocks()
})

describe('SbxSettingsSection — загрузка', () => {
  it('загрузка: карточка телеметрии и таблица с настройкой', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(STATUS)
    vi.spyOn(api, 'getSbxSettingsTable').mockResolvedValue(TABLE)

    renderSection()

    expect(await screen.findByText('Частые настройки')).toBeInTheDocument()
    expect(screen.getByTestId('sbx-card-telemetry')).toBeInTheDocument()
    expect(screen.getByTestId('sbx-card-telemetry')).toHaveTextContent(
      'Телеметрия',
    )
    expect(
      screen.getByRole('region', { name: 'Все настройки' }),
    ).toBeInTheDocument()
    // Ключ виден и на карточке (подпись переключателя), и в таблице
    expect(
      screen.getAllByText('telemetry.disabled').length,
    ).toBeGreaterThanOrEqual(2)
    // Проверка пути к реестра — блок с кнопкой
    expect(
      screen.getByRole('button', { name: 'Проверить путь к реестру' }),
    ).toBeInTheDocument()
  })

  it('ошибка чтения — карточка с кодом и «Повторить»', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(STATUS)
    vi.spyOn(api, 'getSbxSettingsTable').mockRejectedValue(
      new ApiError(503, {
        code: 'daemon.not_running',
        params: {},
        technical: 'test',
        details: [],
        hints: [],
        output: '',
      }),
    )

    renderSection()

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Демон sbx не работает',
    )
    expect(
      screen.getByRole('button', { name: 'Повторить' }),
    ).toBeInTheDocument()
  })
})

describe('SbxSettingsSection — изменение и сброс', () => {
  it('изменение: диалог, операция на месте, баннер перезапуска по verify', async () => {
    const user = userEvent.setup()
    const setSbxSetting = vi
      .spyOn(api, 'setSbxSetting')
      .mockResolvedValue(succeededOperation(true))
    vi.spyOn(api, 'getOperation').mockResolvedValue(succeededOperation(true))
    vi.spyOn(api, 'systemStatus').mockResolvedValue(STATUS)
    vi.spyOn(api, 'getSbxSettingsTable').mockResolvedValue(TABLE)
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([])

    renderSection()
    const tableSection = await screen.findByRole('region', {
      name: 'Все настройки',
    })
    await user.click(
      within(tableSection).getByRole('button', { name: 'Изменить' }),
    )

    // Диалог переключателя: включаем и сохраняем (кнопки — в футере диалога)
    const dialog = screen.getByTestId('sbx-edit-dialog')
    await user.click(within(dialog).getByRole('switch'))
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))

    await waitFor(() => {
      expect(setSbxSetting).toHaveBeenCalledWith('telemetry.disabled', true)
    })
    // Ход операции с итогом и шагами на месте
    expect(
      await screen.findByText('Настройка telemetry.disabled изменена'),
    ).toBeInTheDocument()
    // verify сообщил о перезапуске — баннер с кнопкой демона
    expect(
      await screen.findByText('Требуется перезапуск демона'),
    ).toBeInTheDocument()
    expect(
      screen.getAllByRole('button', { name: 'Перезапустить демон' }).length,
    ).toBeGreaterThan(0)
  })

  it('ошибка подачи (400) остаётся в диалоге, введённое не теряется', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'setSbxSetting').mockRejectedValue(
      new ApiError(400, {
        code: 'sbx_setting.type_mismatch',
        params: { key: 'telemetry.disabled', expected: 'bool', got: 'int' },
        technical: 'test',
        details: [],
        hints: [],
        output: '',
      }),
    )
    vi.spyOn(api, 'systemStatus').mockResolvedValue(STATUS)
    vi.spyOn(api, 'getSbxSettingsTable').mockResolvedValue(TABLE)

    renderSection()
    const tableSection = await screen.findByRole('region', {
      name: 'Все настройки',
    })
    await user.click(
      within(tableSection).getByRole('button', { name: 'Изменить' }),
    )
    screen.getByTestId('sbx-edit-dialog')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'должно быть типа bool, а получено',
    )
    // Диалог не закрылся — можно исправить значение
    expect(screen.getByTestId('sbx-edit-dialog')).toBeInTheDocument()
  })

  it('сброс: подтверждение «Сбросить настройку …» и операция settings.unset', async () => {
    const user = userEvent.setup()
    const unsetSbxSetting = vi
      .spyOn(api, 'unsetSbxSetting')
      .mockImplementation(async (key: string) => ({
        ...succeededOperation(false),
        type: 'settings.unset',
        title: { code: 'op.settings.unset', params: { key } },
      }))
    vi.spyOn(api, 'getOperation').mockResolvedValue({
      ...succeededOperation(false),
      type: 'settings.unset',
    })
    vi.spyOn(api, 'systemStatus').mockResolvedValue(STATUS)
    vi.spyOn(api, 'getSbxSettingsTable').mockResolvedValue(TABLE)

    renderSection()
    const tableSection = await screen.findByRole('region', {
      name: 'Все настройки',
    })
    await user.click(
      within(tableSection).getByRole('button', { name: 'Сбросить' }),
    )

    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText('Сбросить настройку telemetry.disabled?'),
    ).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Сбросить' }))

    await waitFor(() => {
      expect(unsetSbxSetting).toHaveBeenCalledWith('telemetry.disabled')
    })
    expect(
      await screen.findByText('Настройка telemetry.disabled сброшена'),
    ).toBeInTheDocument()
  })
})

describe('SbxSettingsSection — демо-режим', () => {
  it('только чтение: пояснение, «Изменить» и «Сбросить» выключены', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue({ ...STATUS, demo: true })
    vi.spyOn(api, 'getSbxSettingsTable').mockResolvedValue(TABLE)

    renderSection()
    expect(
      await screen.findByText(/Демо-режим: таблицу и карточки/),
    ).toBeInTheDocument()
    const tableSection = screen.getByRole('region', { name: 'Все настройки' })
    expect(
      within(tableSection).getByRole('button', { name: 'Изменить' }),
    ).toBeDisabled()
    expect(
      within(tableSection).getByRole('button', { name: 'Сбросить' }),
    ).toBeDisabled()
    // В демо кнопки пробы пути к реестру нет — есть пояснение
    expect(
      screen.queryByRole('button', { name: 'Проверить путь к реестру' }),
    ).toBeNull()
    expect(screen.getByText(/сетевые пробы не выполняются/)).toBeInTheDocument()
  })
})
