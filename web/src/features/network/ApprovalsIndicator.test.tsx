// Тесты индикатора входящих разрешений в верхней строке (6.3, T-3.2.1,
// FR-NET-08): со счётчиком запросов, без запросов не показывается,
// в ограниченном режиме не собирает ошибки, клик ведёт на /network.

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api } from '@/shared/api'
import type { ApprovalView, SystemStatus } from '@/shared/api/contracts'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

const VIEW: ApprovalView = {
  id: 'network:demo-1',
  sandbox: 'demo-tls',
  title: 'api.example.com:443',
  detail: 'no rule',
  options: [
    { id: 'allow', label: 'Allow' },
    { id: 'dismiss', label: 'Dismiss' },
  ],
}

function renderShell(path = '/') {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = createAppRouter(history)
  render(<RouterProvider router={router} />)
  return router
}

function mockPage(approvals: ApprovalView[], options: { demo?: boolean } = {}) {
  vi.spyOn(api, 'listNetworkGroups').mockResolvedValue([])
  vi.spyOn(api, 'listImages').mockResolvedValue([])
  vi.spyOn(api, 'listSandboxes').mockResolvedValue([])
  vi.spyOn(api, 'getNetworkLog').mockResolvedValue({
    allowed: [],
    blocked: [],
    hiddenCount: 0,
  })
  vi.spyOn(api, 'listApprovals').mockResolvedValue(
    approvals.map((item) => ({ ...item })),
  )
  vi.spyOn(api, 'systemStatus').mockResolvedValue({
    demo: options.demo ?? false,
  } as SystemStatus)
}

beforeEach(() => {
  resetMockSettings()
})

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('ApprovalsIndicator — индикатор в верхней строке (6.3)', () => {
  it('с ожидающими запросами показывает счётчик и клик ведёт на /network', async () => {
    const user = userEvent.setup()
    mockPage([VIEW, { ...VIEW, id: 'network:demo-2' }])
    const router = renderShell('/')

    const indicator = await screen.findByRole('button', {
      name: 'Ожидает разрешения: 2 — открыть раздел сети',
    })
    expect(indicator).toBeInTheDocument()
    expect(screen.getByText('2')).toBeInTheDocument()

    await user.click(indicator)
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe('/network')
    })
  })

  it('без запросов индикатора нет', async () => {
    mockPage([])
    renderShell('/')

    // Каркас отрисован (верхняя строка на месте), а индикатора нет
    await screen.findByTestId('operations-toggle')
    expect(
      screen.queryByRole('button', { name: /Ожидает разрешения/ }),
    ).not.toBeInTheDocument()
  })

  it('в ограниченном режиме индикатора нет и список не запрашивается', async () => {
    const listSpy = vi.spyOn(api, 'listApprovals')
    mockPage([VIEW])
    vi.spyOn(api, 'systemStatus').mockResolvedValue({
      demo: false,
      sbx: null,
      warning: { code: 'sbx.not_found', params: {} },
    } as SystemStatus)
    renderShell('/')

    await screen.findByText('sbx не найден на этой машине')
    expect(
      screen.queryByRole('button', { name: /Ожидает разрешения/ }),
    ).not.toBeInTheDocument()
    // Запрос списка выключен: фоновых 503 нет
    expect(listSpy).not.toHaveBeenCalled()
  })
})
