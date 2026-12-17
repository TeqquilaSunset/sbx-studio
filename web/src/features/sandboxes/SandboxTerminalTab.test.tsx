// Тесты вкладки «Терминал» карточки песочницы: кнопки сеансов по агенту,
// команды для копирования, вызов открытия терминала и итог, карточка
// ошибки и пояснение демо-режима без кнопок.

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { ApiError, api } from '@/shared/api'
import type {
  SandboxInfo,
  SystemStatus,
  TerminalOpened,
} from '@/shared/api/contracts'

import { SandboxTerminalTab } from './SandboxTerminalTab'

function status(overrides: Partial<SystemStatus> = {}): SystemStatus {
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

function info(overrides: Partial<SandboxInfo> = {}): SandboxInfo {
  return {
    id: '883df483',
    createdAt: '2026-12-13T21:57:23+07:00',
    name: 'demo',
    agent: 'shell',
    kits: ['docker.io/sbx/shell@sha256:8a4da'],
    state: 'running',
    createdVersion: 'v0.56.0',
    uptime: '1h',
    image: 'sandbox-kit-assembled:f077195d569e4632',
    imageDigest: 'sha256:0b8efc4b0495e63e',
    cpus: 2,
    memory: '2g',
    workspace: 'C:/work/proj',
    additionalWorkspaces: [],
    network: 'demo',
    networkPolicy: { scope: 'sandbox' },
    proxy: {},
    detached: true,
    mcpGateway: null,
    mcpMode: 'dynamic',
    mcpServers: [],
    runtimeMounts: [],
    sessions: 0,
    daemonVersion: 'v0.56.0',
    daemonUptime: '1h',
    hostMounts: [],
    workingDir: '',
    effectiveWorkingDir: '/c/Users/User/Documents/sbx-workspaces/demo',
    ...overrides,
  }
}

function renderTab(infoOverrides: Partial<SandboxInfo> = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <SandboxTerminalTab name="demo" info={info(infoOverrides)} />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.restoreAllMocks()
})

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('SandboxTerminalTab', () => {
  it('для агента shell — две кнопки и обе команды', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    renderTab({ agent: 'shell' })

    expect(
      await screen.findByRole('button', { name: 'Открыть сеанс агента' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Открыть оболочку' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Открыть OpenCode' }),
    ).not.toBeInTheDocument()
    expect(screen.getByText('sbx run --name demo')).toBeInTheDocument()
    expect(screen.getByText('sbx exec -it demo bash')).toBeInTheDocument()
    expect(
      screen.queryByText('sbx exec -it demo -- opencode'),
    ).not.toBeInTheDocument()
    expect(
      screen.getByText(/После закрытия терминала песочница может остановиться/),
    ).toBeInTheDocument()
  })

  it('для агента opencode — три кнопки и команда OpenCode', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    renderTab({ agent: 'opencode' })

    expect(
      await screen.findByRole('button', { name: 'Открыть сеанс агента' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Открыть OpenCode' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Открыть оболочку' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText('sbx exec -it demo -- opencode'),
    ).toBeInTheDocument()
  })

  it('клик открывает сеанс агента и показывает итог', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    let resolveOpen: (value: TerminalOpened) => void = () => undefined
    const pending = new Promise<TerminalOpened>((resolve) => {
      resolveOpen = resolve
    })
    const open = vi.spyOn(api, 'openTerminal').mockReturnValue(pending)
    renderTab({ agent: 'shell' })

    const agentButton = await screen.findByRole('button', {
      name: 'Открыть сеанс агента',
    })
    await user.click(agentButton)
    expect(open).toHaveBeenCalledWith('demo', 'agent')

    // Пока запрос идёт, все кнопки выключены с подписью «Открываю…»
    await waitFor(() =>
      expect(screen.getAllByText('Открываю…')).toHaveLength(2),
    )
    for (const button of screen.getAllByRole('button', { name: 'Открываю…' })) {
      expect(button).toBeDisabled()
    }

    resolveOpen({
      sandbox: 'demo',
      session: 'agent',
      kind: 'windows_terminal',
      command: 'sbx run --name demo',
    })
    expect(
      await screen.findByText(
        'Окно терминала открыто: сеанс агента (Windows Terminal)',
      ),
    ).toBeInTheDocument()
  })

  it('ошибка API показывается карточкой, команды остаются', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'openTerminal').mockRejectedValue(
      new ApiError(503, {
        code: 'terminal.failed',
        params: { name: 'demo', session: 'shell' },
        technical: 'could not open terminal window',
        details: [],
        hints: ['terminal.hint.command'],
        output: '',
      }),
    )
    renderTab({ agent: 'shell' })

    await user.click(
      await screen.findByRole('button', { name: 'Открыть оболочку' }),
    )
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Не удалось открыть окно терминала.')
    expect(alert).toHaveTextContent(
      'Откройте терминал сами и выполните команду сеанса вручную.',
    )
    expect(screen.getByText('sbx run --name demo')).toBeInTheDocument()
    expect(screen.getByText('sbx exec -it demo bash')).toBeInTheDocument()
  })

  it('в демо-режиме — пояснение, команды и ни одной кнопки открытия', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status({ demo: true }))
    renderTab({ agent: 'shell' })

    expect(
      await screen.findByText(
        /Демо-режим: окно терминала не открывается — настоящего sbx нет/,
      ),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Открыть сеанс агента' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Открыть оболочку' }),
    ).not.toBeInTheDocument()
    expect(screen.getByText('sbx run --name demo')).toBeInTheDocument()
    expect(screen.getByText('sbx exec -it demo bash')).toBeInTheDocument()
  })
})
