// Тесты блока «Обслуживание» на «Докторе» (пакет 3.6): подтверждение
// второго класса у выхода и обновления с числом работающих песочниц,
// запуск демона при daemon.not_running, версии после обновления, мастер
// сброса с числами и словом-подтверждением, переход на онбординг после
// сброса, скрытие действий в демо-режиме и без sbx.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  Outlet,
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
  SandboxSummary,
  SystemStatus,
} from '@/shared/api/contracts'
import type { EnvironmentHealth } from '@/shared/api/domains/diagnostics'

import { MaintenanceSection } from './MaintenanceSection'

function check(
  id: string,
  status: EnvironmentHealth['checks'][number]['status'],
  detail: EnvironmentHealth['checks'][number]['detail'],
): EnvironmentHealth['checks'][number] {
  return { id, status, detail, problem: null, action: null, diagnoseId: null }
}

function healthFixture(daemonUp: boolean): EnvironmentHealth {
  return {
    checkedAt: '2026-12-19T10:00:00.000Z',
    cached: false,
    sbx: {
      found: true,
      path: 'C:/tools/sbx.exe',
      clientVersion: 'v0.56.0',
      daemonState: daemonUp ? 'running' : 'stopped',
      daemonVersion: 'v0.56.0',
      verified: true,
      verifiedRange: '0.55.2-0.56.0',
    },
    checks: [
      check(
        'daemon',
        daemonUp ? 'ok' : 'fail',
        daemonUp
          ? { code: 'health.detail.daemon_up', params: {} }
          : { code: 'health.detail.daemon_down', params: {} },
      ),
      check('ssh', 'ok', { code: 'health.detail.ssh_ok', params: {} }),
    ],
    summary: {
      ok: daemonUp ? 2 : 1,
      warn: 0,
      fail: daemonUp ? 0 : 1,
      unknown: 0,
      skipped: 0,
    },
  }
}

function statusFixture(demo: boolean): SystemStatus {
  return {
    version: '0.1.0',
    demo,
    pid: 4242,
    port: 52341,
    startedAt: '2026-12-19T09:00:00.000Z',
    sbx: {
      clientVersion: '0.56.0',
      serverVersion: '0.56.0',
      daemonState: 'running',
    },
    warning: null,
    devOrigin: null,
  }
}

function sandbox(name: string, status: 'running' | 'stopped'): SandboxSummary {
  return {
    name,
    id: `${name}-id`,
    agent: 'shell',
    status,
    lastUsedAt: '2026-12-19T09:00:00.000Z',
    mounts: [],
    workspaces: [],
    createdAt: '2026-12-19T08:00:00.000Z',
    detached: false,
    cpus: null,
    memory: null,
    memoryMib: null,
  }
}

function operation(
  type: string,
  steps: { id: string; detail?: Record<string, unknown> }[] = [],
): Operation {
  const now = '2026-12-19T10:00:00.000Z'
  return {
    id: `op-${type}`,
    type,
    status: 'succeeded',
    title: { code: `op.${type}`, params: {} },
    object: null,
    queueClass: null,
    createdAt: now,
    startedAt: now,
    finishedAt: now,
    steps: steps.map((step) => ({
      id: step.id,
      title: { code: `step.${type}.${step.id}`, params: {} },
      status: 'succeeded',
      detail: step.detail ?? {},
      startedAt: now,
      finishedAt: now,
    })),
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

const SUBMIT_ERROR = (code: string): ApiError =>
  new ApiError(503, {
    code,
    params: {},
    technical: 'test',
    details: [],
    hints: [],
    output: '',
  })

const EMPTY_SECRETS = {
  service: [],
  custom: [],
  shadowedServices: [],
  envOnlyCount: 0,
}

function renderSection(health: EnvironmentHealth = healthFixture(true)) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <MaintenanceSection health={health} />
        <Outlet />
      </>
    ),
  })
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => null,
  })
  const onboardingRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/onboarding',
    component: () => <div data-testid="onboarding-page" />,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, onboardingRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return client
}

/** Общие подставки: статус не демо и общий список песочниц */
function mockBase(
  sandboxes: SandboxSummary[] = [],
  demo = false,
): ReturnType<typeof vi.spyOn> {
  vi.spyOn(api, 'systemStatus').mockResolvedValue(statusFixture(demo))
  return vi.spyOn(api, 'listSandboxes').mockResolvedValue(sandboxes)
}

/** Шаг мастера сброса до второго шага с введённым словом */
async function openResetStep2(
  user: ReturnType<typeof userEvent.setup>,
  word: string,
) {
  const card = await screen.findByTestId('maintenance-card')
  await user.click(within(card).getByRole('button', { name: 'Сбросить sbx' }))
  await screen.findByTestId('reset-step-1')
  await user.click(screen.getByRole('button', { name: 'Продолжить' }))
  await screen.findByTestId('reset-step-2')
  await user.type(screen.getByTestId('reset-confirm-input'), word)
  // Кнопка подтверждения — в футере диалога
  return within(screen.getByRole('dialog')).getByRole('button', {
    name: 'Сбросить sbx',
  })
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  vi.restoreAllMocks()
})

describe('MaintenanceSection (T-3.6.5, T-3.6.8, T-3.6.6)', () => {
  it('блок показывает три действия', async () => {
    mockBase([])
    renderSection()
    const card = await screen.findByTestId('maintenance-card')
    for (const name of ['Выйти из Docker', 'Обновить sbx', 'Сбросить sbx']) {
      expect(within(card).getByRole('button', { name })).toBeInTheDocument()
    }
  })

  it('в демо-режиме действия скрыты с пояснением', async () => {
    mockBase([], true)
    renderSection()
    const card = await screen.findByTestId('maintenance-card')
    await waitFor(() => {
      expect(
        within(card).getByText(/В демо-режиме обслуживание скрыто/),
      ).toBeInTheDocument()
    })
    expect(
      within(card).queryByRole('button', { name: 'Выйти из Docker' }),
    ).not.toBeInTheDocument()
    expect(
      within(card).queryByRole('button', { name: 'Обновить sbx' }),
    ).not.toBeInTheDocument()
    expect(
      within(card).queryByRole('button', { name: 'Сбросить sbx' }),
    ).not.toBeInTheDocument()
  })

  it('выход при пустом списке песочниц показывает «0», а не «неизвестно»', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'submitLogout').mockResolvedValue(operation('system.logout'))
    mockBase([])
    renderSection()
    const card = await screen.findByTestId('maintenance-card')
    await waitFor(() => expect(api.listSandboxes).toHaveBeenCalled())
    await user.click(
      within(card).getByRole('button', { name: 'Выйти из Docker' }),
    )
    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText('Работающих песочниц: 0.'),
    ).toBeInTheDocument()
  })

  it('выход требует подтверждения с числом работающих песочниц и подаёт system.logout', async () => {
    const user = userEvent.setup()
    const submitLogout = vi
      .spyOn(api, 'submitLogout')
      .mockResolvedValue(operation('system.logout'))
    vi.spyOn(api, 'getOperation').mockResolvedValue(
      operation('system.logout', [
        { id: 'command' },
        { id: 'verify', detail: { signedOut: true } },
      ]),
    )
    mockBase([
      sandbox('dotnet10', 'running'),
      sandbox('tools', 'running'),
      sandbox('old', 'stopped'),
    ])
    renderSection()
    const card = await screen.findByTestId('maintenance-card')

    await user.click(
      within(card).getByRole('button', { name: 'Выйти из Docker' }),
    )
    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText('Будут остановлены работающие песочницы: 2.'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Вход в Docker будет отозван — понадобится войти снова.',
      ),
    ).toBeInTheDocument()

    // Отмена не подаёт действие
    await user.click(within(dialog).getByRole('button', { name: 'Отменить' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    expect(submitLogout).not.toHaveBeenCalled()

    await user.click(
      within(card).getByRole('button', { name: 'Выйти из Docker' }),
    )
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Выйти из Docker',
      }),
    )
    await waitFor(() => {
      expect(submitLogout).toHaveBeenCalledTimes(1)
    })
    expect(
      await screen.findByText('Выход из Docker выполнен'),
    ).toBeInTheDocument()
  })

  it('обновление: подтверждение, успех с новыми версиями из шага verify', async () => {
    const user = userEvent.setup()
    const submitUpdate = vi
      .spyOn(api, 'submitUpdate')
      .mockResolvedValue(operation('system.update'))
    vi.spyOn(api, 'getOperation').mockResolvedValue(
      operation('system.update', [
        { id: 'command' },
        { id: 'wait' },
        {
          id: 'verify',
          detail: { clientVersion: 'v0.57.0', serverVersion: 'v0.57.0' },
        },
      ]),
    )
    mockBase([])
    renderSection()
    const card = await screen.findByTestId('maintenance-card')

    await user.click(within(card).getByRole('button', { name: 'Обновить sbx' }))
    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText(
        /Будет поставлено то обновление, которое демон уже скачал и проверил/,
      ),
    ).toBeInTheDocument()
    await user.click(
      within(dialog).getByRole('button', { name: 'Обновить sbx' }),
    )
    await waitFor(() => {
      expect(submitUpdate).toHaveBeenCalledTimes(1)
    })
    expect(await screen.findByText('sbx обновлён')).toBeInTheDocument()
    expect(
      await screen.findByText(
        'Новая версия sbx: клиент v0.57.0, демон v0.57.0.',
      ),
    ).toBeInTheDocument()
  })

  it('обновление без демона: карточка daemon.not_running и кнопка запуска демона', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'submitUpdate').mockRejectedValue(
      SUBMIT_ERROR('daemon.not_running'),
    )
    const daemonAction = vi
      .spyOn(api, 'daemonAction')
      .mockResolvedValue(operation('system.daemon.start'))
    vi.spyOn(api, 'getOperation').mockResolvedValue(
      operation('system.daemon.start', [
        { id: 'command' },
        { id: 'wait' },
        { id: 'verify' },
      ]),
    )
    mockBase([])
    renderSection(healthFixture(false))
    const card = await screen.findByTestId('maintenance-card')

    await user.click(within(card).getByRole('button', { name: 'Обновить sbx' }))
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Обновить sbx',
      }),
    )
    expect(await screen.findByText(/Демон sbx не работает/)).toBeInTheDocument()
    expect(
      screen.getByText(/Обновление требует работающего демона/),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Запустить демон' }))
    await waitFor(() => {
      expect(daemonAction).toHaveBeenCalledWith('start')
    })
    expect(await screen.findByText('Демон sbx запущен')).toBeInTheDocument()
  })

  it('сброс, шаг 1: последствия с числами, состояние SSH и переключатель ключей', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'submitReset').mockResolvedValue(operation('system.reset'))
    vi.spyOn(api, 'getOperation').mockResolvedValue(operation('system.reset'))
    mockBase([
      sandbox('dotnet10', 'running'),
      sandbox('old', 'stopped'),
      sandbox('older', 'stopped'),
    ])
    vi.spyOn(api, 'listSecrets').mockResolvedValue({
      service: [
        {
          scope: 'global',
          type: 'service',
          name: 'probe',
          maskedValue: '(stored)',
        },
      ],
      custom: [],
      shadowedServices: [],
      envOnlyCount: 0,
    })
    renderSection()

    const card = await screen.findByTestId('maintenance-card')
    await user.click(within(card).getByRole('button', { name: 'Сбросить sbx' }))
    const step1 = await screen.findByTestId('reset-step-1')
    expect(
      within(step1).getByText('Будут удалены работающие песочницы: 1.'),
    ).toBeInTheDocument()
    expect(
      within(step1).getByText('Будут удалены остановленные песочницы: 2.'),
    ).toBeInTheDocument()
    expect(
      within(step1).getByText('Будет удалён сохранённый ключ: 1.'),
    ).toBeInTheDocument()
    expect(
      within(step1).getByText(
        'Настройка SSH для редакторов будет убрана (сейчас: настроен).',
      ),
    ).toBeInTheDocument()
    expect(within(step1).getByText('войти в Docker')).toBeInTheDocument()

    // Переключатель сохранения ключей меняет перечень: ключи уходят в «сохранится»
    await user.click(
      within(step1).getByRole('switch', {
        name: 'Сохранить сохранённые ключи',
      }),
    )
    expect(
      await screen.findByText(
        'Сохранённые ключи останутся — сброс их не тронет.',
      ),
    ).toBeInTheDocument()
    expect(
      within(step1).queryByText(/Будет удалён сохранённый ключ/),
    ).not.toBeInTheDocument()
  })

  it('сброс, шаг 2: слово-подтверждение без учёта регистра, подача с preserveSecrets', async () => {
    const user = userEvent.setup()
    const submitReset = vi
      .spyOn(api, 'submitReset')
      .mockResolvedValue(operation('system.reset'))
    vi.spyOn(api, 'getOperation').mockResolvedValue(
      operation('system.reset', [
        { id: 'command' },
        { id: 'verify' },
        { id: 'refresh' },
      ]),
    )
    mockBase([])
    vi.spyOn(api, 'listSecrets').mockResolvedValue(EMPTY_SECRETS)
    renderSection()

    // Неверное слово — кнопка недоступна
    const wrongConfirm = await openResetStep2(user, 'удалить')
    expect(wrongConfirm).toBeDisabled()

    // Верное слово в другом регистре и с пробелами — доступна
    const input = screen.getByTestId('reset-confirm-input')
    await user.clear(input)
    await user.type(input, '  СБРОСИТЬ ')
    const confirm = within(screen.getByRole('dialog')).getByRole('button', {
      name: 'Сбросить sbx',
    })
    expect(confirm).toBeEnabled()
    await user.click(confirm)
    await waitFor(() => {
      expect(submitReset).toHaveBeenCalledWith({ preserveSecrets: false })
    })
    expect(await screen.findByText(/sbx сброшен/)).toBeInTheDocument()
  })

  it('сброс с сохранением ключей передаёт preserveSecrets=true и ведёт на онбординг', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'submitReset').mockResolvedValue(operation('system.reset'))
    vi.spyOn(api, 'getOperation').mockResolvedValue(
      operation('system.reset', [
        { id: 'command' },
        { id: 'verify' },
        { id: 'refresh' },
      ]),
    )
    mockBase([])
    vi.spyOn(api, 'listSecrets').mockResolvedValue(EMPTY_SECRETS)
    renderSection()

    const card = await screen.findByTestId('maintenance-card')
    await user.click(within(card).getByRole('button', { name: 'Сбросить sbx' }))
    const step1 = await screen.findByTestId('reset-step-1')
    await user.click(
      within(step1).getByRole('switch', {
        name: 'Сохранить сохранённые ключи',
      }),
    )
    await user.click(screen.getByRole('button', { name: 'Продолжить' }))
    await screen.findByTestId('reset-step-2')
    const input = screen.getByTestId('reset-confirm-input')
    await user.type(input, 'сбросить')
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Сбросить sbx',
      }),
    )
    await waitFor(() => {
      expect(api.submitReset).toHaveBeenCalledWith({ preserveSecrets: true })
    })
    // Итог операции появился — затем переход на мастер первого запуска
    expect(await screen.findByText(/sbx сброшен/)).toBeInTheDocument()
    expect(
      await screen.findByTestId('onboarding-page', {}, { timeout: 3000 }),
    ).toBeInTheDocument()
  })

  it('мастер сброса: Ctrl+Enter ведёт на шаг 2 и не сбрасывает до совпадения слова', async () => {
    const user = userEvent.setup()
    const submitReset = vi
      .spyOn(api, 'submitReset')
      .mockResolvedValue(operation('system.reset'))
    vi.spyOn(api, 'getOperation').mockResolvedValue(operation('system.reset'))
    mockBase([])
    vi.spyOn(api, 'listSecrets').mockResolvedValue(EMPTY_SECRETS)
    renderSection()

    const card = await screen.findByTestId('maintenance-card')
    await user.click(within(card).getByRole('button', { name: 'Сбросить sbx' }))
    await screen.findByTestId('reset-step-1')
    screen.getByRole('dialog').focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(await screen.findByTestId('reset-step-2')).toBeInTheDocument()
    expect(submitReset).not.toHaveBeenCalled()

    screen.getByTestId('reset-confirm-input').focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(submitReset).not.toHaveBeenCalled()

    await user.type(screen.getByTestId('reset-confirm-input'), 'сбросить')
    await user.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() =>
      expect(submitReset).toHaveBeenCalledWith({ preserveSecrets: false }),
    )
  })

  it('без sbx блока нет: строка проверки объясняет ограниченный режим', async () => {
    const health = healthFixture(true)
    renderSection({ ...health, sbx: null })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByTestId('maintenance-card')).not.toBeInTheDocument()
  })
})
