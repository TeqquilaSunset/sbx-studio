// Тесты страницы «Настройки sbx»: с остановленным демоном таблица скрыта
// и показан баннер окружения с «Запустить демон»; в рабочем окружении —
// секция настроек и карточка «Журнал демона» (T-3.11.11 — перенесена
// с «Доктора»), в демо-режиме применение уровня скрыто.

import { render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import { i18n } from '@/app/i18n'
import { api } from '@/shared/api'
import type { EnvironmentHealth, SystemStatus } from '@/shared/api/contracts'

import { SbxSettingsPage } from './sbx-settings'

const STATUS_OK: SystemStatus = {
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

function health(daemonDown: boolean): EnvironmentHealth {
  const check: EnvironmentHealth['checks'][number] = daemonDown
    ? {
        id: 'daemon',
        status: 'fail',
        detail: { code: 'health.detail.daemon_down', params: {} },
        problem: {
          code: 'health.problem.daemon_down',
          params: { state: 'stopped' },
        },
        action: { code: 'health.action.start_daemon', params: {} },
        diagnoseId: null,
      }
    : {
        id: 'daemon',
        status: 'ok',
        detail: { code: 'health.detail.daemon_up' },
        problem: null,
        action: null,
        diagnoseId: null,
      }
  return {
    checkedAt: '2026-12-19T10:00:00.000Z',
    cached: false,
    sbx: {
      found: true,
      path: 'C:/tools/sbx.exe',
      clientVersion: 'v0.56.0',
      daemonState: daemonDown ? 'stopped' : 'running',
      daemonVersion: 'v0.56.0',
      verified: true,
      verifiedRange: '0.55.2-0.56.0',
    },
    checks: [check],
    summary: {
      ok: daemonDown ? 0 : 1,
      warn: 0,
      fail: daemonDown ? 1 : 0,
      unknown: 0,
      skipped: 0,
    },
  }
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const rootRoute = createRootRoute({ component: () => <SbxSettingsPage /> })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  vi.restoreAllMocks()
})

describe('SbxSettingsPage', () => {
  it('демон не работает: баннер с «Запустить демон», таблица не читается', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(STATUS_OK)
    vi.spyOn(api, 'getHealth').mockResolvedValue(health(true))
    const getTable = vi
      .spyOn(api, 'getSbxSettingsTable')
      .mockRejectedValue(new Error('must not be called'))

    renderPage()

    const banner = await screen.findByText('Демон sbx не отвечает')
    expect(banner).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Запустить демон' }),
    ).toBeInTheDocument()
    expect(getTable).not.toHaveBeenCalled()
    expect(screen.queryByText('Остальные настройки')).toBeNull()
  })

  it('без sbx: баннер ограниченного режима вместо таблицы', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue({
      ...STATUS_OK,
      sbx: null,
    })
    const getTable = vi.spyOn(api, 'getSbxSettingsTable')

    renderPage()

    expect(
      await screen.findByText('sbx не найден на этой машине'),
    ).toBeInTheDocument()
    expect(getTable).not.toHaveBeenCalled()
  })

  it('окружение в порядке: заголовок, секция настроек и карточка «Журнал демона»', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(STATUS_OK)
    vi.spyOn(api, 'getHealth').mockResolvedValue(health(false))
    vi.spyOn(api, 'getSbxSettingsTable').mockResolvedValue({
      checkedAt: '2026-12-19T10:00:00.000Z',
      cards: [],
      entries: [],
    })

    renderPage()

    expect(
      await screen.findByRole('heading', { name: 'Настройки sbx' }),
    ).toBeInTheDocument()
    expect(
      await screen.findByTestId('sbx-settings-section'),
    ).toBeInTheDocument()
    // Подпись экрана объясняет, чьи настройки и что менять нельзя
    expect(screen.getByText(/Настройки демона sbx/)).toBeInTheDocument()

    // Карточка «Журнал демона» — на той же странице (T-3.11.11), уровни
    // читаются, «Применить» выключена, пока выбор не изменился
    const card = await screen.findByTestId('log-level-card')
    expect(within(card).getByText('Общий журнал')).toBeInTheDocument()
    expect(within(card).getByText('Журнал прокси')).toBeInTheDocument()
    expect(
      within(card).getByRole('button', { name: 'Применить' }),
    ).toBeDisabled()
  })

  it('демо-режим: одна оговорка над разделами, локальных нет', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue({
      ...STATUS_OK,
      demo: true,
    })
    vi.spyOn(api, 'getSbxSettingsTable').mockResolvedValue({
      checkedAt: '2026-12-19T10:00:00.000Z',
      cards: [{ id: 'telemetry', keys: ['telemetry.disabled'] }],
      entries: [
        {
          key: 'telemetry.disabled',
          value: false,
          defaultValue: false,
          source: 'default',
          type: 'bool',
          description: 'Disable telemetry',
          requiresRestart: false,
          envVar: null,
          masked: false,
          locked: false,
          overridden: true,
          cards: ['telemetry'],
        },
      ],
    })

    renderPage()

    expect(
      await screen.findByTestId('sbx-settings-demo-note'),
    ).toHaveTextContent('Демо-режим: таблицу и карточки')
    expect(screen.getAllByText(/Демо-режим: таблицу и карточки/)).toHaveLength(
      1,
    )
    expect(screen.queryByText(/Демо-режим: действие недоступно/)).toBeNull()
    // Карточка телеметрии без локальной оговорки демо-режима
    const card = await screen.findByTestId('sbx-card-telemetry')
    expect(within(card).queryByText(/Демо-режим/)).toBeNull()

    const logLevel = await screen.findByTestId('log-level-card')
    expect(
      within(logLevel).queryByRole('button', { name: 'Применить' }),
    ).toBeNull()
    expect(within(logLevel).queryByText(/демо-режим/)).toBeNull()
  })
})
