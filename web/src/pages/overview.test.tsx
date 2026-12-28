// Тесты обзора (SC-01, T-2.1.14/17/18, FR-DASH-04, FR-DASH-05, FR-DASH-06):
// панель здоровья (норма, отклонение с действием, версия вне диапазона),
// блок «Требует внимания», таблица песочниц (состояния, ленивые порты только
// у работающих, пустое состояние), операции и «Обновить».

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { ApiError, api } from '@/shared/api'
import type {
  EnvironmentHealth,
  HealthCheck,
} from '@/shared/api/domains/diagnostics'
import type {
  PortMapping,
  SandboxInfo,
  SandboxSummary,
} from '@/shared/api/domains/sandboxes'
import type { AlertsView, SystemStatus } from '@/shared/api/contracts'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

const FREE_BYTES = 12_777_527_705 // 11,9 ГБ

function check(
  id: string,
  status: HealthCheck['status'],
  detail: HealthCheck['detail'],
  extra: Partial<HealthCheck> = {},
): HealthCheck {
  return {
    id,
    status,
    detail,
    problem: null,
    action: null,
    diagnoseId: null,
    ...extra,
  }
}

function healthFixture(
  overrides: Partial<EnvironmentHealth> = {},
): EnvironmentHealth {
  const checks = [
    check('sbx-version', 'ok', {
      code: 'health.detail.sbx_version',
      params: { version: 'v0.56.0' },
    }),
    check('daemon', 'ok', { code: 'health.detail.daemon_up' }),
    check('auth', 'ok', { code: 'health.detail.auth_ok' }),
    check('virtualization', 'ok', {
      code: 'health.detail.virtualization_ok',
    }),
    check('policy', 'ok', { code: 'health.detail.policy_ok' }),
    check('telemetry', 'ok', { code: 'health.detail.telemetry_off' }),
    check('disk', 'ok', {
      code: 'health.detail.disk_ok',
      params: { free: FREE_BYTES },
    }),
    check('approvals', 'ok', { code: 'health.detail.approvals_none' }),
  ]
  return {
    checkedAt: '2026-12-16T10:00:00.000Z',
    cached: false,
    sbx: {
      found: true,
      path: 'C:/tools/sbx.exe',
      clientVersion: 'v0.56.0',
      daemonState: 'running',
      daemonVersion: 'v0.56.0',
      verified: true,
      verifiedRange: '0.55.2-0.56.0',
    },
    checks,
    summary: { ok: 8, warn: 0, fail: 0, unknown: 0, skipped: 0 },
    ...overrides,
  }
}

function systemStatus(overrides: Partial<SystemStatus> = {}): SystemStatus {
  return {
    version: '0.1.0',
    demo: false,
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
    ...overrides,
  }
}

function alertsView(overrides: Partial<AlertsView> = {}): AlertsView {
  return {
    items: [],
    unchecked: [],
    checkedAt: '2026-12-18T12:00:00.000Z',
    ...overrides,
  }
}

function apiError(status: number, code: string, params = {}) {
  return new ApiError(status, {
    code,
    params,
    technical: 'mock failure',
    details: [],
    hints: [],
    output: '',
  })
}

function sandbox(overrides: Partial<SandboxSummary> = {}): SandboxSummary {
  return {
    name: 'dotnet10',
    id: 'sbx-1',
    agent: 'shell',
    status: 'running',
    lastUsedAt: new Date(Date.now() - 12_000).toISOString(),
    mounts: [],
    workspaces: [],
    createdAt: new Date(Date.now() - 3_600_000).toISOString(),
    detached: false,
    cpus: null,
    memory: null,
    memoryMib: null,
    ...overrides,
  }
}

function infoFixture(name: string, image = 'sandbox-kit:1'): SandboxInfo {
  return {
    id: `${name}-id`,
    createdAt: '2026-12-14T10:00:00.000Z',
    name,
    agent: 'shell',
    kits: [],
    state: 'running',
    createdVersion: 'v0.56.0',
    uptime: '1h',
    image,
    imageDigest: 'sha256:abc',
    cpus: null,
    memory: null,
    workspace: '',
    additionalWorkspaces: [],
    network: '',
    networkPolicy: {},
    proxy: {},
    detached: false,
    mcpGateway: null,
    mcpMode: null,
    mcpServers: [],
    runtimeMounts: [],
    sessions: null,
    daemonVersion: 'v0.56.0',
    daemonUptime: '1h',
    hostMounts: [],
    workingDir: '',
    effectiveWorkingDir: '',
  }
}

const PORTS: PortMapping[] = [
  {
    hostIp: '127.0.0.1',
    hostPort: 4096,
    sandboxPort: 4096,
    protocol: 'tcp4',
    inactive: false,
  },
]

function renderOverview() {
  const history = createMemoryHistory({ initialEntries: ['/'] })
  const router = createAppRouter(history)
  render(<RouterProvider router={router} />)
  return router
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  vi.restoreAllMocks()
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.accent
})

describe('OverviewPage — панель здоровья (T-2.1.14)', () => {
  it('в норме: сводная строка без демона и входа, ссылка на все проверки в «Докторе»', async () => {
    vi.spyOn(api, 'getHealth').mockResolvedValue(healthFixture())
    renderOverview()

    const summary = await screen.findByTestId('health-summary')
    expect(summary).toHaveTextContent(
      /sbx 0\.56\.0 · виртуализация есть · политика deny-all · телеметрия отключена · свободно 11,9\sГБ/,
    )
    expect(summary).not.toHaveTextContent('демон работает')
    expect(summary).not.toHaveTextContent('авторизовано')
    expect(screen.queryByTestId('health-problems')).not.toBeInTheDocument()

    expect(screen.queryByTestId('health-details')).not.toBeInTheDocument()
    expect(screen.queryByText('Все проверки')).not.toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Все проверки — в «Докторе»' }),
    ).toHaveAttribute('href', '/diagnostics')
  })

  it('отклонения показываются строками с действием и ведут по маршруту', async () => {
    const user = userEvent.setup()
    const health = healthFixture()
    health.checks = health.checks.map((item) => {
      if (item.id === 'approvals') {
        return check(
          'approvals',
          'warn',
          { code: 'health.detail.approvals_pending', params: { count: 1 } },
          {
            problem: {
              code: 'health.problem.approvals',
              params: { count: 1 },
            },
            action: { code: 'health.action.open_approvals', params: {} },
          },
        )
      }
      if (item.id === 'daemon') {
        return check(
          'daemon',
          'fail',
          { code: 'health.detail.daemon_down' },
          {
            problem: {
              code: 'health.problem.daemon_down',
              params: { state: 'stopped' },
            },
            action: { code: 'health.action.start_daemon', params: {} },
          },
        )
      }
      return item
    })
    health.summary = { ok: 6, warn: 1, fail: 1, unknown: 0, skipped: 0 }
    vi.spyOn(api, 'getHealth').mockResolvedValue(health)
    const router = renderOverview()

    const problems = await screen.findByTestId('health-problems')
    expect(within(problems).getAllByRole('listitem')).toHaveLength(2)
    const approvals = problems.querySelector<HTMLElement>(
      '[data-check-id="approvals"]',
    )
    if (!approvals) throw new Error('no approvals row')
    expect(
      within(approvals).getByText('Ожидают решения: 1'),
    ).toBeInTheDocument()
    expect(within(approvals).queryByText('ожидают: 1')).not.toBeInTheDocument()
    await user.click(within(approvals).getByRole('button', { name: 'Открыть' }))
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/network')
    })
  })

  it('версия вне проверенного диапазона: предупреждение и перечень скрытых функций', async () => {
    const user = userEvent.setup()
    const health = healthFixture()
    health.sbx = {
      ...health.sbx!,
      clientVersion: 'v0.1.0',
      verified: false,
      verifiedRange: '0.55.2-0.56.0',
    }
    health.checks = health.checks.map((item) =>
      item.id === 'sbx-version'
        ? {
            ...item,
            status: 'warn',
            detail: {
              code: 'health.detail.sbx_version',
              params: { version: 'v0.1.0' },
            },
            problem: {
              code: 'health.problem.sbx_version',
              params: { version: 'v0.1.0', range: '0.55.2-0.56.0' },
            },
            action: {
              code: 'health.action.open_onboarding',
              params: {},
            },
          }
        : item,
    )
    vi.spyOn(api, 'getHealth').mockResolvedValue(health)
    renderOverview()

    expect(
      await screen.findByText(/Версия sbx v0\.1\.0 вне проверенного диапазона/),
    ).toBeInTheDocument()
    await user.click(screen.getByTestId('hidden-features-link'))
    const list = await screen.findByTestId('hidden-features-list')
    expect(within(list).getByText('сборка китов v3')).toBeInTheDocument()
    // Импорт таров доступен всегда — в скрытых его нет (T-3.13.68)
    expect(within(list).queryByText('импорт таров')).not.toBeInTheDocument()
  })

  it('ошибка окружения — карточка с повтором', async () => {
    vi.spyOn(api, 'getHealth').mockRejectedValue(
      new Error('health endpoint is down'),
    )
    renderOverview()
    expect(
      await screen.findByText(
        'Не удалось прочитать состояние окружения',
        {},
        { timeout: 3000 },
      ),
    ).toBeInTheDocument()
    const panel = screen.getByRole('region', { name: 'Окружение' })
    expect(within(panel).getByRole('alert')).toBeInTheDocument()
    expect(
      within(panel).getByRole('button', { name: 'Повторить' }),
    ).toBeInTheDocument()
  })

  it('без sbx: панель здоровья показывает объяснение и ведёт в мастер первого запуска', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getHealth').mockResolvedValue(healthFixture({ sbx: null }))
    const router = renderOverview()

    const panel = await screen.findByRole('region', { name: 'Окружение' })
    expect(
      await within(panel).findByText('sbx не найден на этой машине'),
    ).toBeInTheDocument()
    await user.click(
      within(panel).getByRole('button', {
        name: 'Открыть мастер первого запуска',
      }),
    )
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/onboarding')
    })
  })
})

describe('OverviewPage — песочницы (T-2.1.17)', () => {
  it('состояния, «системная», порты и образ только для работающей', async () => {
    vi.spyOn(api, 'getHealth').mockResolvedValue(healthFixture())
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([
      sandbox({ name: 'dotnet10', status: 'running' }),
      sandbox({
        name: 'sbx-kit-builder',
        agent: 'sbx-kit-builder',
        status: 'stopped',
        lastUsedAt: '',
        createdAt: new Date(Date.now() - 3_600_000).toISOString(),
      }),
    ])
    const inspectSpy = vi
      .spyOn(api, 'getSandbox')
      .mockResolvedValue(infoFixture('dotnet10', 'sandbox-kit-assembled:abc'))
    const portsSpy = vi.spyOn(api, 'listSandboxPorts').mockResolvedValue(PORTS)
    renderOverview()

    expect(
      await screen.findByRole('heading', { name: 'Песочницы (2)' }),
    ).toBeInTheDocument()
    const table = await screen.findByTestId('sandboxes-table')
    expect(within(table).getByText('работает')).toBeInTheDocument()
    expect(within(table).getByText('остановлена')).toBeInTheDocument()
    expect(within(table).getByText('системная')).toBeInTheDocument()
    expect(await within(table).findByText('4096→4096')).toBeInTheDocument()
    expect(
      await within(table).findByText('sandbox-kit-assembled:abc'),
    ).toBeInTheDocument()
    expect(within(table).getAllByText(/назад/).length).toBeGreaterThan(0)

    await waitFor(() => {
      expect(inspectSpy).toHaveBeenCalledTimes(1)
      expect(portsSpy).toHaveBeenCalledTimes(1)
    })
    expect(inspectSpy).toHaveBeenCalledWith('dotnet10')
    expect(portsSpy).toHaveBeenCalledWith('dotnet10')
    const stoppedRow = table.querySelector<HTMLElement>(
      '[data-sandbox-name="sbx-kit-builder"]',
    )
    if (!stoppedRow) throw new Error('no stopped row')
    expect(stoppedRow).toHaveTextContent('—')
    expect(stoppedRow.querySelector('.sbx-skeleton')).toBeNull()
  })

  it('пустое состояние ведёт на /sandboxes', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getHealth').mockResolvedValue(healthFixture())
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([])
    const router = renderOverview()

    expect(await screen.findByText('Песочниц пока нет')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Открыть песочницы' }))
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/sandboxes')
    })
  })

  it('не больше трёх одновременных запросов клеток; остальные ждут скелетом', async () => {
    vi.spyOn(api, 'getHealth').mockResolvedValue(healthFixture())
    const list = Array.from({ length: 5 }, (_, index) =>
      sandbox({ name: `sbx-${index}`, status: 'running' }),
    )
    vi.spyOn(api, 'listSandboxes').mockResolvedValue(list)
    let active = 0
    let maxActive = 0
    let calls = 0
    const resolvers: Array<() => void> = []
    const deferred = <T,>(value: () => T) =>
      new Promise<T>((resolve) => {
        calls += 1
        active += 1
        maxActive = Math.max(maxActive, active)
        resolvers.push(() => {
          active -= 1
          resolve(value())
        })
      })
    vi.spyOn(api, 'getSandbox').mockImplementation((name) =>
      deferred(() => infoFixture(name)),
    )
    vi.spyOn(api, 'listSandboxPorts').mockImplementation(() =>
      deferred(() => PORTS),
    )
    renderOverview()

    await screen.findByRole('heading', { name: 'Песочницы (5)' })
    await waitFor(() => expect(resolvers.length).toBe(3))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(resolvers.length).toBe(3)
    expect(maxActive).toBe(3)
    expect(document.querySelectorAll('.sbx-skeleton').length).toBeGreaterThan(0)

    for (
      let step = 0;
      step < 30 && (calls < 10 || resolvers.length > 0);
      step += 1
    ) {
      resolvers.shift()?.()
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    expect(calls).toBe(10)
    expect(maxActive).toBeLessThanOrEqual(3)
  })
  it.each([
    [
      'no_sbx',
      'sbx не найден на этой машине',
      'Открыть мастер первого запуска',
    ],
    ['daemon_down', 'Демон sbx не отвечает', 'Перепроверить'],
    ['no_auth', 'Нет входа в Docker', 'Войти'],
  ] as const)(
    'ограниченное окружение %s: объяснение и действие вместо ошибки 503',
    async (kind, title, action) => {
      const user = userEvent.setup()
      if (kind === 'no_sbx') {
        vi.spyOn(api, 'systemStatus').mockResolvedValue(
          systemStatus({
            sbx: null,
            warning: { code: 'sbx.not_found', params: {} },
          }),
        )
        vi.spyOn(api, 'getHealth').mockResolvedValue(
          healthFixture({ sbx: null }),
        )
        vi.spyOn(api, 'listSandboxes').mockRejectedValue(
          apiError(503, 'system.no_sbx'),
        )
      } else {
        const health = healthFixture()
        health.checks = health.checks.map((item) => {
          if (kind === 'daemon_down' && item.id === 'daemon') {
            return check(
              'daemon',
              'fail',
              { code: 'health.detail.daemon_down' },
              {
                problem: {
                  code: 'health.problem.daemon_down',
                  params: { state: 'stopped' },
                },
              },
            )
          }
          if (kind === 'no_auth' && item.id === 'auth') {
            return check(
              'auth',
              'fail',
              { code: 'health.detail.auth_required' },
              {
                problem: { code: 'health.problem.auth_required', params: {} },
              },
            )
          }
          return item
        })
        vi.spyOn(api, 'systemStatus').mockResolvedValue(systemStatus())
        vi.spyOn(api, 'getHealth').mockResolvedValue(health)
        vi.spyOn(api, 'listSandboxes').mockRejectedValue(
          apiError(503, 'sbx.command_failed', { exitCode: 1 }),
        )
      }
      const router = renderOverview()

      const section = await screen.findByRole('region', {
        name: 'Песочницы',
      })
      expect(await within(section).findByText(title)).toBeInTheDocument()
      const button = within(section).getByRole('button', { name: action })
      expect(button).toBeInTheDocument()
      expect(
        within(section).queryByText('system.no_sbx'),
      ).not.toBeInTheDocument()
      if (kind === 'daemon_down') {
        expect(
          within(section).getByRole('link', { name: 'Открыть Доктора' }),
        ).toHaveAttribute('href', '/diagnostics')
      }
      await user.click(button)
      await waitFor(() => {
        expect(router.state.location.pathname).toBe(
          kind === 'no_sbx'
            ? '/onboarding'
            : kind === 'no_auth'
              ? '/login'
              : '/',
        )
      })
    },
  )

  it('при исправном окружении ошибка 503 sbx.command_failed показывается как раньше', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(systemStatus())
    vi.spyOn(api, 'getHealth').mockResolvedValue(healthFixture())
    vi.spyOn(api, 'listSandboxes').mockRejectedValue(
      apiError(503, 'sbx.command_failed', { exitCode: 1 }),
    )
    renderOverview()

    const section = await screen.findByRole('region', { name: 'Песочницы' })
    expect(
      await within(section).findByText(
        'Не удалось прочитать список песочниц',
        {},
        { timeout: 3000 },
      ),
    ).toBeInTheDocument()
    expect(
      within(section).getByText('sbx завершился с ошибкой (код 1)'),
    ).toBeInTheDocument()
    expect(
      within(section).queryByText('Демон sbx не отвечает'),
    ).not.toBeInTheDocument()
  })
})

describe('OverviewPage — операции и обновление (T-2.1.18)', () => {
  it('клик по операции открывает журнал операции', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getHealth').mockResolvedValue(healthFixture())
    const router = renderOverview()

    await screen.findByRole('heading', { name: 'Последние операции' })
    const openButtons = await screen.findAllByRole('button', {
      name: 'Открыть журнал операции Предпросмотр рендера nginx-base:1.0',
    })
    await user.click(openButtons[0] ?? document.body)
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/operations/img-nginx-build')
    })
    expect(
      await screen.findByRole('region', { name: 'Журнал операции' }),
    ).toBeInTheDocument()
  })

  it('пустое состояние «Последних операций» ведёт в журнал операций', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getHealth').mockResolvedValue(healthFixture())
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([])
    vi.spyOn(api, 'listOperations').mockResolvedValue([])
    const router = renderOverview()

    const heading = await screen.findByRole('heading', {
      name: 'Последние операции',
    })
    const section = heading.closest('section') as HTMLElement
    expect(
      await within(section).findByText('Операций пока нет'),
    ).toBeInTheDocument()
    await user.click(
      within(section).getByRole('button', { name: 'Все операции' }),
    )
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/operations')
    })
  })

  it('«Обновить» перечитывает окружение GET/health, оповещения, песочницы и операции без сетевой пробы', async () => {
    const user = userEvent.setup()
    const healthSpy = vi
      .spyOn(api, 'getHealth')
      .mockResolvedValue(healthFixture())
    const alertsSpy = vi.spyOn(api, 'alerts').mockResolvedValue(alertsView())
    const sandboxesSpy = vi.spyOn(api, 'listSandboxes')
    const operationsSpy = vi.spyOn(api, 'listOperations')
    const refreshHealthSpy = vi.spyOn(api, 'refreshHealth')
    renderOverview()

    await screen.findByTestId('health-summary')
    await screen.findByTestId('sandboxes-table')
    const healthBefore = healthSpy.mock.calls.length
    const alertsBefore = alertsSpy.mock.calls.length
    const sandboxesBefore = sandboxesSpy.mock.calls.length
    const operationsBefore = operationsSpy.mock.calls.length

    await user.click(screen.getByRole('button', { name: 'Обновить' }))
    await waitFor(() => {
      expect(healthSpy.mock.calls.length).toBeGreaterThan(healthBefore)
      expect(alertsSpy.mock.calls.length).toBeGreaterThan(alertsBefore)
      expect(sandboxesSpy.mock.calls.length).toBeGreaterThan(sandboxesBefore)
      expect(operationsSpy.mock.calls.length).toBeGreaterThan(operationsBefore)
    })
    expect(refreshHealthSpy).not.toHaveBeenCalled()
  })

  it('кнопка «Обновить» доступна с клавиатуры', async () => {
    vi.spyOn(api, 'getHealth').mockResolvedValue(healthFixture())
    renderOverview()
    await screen.findByRole('heading', { name: 'Обзор' })
    const refresh = screen.getByRole('button', { name: 'Обновить' })
    refresh.focus()
    expect(refresh).toHaveFocus()
  })

  it('медленная загрузка операций показывает текст о долгом разделе, а не заголовок', async () => {
    vi.spyOn(api, 'getHealth').mockResolvedValue(healthFixture())
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([])
    vi.spyOn(api, 'listOperations').mockReturnValue(new Promise(() => {}))
    renderOverview()

    expect(
      await screen.findByText(
        'Раздел загружается дольше обычного…',
        {},
        { timeout: 3_500 },
      ),
    ).toBeInTheDocument()
  }, 8_000)
})

describe('OverviewPage — оповещения (FR-DASH-04, T-3.6.13)', () => {
  it('блок «Требует внимания» показывается при оповещениях и ведёт на исправление', async () => {
    vi.spyOn(api, 'getHealth').mockResolvedValue(healthFixture())
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([])
    vi.spyOn(api, 'listOperations').mockResolvedValue([])
    vi.spyOn(api, 'alerts').mockResolvedValue(
      alertsView({
        items: [
          {
            kind: 'provider_key_missing',
            severity: 'warn',
            message: {
              code: 'alert.provider_key_missing',
              params: {
                provider: 'demo-cloud',
                env: 'DEMO_CLOUD_API_KEY',
              },
            },
            action: {
              code: 'alert.action.add_key',
              params: { env: 'DEMO_CLOUD_API_KEY' },
            },
          },
        ],
      }),
    )
    renderOverview()

    const block = await screen.findByTestId('overview-alerts')
    expect(
      within(block).getByRole('heading', { name: 'Требует внимания (1)' }),
    ).toBeInTheDocument()
    expect(
      within(block).getByText(
        'Провайдер «demo-cloud»: нет ключа (DEMO_CLOUD_API_KEY)',
      ),
    ).toBeInTheDocument()
    const link = within(block).getByRole('link', { name: 'Добавить ключ' })
    expect(link).toHaveAttribute(
      'href',
      '/environment/keys?env=DEMO_CLOUD_API_KEY',
    )
  })

  it('упрощённый режим: скрытые строки окружения и оповещений — со счётчиками и переходом в полный интерфейс', async () => {
    const user = userEvent.setup()
    await api.patchSettings({ simpleInterface: true })
    const patch = vi.spyOn(api, 'patchSettings')
    const health = healthFixture()
    health.checks = health.checks.map((item) =>
      item.id === 'approvals'
        ? check(
            'approvals',
            'warn',
            { code: 'health.detail.approvals_pending', params: { count: 2 } },
            {
              problem: {
                code: 'health.problem.approvals',
                params: { count: 2 },
              },
              action: { code: 'health.action.open_approvals', params: {} },
            },
          )
        : item,
    )
    vi.spyOn(api, 'getHealth').mockResolvedValue(health)
    vi.spyOn(api, 'alerts').mockResolvedValue(
      alertsView({
        items: [
          {
            kind: 'provider_key_missing',
            severity: 'warn',
            message: {
              code: 'alert.provider_key_missing',
              params: { provider: 'demo-cloud', env: 'DEMO_CLOUD_API_KEY' },
            },
            action: {
              code: 'alert.action.add_key',
              params: { env: 'DEMO_CLOUD_API_KEY' },
            },
          },
          {
            kind: 'build_sandbox_left',
            severity: 'warn',
            message: {
              code: 'alert.build_sandbox_left',
              params: { names: 'sbx-kit-a', count: 1 },
            },
            action: {
              code: 'alert.action.open_sandboxes',
              params: {},
            },
          },
        ],
      }),
    )
    renderOverview()

    const healthHidden = await screen.findByTestId('health-hidden-in-simple')
    expect(healthHidden).toHaveTextContent('Ещё в скрытых разделах: 1 проблема')
    const summary = await screen.findByTestId('health-summary')
    expect(summary).not.toHaveTextContent('политика')
    expect(summary).not.toHaveTextContent('телеметрия')
    expect(screen.queryByText('Ожидают решения: 2')).not.toBeInTheDocument()

    const alerts = await screen.findByTestId('overview-alerts')
    expect(
      await within(alerts).findByTestId('alerts-hidden-in-simple'),
    ).toHaveTextContent('Ещё в скрытых разделах: 1 оповещение')
    expect(
      within(alerts).getByRole('heading', { name: 'Требует внимания (1)' }),
    ).toBeInTheDocument()

    await user.click(
      within(healthHidden).getByRole('button', {
        name: 'Перейти в полный интерфейс',
      }),
    )
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith({ simpleInterface: false }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('health-summary')).toHaveTextContent(
        'политика deny-all',
      ),
    )
    expect(await screen.findByText('Ожидают решения: 2')).toBeInTheDocument()
    expect(
      screen.queryByTestId('health-hidden-in-simple'),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByTestId('alerts-hidden-in-simple'),
    ).not.toBeInTheDocument()
  })
})
