// Тесты вкладки «Журнал» (FR-SBX-06): хвост журнала сервера агента для
// работающей песочницы, пустой журнал, остановленная песочница без запроса
// и фильтр строк журнала демона по имени или идентификатору песочницы.

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { ApiError, api } from '@/shared/api'
import type {
  AgentLog,
  DaemonLogTail,
  SandboxInfo,
} from '@/shared/api/contracts'

import { SandboxJournalTab } from './SandboxJournalTab'

function info(overrides: Partial<SandboxInfo> = {}): SandboxInfo {
  return {
    id: '883df483-cba0-42fd-8b11-867d7eb80521',
    createdAt: '2026-12-13T21:57:23+07:00',
    name: 'dotnet10',
    agent: 'opencode',
    kits: [],
    state: 'running',
    createdVersion: 'v0.56.0',
    uptime: '2h',
    image: 'sandbox-kit-assembled:f077195d569e4632',
    imageDigest: '',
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
    daemonVersion: '',
    daemonUptime: null,
    hostMounts: [],
    workingDir: '',
    effectiveWorkingDir: '',
    ...overrides,
  }
}

function tail(lines: DaemonLogTail['lines']): DaemonLogTail {
  return { lines, firstLine: lines[0]?.n ?? 1, truncated: false }
}

function renderTab(infoOverrides: Partial<SandboxInfo> = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <SandboxJournalTab name="dotnet10" info={info(infoOverrides)} />
    </QueryClientProvider>,
  )
}

const AGENT_PATH = '/home/agent/.local/share/opencode/log/opencode.log'

beforeEach(() => {
  vi.spyOn(api, 'getDaemonLogTail').mockResolvedValue(tail([]))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('SandboxJournalTab (FR-SBX-06)', () => {
  it('показывает строки журнала агента, путь, счётчик и обновляет хвост', async () => {
    const user = userEvent.setup()
    const readAgentLog = vi.spyOn(api, 'readAgentLog').mockResolvedValue({
      sandbox: 'dotnet10',
      path: AGENT_PATH,
      exists: true,
      lines: [
        '2026-12-17 10:12:01 INFO service listening on http://0.0.0.0:4096',
        '2026-12-17 10:12:04 INFO server ready',
      ],
    } satisfies AgentLog)

    renderTab()

    expect(await screen.findByText(/service listening/)).toBeInTheDocument()
    expect(screen.getByText(/server ready/)).toBeInTheDocument()
    expect(screen.getByText(`Файл: ${AGENT_PATH}`)).toBeInTheDocument()
    expect(screen.getByText('Строк: 2')).toBeInTheDocument()
    expect(readAgentLog).toHaveBeenCalledWith('dotnet10', 200)

    await user.click(screen.getByRole('button', { name: 'Обновить' }))
    await waitFor(() => expect(readAgentLog).toHaveBeenCalledTimes(2))
  })

  it('при exists: false поясняет, что журнала ещё нет', async () => {
    vi.spyOn(api, 'readAgentLog').mockResolvedValue({
      sandbox: 'dotnet10',
      path: AGENT_PATH,
      exists: false,
      lines: [],
    } satisfies AgentLog)

    renderTab()

    expect(
      await screen.findByText('Журнала ещё нет: сервер агента не запускался.'),
    ).toBeInTheDocument()
  })

  it('для остановленной песочницы поясняет и не запрашивает журнал агента', async () => {
    const readAgentLog = vi.spyOn(api, 'readAgentLog').mockResolvedValue({
      sandbox: 'dotnet10',
      path: AGENT_PATH,
      exists: true,
      lines: ['never shown'],
    } satisfies AgentLog)

    renderTab({ state: 'stopped' })

    expect(
      await screen.findByText(
        'Песочница остановлена — журнал внутри неё недоступен.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Хвост журнала сервера OpenCode внутри песочницы — последние 200 строк.',
      ),
    ).toBeInTheDocument()
    expect(readAgentLog).not.toHaveBeenCalled()
  })

  it('в журнале демона оставляет только строки об этой песочнице', async () => {
    vi.spyOn(api, 'getDaemonLogTail').mockResolvedValue(
      tail([
        { n: 1, text: 'starting sandbox dotnet10: ok' },
        { n: 2, text: 'starting sandbox other-sandbox: ok' },
        {
          n: 3,
          text: 'inspect 883df483-cba0-42fd-8b11-867d7eb80521: stopped',
        },
        { n: 4, text: 'daemon heartbeat' },
      ]),
    )

    renderTab({ state: 'stopped' })

    expect(
      await screen.findByText(/starting sandbox dotnet10: ok/),
    ).toBeInTheDocument()
    expect(screen.getByText(/inspect 883df483/)).toBeInTheDocument()
    expect(screen.queryByText(/other-sandbox/)).not.toBeInTheDocument()
    expect(screen.queryByText(/daemon heartbeat/)).not.toBeInTheDocument()
    expect(
      screen.queryByText('В журнале демона нет строк об этой песочнице.'),
    ).not.toBeInTheDocument()
  })

  it('ошибка журнала демона показывается карточкой ошибки с повтором', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'readAgentLog').mockResolvedValue({
      sandbox: 'dotnet10',
      path: AGENT_PATH,
      exists: false,
      lines: [],
    })
    const daemon = vi
      .spyOn(api, 'getDaemonLogTail')
      .mockRejectedValueOnce(
        new ApiError(503, {
          code: 'system.no_sbx',
          params: {},
          technical: 'no sbx',
          details: [],
          hints: [],
          output: '',
        }),
      )
      .mockResolvedValueOnce(
        tail([{ n: 1, text: 'starting sandbox dotnet10: ok' }]),
      )
    renderTab()

    expect(
      await screen.findByText('Не удалось прочитать журнал демона'),
    ).toBeInTheDocument()
    expect(
      screen.queryByText('В журнале демона нет строк об этой песочнице.'),
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(
      await screen.findByText(/starting sandbox dotnet10: ok/),
    ).toBeInTheDocument()
    expect(daemon).toHaveBeenCalledTimes(2)
  })
})
