// Тесты секции «Настройки sbx» (T-3.6.9…T-3.6.11, T-3.12.31): загрузка и
// ошибка, карточки и таблица остальных настроек, диалог изменения с
// операцией на месте, баннер перезапуска по детали verify, сброс с
// подтверждением, ошибка подачи в диалоге, предупреждение об открытом
// хранении только под карточкой прокси, демо-режим — только чтение.

import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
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
  entries: [
    row(),
    row({
      key: 'daemon.metrics',
      value: false,
      defaultValue: true,
      source: 'override',
      description: 'Expose daemon metrics endpoint',
      requiresRestart: true,
      overridden: true,
      cards: [],
    }),
  ],
}

const PROXY_TABLE: SbxSettingsTable = {
  checkedAt: '2026-12-19T10:00:00.000Z',
  cards: [
    { id: 'proxy', keys: ['proxy'] },
    { id: 'proxy_exclusions', keys: ['no_proxy'] },
  ],
  entries: [
    row({
      key: 'proxy',
      value: 'http://svc-user:••••••@corp-proxy.local:3128',
      defaultValue: '',
      source: 'override',
      type: 'string',
      description: 'HTTP(S) proxy',
      cards: ['proxy'],
    }),
    row({
      key: 'no_proxy',
      value: ['corp.local'],
      defaultValue: [],
      source: 'override',
      type: 'json',
      description: 'Hosts reached directly',
      cards: ['proxy_exclusions'],
    }),
  ],
}

function succeededOperation(
  requiresRestart: boolean,
  key = 'daemon.metrics',
): Operation {
  return {
    id: 'op-setting-1',
    type: 'settings.apply',
    status: 'succeeded',
    title: { code: 'op.settings.apply', params: { key } },
    object: key,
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
        detail: { key, requiresRestart, value: true },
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
  it('загрузка: карточка телеметрии и таблица остальных настроек', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(STATUS)
    vi.spyOn(api, 'getSbxSettingsTable').mockResolvedValue(TABLE)

    renderSection()

    expect(await screen.findByText('Частые настройки')).toBeInTheDocument()
    const card = screen.getByTestId('sbx-card-telemetry')
    expect(card).toHaveTextContent('Телеметрия')
    const tableSection = screen.getByRole('region', {
      name: 'Остальные настройки',
    })
    expect(
      within(tableSection).getByText('Настройки, не вошедшие в карточки выше.'),
    ).toBeInTheDocument()
    // Ключ карточки в таблице не повторяется, остальные настройки — в таблице;
    // переключатель телеметрии подписан словарём, а не сырым ключом
    expect(
      within(card).getByRole('switch', { name: 'Отключить телеметрию' }),
    ).toBeInTheDocument()
    expect(within(card).queryByText('telemetry.disabled')).toBeNull()
    expect(within(tableSection).queryByText('telemetry.disabled')).toBeNull()
    expect(within(tableSection).getByText('daemon.metrics')).toBeInTheDocument()
    // Проба пути к реестру переехала на «Доктора» (T-3.12.32)
    expect(screen.queryByTestId('sbx-registry-path')).toBeNull()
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
      name: 'Остальные настройки',
    })
    await user.click(
      within(tableSection).getByRole('button', { name: 'Изменить' }),
    )

    // Диалог переключателя: включаем и сохраняем (кнопки — в футере диалога)
    const dialog = screen.getByTestId('sbx-edit-dialog')
    await user.click(within(dialog).getByRole('switch'))
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))

    await waitFor(() => {
      expect(setSbxSetting).toHaveBeenCalledWith('daemon.metrics', true)
    })
    // Ход операции с итогом и шагами на месте
    expect(
      await screen.findByText('Настройка daemon.metrics изменена'),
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
        params: { key: 'daemon.metrics', expected: 'bool', got: 'int' },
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
      name: 'Остальные настройки',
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

  it('ошибка сброса показывается карточкой под подтверждением', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'unsetSbxSetting').mockRejectedValue(
      new ApiError(503, {
        code: 'daemon.not_running',
        params: {},
        technical: 'test: daemon down',
        details: [],
        hints: [],
        output: '',
      }),
    )
    vi.spyOn(api, 'systemStatus').mockResolvedValue(STATUS)
    vi.spyOn(api, 'getSbxSettingsTable').mockResolvedValue(TABLE)

    renderSection()
    const tableSection = await screen.findByRole('region', {
      name: 'Остальные настройки',
    })
    await user.click(
      within(tableSection).getByRole('button', { name: 'Сбросить' }),
    )
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Сбросить' }))

    expect(await screen.findByText('Настройка не сброшена')).toBeInTheDocument()
    expect(
      screen.getByText('Демон sbx не работает — запустите его и повторите.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('сброс: подтверждение «Сбросить настройку …» и операция settings.unset', async () => {
    const user = userEvent.setup()
    const unsetSbxSetting = vi
      .spyOn(api, 'unsetSbxSetting')
      .mockImplementation(async (key: string) => ({
        ...succeededOperation(false, key),
        type: 'settings.unset',
        title: { code: 'op.settings.unset', params: { key } },
      }))
    vi.spyOn(api, 'getOperation').mockResolvedValue({
      ...succeededOperation(false, 'daemon.metrics'),
      type: 'settings.unset',
      title: {
        code: 'op.settings.unset',
        params: { key: 'daemon.metrics' },
      },
    })
    vi.spyOn(api, 'systemStatus').mockResolvedValue(STATUS)
    vi.spyOn(api, 'getSbxSettingsTable').mockResolvedValue(TABLE)

    renderSection()
    const tableSection = await screen.findByRole('region', {
      name: 'Остальные настройки',
    })
    await user.click(
      within(tableSection).getByRole('button', { name: 'Сбросить' }),
    )

    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText('Сбросить настройку daemon.metrics?'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Переопределение настройки daemon.metrics в конфигурации sbx',
      ),
    ).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Сбросить' }))

    await waitFor(() => {
      expect(unsetSbxSetting).toHaveBeenCalledWith('daemon.metrics')
    })
    expect(
      await screen.findByText('Настройка daemon.metrics сброшена'),
    ).toBeInTheDocument()
  })
})

describe('SbxSettingsSection — карточки прокси', () => {
  it('предупреждение об открытом хранении — у прокси и исключений со своими текстами', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(STATUS)
    vi.spyOn(api, 'getSbxSettingsTable').mockResolvedValue(PROXY_TABLE)

    renderSection()
    const proxyCard = await screen.findByTestId('sbx-card-proxy')
    const exclusionsCard = screen.getByTestId('sbx-card-proxy_exclusions')

    expect(
      within(proxyCard).getByText(
        'sbx хранит адрес прокси на диске в открытом виде.',
      ),
    ).toBeInTheDocument()
    expect(
      within(exclusionsCard).getByText(
        'sbx хранит исключения прокси на диске в открытом виде.',
      ),
    ).toBeInTheDocument()
  })

  it('предупреждение об открытом хранении не показывается при пустом адресе прокси', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(STATUS)
    vi.spyOn(api, 'getSbxSettingsTable').mockResolvedValue({
      checkedAt: '2026-12-19T10:00:00.000Z',
      cards: [{ id: 'proxy', keys: ['proxy'] }],
      entries: [
        row({
          key: 'proxy',
          value: '',
          defaultValue: '',
          source: 'default',
          type: 'string',
          description: 'HTTP(S) proxy',
          cards: ['proxy'],
        }),
      ],
    })

    renderSection()
    const proxyCard = await screen.findByTestId('sbx-card-proxy')
    expect(proxyCard).toBeInTheDocument()
    expect(
      within(proxyCard).queryByText(
        'sbx хранит адрес прокси на диске в открытом виде.',
      ),
    ).toBeNull()
  })

  it('исключения прокси с учётными данными: предупреждение и подтверждение', async () => {
    const user = userEvent.setup()
    const setSbxSetting = vi
      .spyOn(api, 'setSbxSetting')
      .mockResolvedValue(succeededOperation(false, 'no_proxy'))
    vi.spyOn(api, 'getOperation').mockResolvedValue(
      succeededOperation(false, 'no_proxy'),
    )
    vi.spyOn(api, 'systemStatus').mockResolvedValue(STATUS)
    vi.spyOn(api, 'getSbxSettingsTable').mockResolvedValue({
      checkedAt: '2026-12-19T10:00:00.000Z',
      cards: [{ id: 'proxy_exclusions', keys: ['no_proxy'] }],
      entries: [
        row({
          key: 'no_proxy',
          value: ['http://user:pass@internal.example.com'],
          defaultValue: [],
          source: 'override',
          type: 'json',
          description: 'Hosts reached directly',
          cards: ['proxy_exclusions'],
        }),
      ],
    })

    renderSection()
    const card = await screen.findByTestId('sbx-card-proxy_exclusions')
    expect(
      await within(card).findByText(
        'sbx хранит исключения прокси на диске в открытом виде.',
      ),
    ).toBeInTheDocument()
    await user.click(
      within(card).getByRole('button', { name: 'Показать JSON' }),
    )
    const editor = within(card).getByLabelText('Значение')
    fireEvent.change(editor, {
      target: { value: '["http://user:pass@other.example.com"]' },
    })
    await user.click(within(card).getByRole('button', { name: 'Подтвердить' }))

    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText(
        'sbx хранит исключения прокси на диске в открытом виде.',
      ),
    ).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => {
      expect(setSbxSetting).toHaveBeenCalledWith('no_proxy', [
        'http://user:pass@other.example.com',
      ])
    })
  })

  it('сохранение адреса прокси из карточки — с подтверждением', async () => {
    const user = userEvent.setup()
    const setSbxSetting = vi
      .spyOn(api, 'setSbxSetting')
      .mockResolvedValue(succeededOperation(false, 'proxy'))
    vi.spyOn(api, 'getOperation').mockResolvedValue(
      succeededOperation(false, 'proxy'),
    )
    vi.spyOn(api, 'systemStatus').mockResolvedValue(STATUS)
    vi.spyOn(api, 'getSbxSettingsTable').mockResolvedValue(PROXY_TABLE)

    renderSection()
    const proxyCard = await screen.findByTestId('sbx-card-proxy')
    const field = within(proxyCard).getByLabelText('proxy')
    await user.clear(field)
    await user.type(field, 'http://new:secret@h:3128')
    await user.click(
      within(proxyCard).getByRole('button', { name: 'Подтвердить' }),
    )

    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText(
        'sbx хранит адрес прокси на диске в открытом виде.',
      ),
    ).toBeInTheDocument()
    expect(setSbxSetting).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => {
      expect(setSbxSetting).toHaveBeenCalledWith(
        'proxy',
        'http://new:secret@h:3128',
      )
    })
  })

  it('сохранение исключений прокси из карточки — с подтверждением', async () => {
    const user = userEvent.setup()
    const setSbxSetting = vi
      .spyOn(api, 'setSbxSetting')
      .mockResolvedValue(succeededOperation(false, 'no_proxy'))
    vi.spyOn(api, 'getOperation').mockResolvedValue(
      succeededOperation(false, 'no_proxy'),
    )
    vi.spyOn(api, 'systemStatus').mockResolvedValue(STATUS)
    vi.spyOn(api, 'getSbxSettingsTable').mockResolvedValue(PROXY_TABLE)

    renderSection()
    const exclusionsCard = await screen.findByTestId(
      'sbx-card-proxy_exclusions',
    )
    await user.click(
      within(exclusionsCard).getByRole('button', { name: 'Показать JSON' }),
    )
    const editor = within(exclusionsCard).getByLabelText('Значение')
    fireEvent.change(editor, { target: { value: '["internal.example.com"]' } })
    await user.click(
      within(exclusionsCard).getByRole('button', { name: 'Подтвердить' }),
    )

    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText(
        'sbx хранит исключения прокси на диске в открытом виде.',
      ),
    ).toBeInTheDocument()
    expect(setSbxSetting).not.toHaveBeenCalled()
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))

    await waitFor(() => {
      expect(setSbxSetting).toHaveBeenCalledWith('no_proxy', [
        'internal.example.com',
      ])
    })
  })
})

describe('SbxSettingsSection — демо-режим', () => {
  it('только чтение: «Изменить» и «Сбросить» выключены, локальной оговорки нет', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue({ ...STATUS, demo: true })
    vi.spyOn(api, 'getSbxSettingsTable').mockResolvedValue(TABLE)

    renderSection()
    const tableSection = await screen.findByRole('region', {
      name: 'Остальные настройки',
    })
    expect(
      within(tableSection).getByRole('button', { name: 'Изменить' }),
    ).toBeDisabled()
    expect(
      within(tableSection).getByRole('button', { name: 'Сбросить' }),
    ).toBeDisabled()
    // Оговорка демо-режима одна — на странице «Настройки sbx»
    expect(screen.queryByText(/Демо-режим/)).toBeNull()
    // Пробы пути к реестру на экране настроек нет — она на «Докторе»
    expect(screen.queryByTestId('sbx-registry-path')).toBeNull()
  })
})
