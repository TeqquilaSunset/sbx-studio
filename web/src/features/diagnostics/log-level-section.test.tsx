// Тесты карточки «Журнал демона» (T-3.6.4, FR-DIA-11; с T-3.11.11 карточка
// смонтирована в «Настройках sbx» вместо «Доктора»): уровни по категориям
// с «неизвестно», выбор уровня и «Применить» подаёт операцию
// system.log_level, демо-режим скрывает применение с пояснением,
// daemon.not_running — с кнопкой запуска демона.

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
import type { DaemonLogLevels } from '@/shared/api/domains/diagnostics'

import { LogLevelSection } from './log-level-section'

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

function levels(general: string, proxy: string): DaemonLogLevels {
  return { checkedAt: '2026-12-19T10:00:00.000Z', general, proxy }
}

const LOG_OPERATION: Operation = {
  id: 'op-log-level',
  type: 'system.log_level',
  status: 'succeeded',
  title: {
    code: 'op.system.log_level',
    params: { target: 'proxy', level: 'debug' },
  },
  object: null,
  queueClass: 'settings',
  createdAt: '2026-12-19T10:00:00.000Z',
  startedAt: '2026-12-19T10:00:00.000Z',
  finishedAt: '2026-12-19T10:00:01.000Z',
  steps: ['command', 'verify'].map((id) => ({
    id,
    title: { code: `step.log_level.${id}`, params: {} },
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

function renderSection(path = '/') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const rootRoute = createRootRoute({ component: () => <LogLevelSection /> })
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
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('LogLevelSection (T-3.6.4, FR-DIA-11)', () => {
  it('показывает уровни категорий; применение подаёт операцию по категории', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getLogLevels').mockResolvedValue(levels('info', 'info'))
    const submit = vi
      .spyOn(api, 'submitLogLevel')
      .mockResolvedValue(LOG_OPERATION)
    vi.spyOn(api, 'getOperation').mockResolvedValue(LOG_OPERATION)
    renderSection()

    const card = await screen.findByTestId('log-level-card')
    await within(card).findByText('Общий журнал')
    expect(within(card).getByText('Журнал прокси')).toBeInTheDocument()

    // Смена уровня прокси на debug и «Применить»
    const selects = await within(card).findAllByRole('combobox')
    await user.selectOptions(selects[1]!, 'debug')
    await user.click(within(card).getByRole('button', { name: 'Применить' }))

    await waitFor(() => {
      expect(submit).toHaveBeenCalledWith({ target: 'proxy', level: 'debug' })
    })
    expect(
      await screen.findByText('Уровень журнала обновлён'),
    ).toBeInTheDocument()
  })

  it('уровень unknown читается как «неизвестно»', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getLogLevels').mockResolvedValue(levels('unknown', 'info'))
    renderSection()

    const card = await screen.findByTestId('log-level-card')
    const general = (await within(card).findAllByRole('combobox'))[0]
    expect(general).toHaveValue('unknown')
    // Вариант «неизвестно» есть в списке
    expect(await within(general!).findByText('неизвестно')).toBeInTheDocument()
  })

  it('кнопка «Применить» выключена, пока выбор не изменился', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getLogLevels').mockResolvedValue(levels('info', 'info'))
    renderSection()

    const card = await screen.findByTestId('log-level-card')
    await screen.findByRole('button', { name: 'Применить' })
    expect(
      within(card).getByRole('button', { name: 'Применить' }),
    ).toBeDisabled()
  })

  it('в демо-режиме применение скрыто, выбор выключен, локальной оговорки нет', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status({ demo: true }))
    vi.spyOn(api, 'getLogLevels').mockResolvedValue(levels('info', 'info'))
    renderSection()

    const card = await screen.findByTestId('log-level-card')
    await waitFor(() =>
      expect(
        within(card).queryByRole('button', { name: 'Применить' }),
      ).toBeNull(),
    )
    // Выборы выключены
    for (const select of await within(card).findAllByRole('combobox')) {
      expect(select).toBeDisabled()
    }
    expect(within(card).queryByText(/Демо-режим|демо-режим/)).toBeNull()
  })

  it('ошибка подачи показывается карточкой, даже когда операции ещё нет', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getLogLevels').mockResolvedValue(levels('info', 'info'))
    vi.spyOn(api, 'submitLogLevel').mockRejectedValue(
      new ApiError(503, {
        code: 'daemon.not_running',
        params: {},
        technical: 'test: daemon down',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderSection()

    const card = await screen.findByTestId('log-level-card')
    const selects = await within(card).findAllByRole('combobox')
    await user.selectOptions(selects[1]!, 'debug')
    await user.click(within(card).getByRole('button', { name: 'Применить' }))

    expect(
      await within(card).findByText('Уровень журнала не изменён'),
    ).toBeInTheDocument()
    expect(
      within(card).getByText(
        'Демон sbx не работает — запустите его и повторите.',
      ),
    ).toBeInTheDocument()
  })

  it('якорь #log-level прокручивает карточку в поле зрения', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getLogLevels').mockResolvedValue(levels('info', 'info'))
    const scrollIntoView = vi
      .spyOn(Element.prototype, 'scrollIntoView')
      .mockImplementation(() => {})
    renderSection('/#log-level')
    await screen.findByTestId('log-level-card')

    await waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
    })
    expect(scrollIntoView.mock.contexts[0]).toBe(
      document.getElementById('log-level'),
    )
  })

  it('daemon.not_running: кнопка запуска демона на месте', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getLogLevels').mockRejectedValue(
      new ApiError(503, {
        code: 'daemon.not_running',
        params: {},
        technical: 'test: daemon down',
        details: [],
        hints: [],
        output: '',
      }),
    )
    const daemonAction = vi.spyOn(api, 'daemonAction').mockResolvedValue({
      ...LOG_OPERATION,
      id: 'op-log-daemon',
      type: 'system.daemon.start',
      title: { code: 'op.system.daemon.start', params: {} },
    })
    renderSection()

    const card = await screen.findByTestId('log-level-card')
    expect(
      await within(card).findByText('Уровни журнала не прочитаны'),
    ).toBeVisible()
    await user.click(
      within(card).getByRole('button', { name: 'Запустить демон' }),
    )
    await waitFor(() => {
      expect(daemonAction).toHaveBeenCalledWith('start')
    })
    expect(await screen.findByText('Демон sbx запущен')).toBeInTheDocument()
  })
})
