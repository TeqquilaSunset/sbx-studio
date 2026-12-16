// Тесты экрана «Сеть» (SC-12/SC-13, T-2.6.7): состав разделов и показ
// режима глобальной политики из GET /api/v1/network/policy.

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api } from '@/shared/api'
import type { SystemStatus } from '@/shared/api/contracts'
import type {
  EnvironmentHealth,
  HealthCheck,
} from '@/shared/api/domains/diagnostics'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

function renderNetwork() {
  const history = createMemoryHistory({ initialEntries: ['/network'] })
  const router = createAppRouter(history)
  render(<RouterProvider router={router} />)
  return router
}

function mockEmptyPage() {
  vi.spyOn(api, 'listNetworkGroups').mockResolvedValue([])
  vi.spyOn(api, 'listImages').mockResolvedValue([])
  vi.spyOn(api, 'listSandboxes').mockResolvedValue([])
  vi.spyOn(api, 'getNetworkLog').mockResolvedValue({
    allowed: [],
    blocked: [],
    hiddenCount: 0,
  })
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

function healthCheck(id: string, status: HealthCheck['status']): HealthCheck {
  return {
    id,
    status,
    detail: { code: 'health.check.unknown', params: {} },
    problem: null,
    action: null,
    diagnoseId: null,
  }
}

function health(
  daemon: HealthCheck['status'],
  auth: HealthCheck['status'],
): EnvironmentHealth {
  const checks = [healthCheck('daemon', daemon), healthCheck('auth', auth)]
  const count = (status: HealthCheck['status']) =>
    checks.filter((item) => item.status === status).length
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
    summary: {
      ok: count('ok'),
      warn: count('warn'),
      fail: count('fail'),
      unknown: count('unknown'),
      skipped: count('skipped'),
    },
  }
}

beforeEach(() => {
  resetMockSettings()
})

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('NetworkPage — глобальная политика (T-2.6.7)', () => {
  it('показывает разделы и режим запрета по умолчанию', async () => {
    mockEmptyPage()
    vi.spyOn(api, 'getGlobalPolicy').mockResolvedValue({
      mode: 'deny-all',
      source: 'diagnose',
    })
    renderNetwork()

    expect(
      await screen.findByRole('heading', { name: 'Сеть', level: 1 }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Сетевые группы' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Правила песочницы' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Журнал отсечённых' }),
    ).toBeInTheDocument()
    expect(await screen.findByText('запрет по умолчанию')).toBeInTheDocument()
    expect(screen.getByText('Глобальная политика:')).toBeInTheDocument()
  })

  it.each([
    ['allow-all', 'разрешено всё'],
    ['balanced', 'сбалансированная'],
    ['not_initialized', 'не инициализирована'],
    ['custom-mode', 'не определён'],
  ])('режим %s отображается как «%s»', async (mode, label) => {
    mockEmptyPage()
    vi.spyOn(api, 'getGlobalPolicy').mockResolvedValue({
      mode,
      source: 'diagnose',
    })
    renderNetwork()
    expect(await screen.findByText(label)).toBeInTheDocument()
  })

  it('при недоступном ответе объясняет, что режим не определён', async () => {
    mockEmptyPage()
    vi.spyOn(api, 'getGlobalPolicy').mockRejectedValue(new Error('no health'))
    renderNetwork()
    expect(
      await screen.findByText(
        'Режим глобальной политики не определён',
        {},
        // Запрос повторяется с паузой (retry: 1 в провайдерах приложения)
        { timeout: 4_000 },
      ),
    ).toBeInTheDocument()
  })
})

describe('NetworkPage — ограниченный режим (T-2.1.15)', () => {
  it.each([
    [
      'no_sbx',
      'sbx не найден на этой машине',
      'Открыть мастер первого запуска',
      '/onboarding',
    ],
    ['daemon_down', 'Демон sbx не отвечает', 'Перепроверить', null],
    ['no_auth', 'Нет входа в Docker', 'Войти', '/login'],
  ] as const)(
    'состояние %s: объяснение и действие, сетевые группы работают',
    async (kind, title, action, target) => {
      const user = userEvent.setup()
      mockEmptyPage()
      if (kind === 'no_sbx') {
        vi.spyOn(api, 'systemStatus').mockResolvedValue(
          systemStatus({
            sbx: null,
            warning: { code: 'sbx.not_found', params: {} },
          }),
        )
        vi.spyOn(api, 'getHealth').mockResolvedValue(health('ok', 'ok'))
      } else {
        vi.spyOn(api, 'systemStatus').mockResolvedValue(systemStatus())
        vi.spyOn(api, 'getHealth').mockResolvedValue(
          health(
            kind === 'daemon_down' ? 'fail' : 'ok',
            kind === 'no_auth' ? 'fail' : 'ok',
          ),
        )
      }
      const router = renderNetwork()

      expect(
        await screen.findByRole('heading', { name: 'Сеть', level: 1 }),
      ).toBeInTheDocument()
      expect(
        await screen.findByText(title, {}, { timeout: 3000 }),
      ).toBeInTheDocument()

      // Сетевые группы — из библиотеки, остаются доступны
      expect(
        screen.getByRole('heading', { name: 'Сетевые группы' }),
      ).toBeInTheDocument()
      expect(
        await screen.findByText('Сетевых групп ещё нет'),
      ).toBeInTheDocument()

      const button = screen.getByRole('button', { name: action })
      if (kind === 'daemon_down') {
        expect(
          screen.getByRole('link', { name: 'Открыть Доктора' }),
        ).toHaveAttribute('href', '/diagnostics')
      }
      expect(
        screen.queryByText('Режим глобальной политики не определён'),
      ).not.toBeInTheDocument()
      await user.click(button)
      if (target !== null) {
        await vi.waitFor(() => {
          expect(router.state.location.pathname).toBe(target)
        })
      }
    },
  )
})
