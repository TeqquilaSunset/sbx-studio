// Тесты страницы входа (FR-ONB-04, T-2.1.15): без sbx и при недоступном
// демоне вместо терминала объяснение и действие; при отсутствии входа терминал
// доступен — это и есть способ войти.

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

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

function check(id: string, status: HealthCheck['status']): HealthCheck {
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
  const checks = [check('daemon', daemon), check('auth', auth)]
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

function renderLogin() {
  const history = createMemoryHistory({ initialEntries: ['/login'] })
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

describe('LoginPage — ограниченный режим (T-2.1.15)', () => {
  it('без sbx: объяснение и переход в мастер вместо терминала', async () => {
    const user = userEvent.setup()
    const session = vi.spyOn(api, 'getLoginSession').mockResolvedValue(null)
    vi.spyOn(api, 'systemStatus').mockResolvedValue(
      systemStatus({
        sbx: null,
        warning: { code: 'sbx.not_found', params: {} },
      }),
    )
    vi.spyOn(api, 'getHealth').mockResolvedValue(health('ok', 'ok'))
    const router = renderLogin()

    expect(
      await screen.findByRole('heading', { name: 'Вход в Docker' }),
    ).toBeInTheDocument()
    expect(
      await screen.findByText('sbx не найден на этой машине'),
    ).toBeInTheDocument()
    expect(session).not.toHaveBeenCalled()
    await user.click(
      screen.getByRole('button', { name: 'Открыть мастер первого запуска' }),
    )
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/onboarding')
    })
  })

  it('демон не отвечает: объяснение, «Перепроверить» и «Доктор»', async () => {
    const session = vi.spyOn(api, 'getLoginSession').mockResolvedValue(null)
    vi.spyOn(api, 'systemStatus').mockResolvedValue(systemStatus())
    vi.spyOn(api, 'getHealth').mockResolvedValue(health('fail', 'ok'))
    renderLogin()

    expect(await screen.findByText('Демон sbx не отвечает')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Перепроверить' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Открыть Доктора' }),
    ).toHaveAttribute('href', '/diagnostics')
    expect(session).not.toHaveBeenCalled()
  })

  it('нет входа в Docker: терминал входа остаётся доступен', async () => {
    const session = vi.spyOn(api, 'getLoginSession').mockResolvedValue(null)
    vi.spyOn(api, 'systemStatus').mockResolvedValue(systemStatus())
    vi.spyOn(api, 'getHealth').mockResolvedValue(health('ok', 'fail'))
    renderLogin()

    expect(await screen.findByText('Нет авторизации')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Начать вход' }),
    ).toBeInTheDocument()
    expect(session).toHaveBeenCalled()
    expect(screen.queryByText('Нет входа в Docker')).not.toBeInTheDocument()
  })
})
