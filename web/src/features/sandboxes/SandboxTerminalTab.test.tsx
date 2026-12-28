// Тесты вкладки «Терминал» карточки песочницы (T-3.3.3, T-3.3.4): кнопки
// сеансов по агенту и команды для копирования; открытие сеанса, строка
// сеанса, терминал (xterm подменён), завершение и повторное открытие;
// ошибки карточкой; внешнее окно; демо-режим с активными кнопками;
// подключение к существующему сеансу из списка.

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { ApiError, api } from '@/shared/api'
import type {
  PtyAttachment,
  PtyAttachmentHandlers,
  PtySessionView,
  SandboxInfo,
  SystemStatus,
  TerminalOpened,
} from '@/shared/api/contracts'

const xtermMock = vi.hoisted(() => {
  class FitAddon {
    activate() {}
    dispose() {}
    fit() {}
  }

  class Terminal {
    static instances: Terminal[] = []

    rows = 24
    cols = 80
    textarea: HTMLTextAreaElement | undefined = undefined
    writes: string[] = []
    resets = 0
    disposed = false
    dataHandlers: Array<(data: string) => void> = []

    constructor() {
      Terminal.instances.push(this)
    }

    loadAddon() {}
    open(host: HTMLElement) {
      this.textarea = document.createElement('textarea')
      host.appendChild(this.textarea)
    }
    onData(handler: (data: string) => void) {
      this.dataHandlers.push(handler)
      return { dispose: () => {} }
    }
    attachCustomKeyEventHandler() {}
    write(data: string) {
      this.writes.push(data)
    }
    reset() {
      this.resets += 1
    }
    dispose() {
      this.disposed = true
    }
    getSelection() {
      return ''
    }
    clearSelection() {}
    emitData(data: string) {
      for (const handler of this.dataHandlers) handler(data)
    }
  }

  return { Terminal, FitAddon }
})

vi.mock('@xterm/xterm', () => ({ Terminal: xtermMock.Terminal }))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: xtermMock.FitAddon }))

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

function ptyView(
  sandbox: string,
  id: string,
  overrides: Partial<PtySessionView> = {},
): PtySessionView {
  return {
    id,
    sandbox,
    session: 'shell',
    state: 'running',
    exitCode: null,
    rows: 30,
    cols: 100,
    command: `sbx exec -it ${sandbox} bash`,
    demo: false,
    ...overrides,
  }
}

function fakeAttachment(): PtyAttachment {
  return {
    sendInput: vi.fn(),
    resize: vi.fn(),
    close: vi.fn(),
  } as unknown as PtyAttachment
}

function renderTab(infoOverrides: Partial<SandboxInfo> = {}, name = 'demo') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <SandboxTerminalTab name={name} info={info({ name, ...infoOverrides })} />
    </QueryClientProvider>,
  )
}

type FakeTerminal = (typeof xtermMock.Terminal.instances)[number]

/** Ждём появления терминала и приглашения демо-оболочки в term.write */
async function waitForPrompt(): Promise<FakeTerminal> {
  const region = await screen.findByTestId('sandbox-terminal')
  expect(region).toBeInTheDocument()
  await waitFor(() => {
    const term = xtermMock.Terminal.instances[0]
    expect(term?.writes.join('')).toContain('bash-5.2$ ')
  })
  const term = xtermMock.Terminal.instances[0]
  if (!term) throw new Error('терминал не создан')
  return term
}

beforeEach(() => {
  xtermMock.Terminal.instances = []
})

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('SandboxTerminalTab', () => {
  it('для агента shell — одна кнопка «Открыть оболочку» и одна команда', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    renderTab({ agent: 'shell' })

    expect(
      await screen.findByRole('button', { name: 'Открыть оболочку' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Открыть сеанс агента' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Открыть OpenCode' }),
    ).not.toBeInTheDocument()
    expect(screen.queryByText('sbx run --name demo')).not.toBeInTheDocument()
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

  it('клик открывает сеанс оболочки, показывает строку сеанса и терминал, затем завершает', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    const open = vi.spyOn(api, 'openSession')
    const close = vi.spyOn(api, 'closeSession')
    renderTab({ agent: 'shell' }, 'demo-open')

    await user.click(
      await screen.findByRole('button', { name: 'Открыть оболочку' }),
    )
    expect(open).toHaveBeenCalledWith('demo-open', {
      session: 'shell',
      rows: 30,
      cols: 100,
    })

    const row = await screen.findByTestId('sandbox-terminal-session')
    expect(within(row).getByText('оболочка')).toBeInTheDocument()
    expect(within(row).getByText('работает')).toBeInTheDocument()
    expect(
      within(row).getByRole('button', { name: 'Завершить сеанс' }),
    ).toBeInTheDocument()
    expect(
      within(row).getByRole('button', { name: 'Внешнее окно' }),
    ).toBeInTheDocument()

    const term = await waitForPrompt()
    act(() => {
      term.emitData('ls\r')
    })
    await waitFor(() => {
      expect(term.writes.join('')).toContain('app  data  README.md')
    })

    await user.click(
      within(row).getByRole('button', { name: 'Завершить сеанс' }),
    )
    expect(close).toHaveBeenCalledWith(expect.stringMatching(/^pty-/))
    await waitFor(() => {
      expect(
        screen.queryByTestId('sandbox-terminal-session'),
      ).not.toBeInTheDocument()
    })
  })

  it('пока запрос открытия идёт, кнопки выключены с подписью «Открываю…»', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    let resolveOpen: (value: PtySessionView) => void = () => undefined
    const pending = new Promise<PtySessionView>((resolve) => {
      resolveOpen = resolve
    })
    vi.spyOn(api, 'openSession').mockReturnValue(pending)
    vi.spyOn(api, 'attach').mockReturnValue(fakeAttachment())
    renderTab({ agent: 'shell' }, 'demo-pending')

    await user.click(
      await screen.findByRole('button', { name: 'Открыть оболочку' }),
    )
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Открываю…' })).toHaveLength(
        1,
      ),
    )
    for (const button of screen.getAllByRole('button', { name: 'Открываю…' })) {
      expect(button).toBeDisabled()
    }

    resolveOpen(ptyView('demo-pending', 'pty-pending', { session: 'shell' }))
    const row = await screen.findByTestId('sandbox-terminal-session')
    expect(within(row).getByText('оболочка')).toBeInTheDocument()
    expect(within(row).getByText('работает')).toBeInTheDocument()
    expect(await screen.findByText('Подключаюсь…')).toBeInTheDocument()
  })

  it('ошибка открытия показывается карточкой, команды остаются', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'openSession').mockRejectedValue(
      new ApiError(503, {
        code: 'pty.start_failed',
        params: { reason: 'shell exited' },
        technical: 'could not start the pseudo-terminal',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderTab({ agent: 'shell' }, 'demo-error')

    await user.click(
      await screen.findByRole('button', { name: 'Открыть оболочку' }),
    )
    expect(
      await screen.findByText('Не удалось открыть сеанс терминала'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Откройте внешнее окно или выполните команду сами:'),
    ).toBeInTheDocument()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(
      'Не удалось запустить процесс в псевдотерминале (shell exited)',
    )
    expect(screen.queryByTestId('sandbox-terminal-session')).toBeNull()
    expect(
      screen.queryByText('sbx run --name demo-error'),
    ).not.toBeInTheDocument()
    expect(screen.getByText('sbx exec -it demo-error bash')).toBeInTheDocument()
  })

  it('в демо-режиме кнопки активны, сеанс идёт через демо-источник, внешнее окно скрыто', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status({ demo: true }))
    renderTab({ agent: 'shell' }, 'demo-demo')

    expect(
      await screen.findByText(/Демо-режим: сеанс терминала имитируется/),
    ).toBeInTheDocument()
    const shellButton = await screen.findByRole('button', {
      name: 'Открыть оболочку',
    })
    expect(shellButton).toBeEnabled()
    expect(
      screen.queryByRole('button', { name: 'Открыть сеанс агента' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText('sbx run --name demo-demo'),
    ).not.toBeInTheDocument()
    expect(screen.getByText('sbx exec -it demo-demo bash')).toBeInTheDocument()

    await user.click(shellButton)
    const row = await screen.findByTestId('sandbox-terminal-session')
    expect(within(row).getByText('оболочка')).toBeInTheDocument()
    expect(within(row).getByText('работает')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Демо-сеанс: команды help, ls, pwd, whoami, clear, exit',
      ),
    ).toBeInTheDocument()
    expect(
      within(row).queryByRole('button', { name: 'Внешнее окно' }),
    ).not.toBeInTheDocument()
    await waitForPrompt()
  })

  it('«Внешнее окно» вызывает openTerminal и показывает итог', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    const opened: TerminalOpened = {
      sandbox: 'demo-ext',
      session: 'shell',
      kind: 'windows_terminal',
      command: 'sbx exec -it demo-ext bash',
    }
    const openTerminal = vi.spyOn(api, 'openTerminal').mockResolvedValue(opened)
    renderTab({ agent: 'shell' }, 'demo-ext')

    await user.click(
      await screen.findByRole('button', { name: 'Открыть оболочку' }),
    )
    const row = await screen.findByTestId('sandbox-terminal-session')
    await user.click(within(row).getByRole('button', { name: 'Внешнее окно' }))
    expect(openTerminal).toHaveBeenCalledWith('demo-ext', 'shell')
    expect(
      await screen.findByText(
        'Окно терминала открыто: оболочка (Windows Terminal)',
      ),
    ).toBeInTheDocument()
    await waitForPrompt()
  })

  it('ошибка внешнего окна показывается карточкой, терминал остаётся', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'openTerminal').mockRejectedValue(
      new ApiError(503, {
        code: 'terminal.failed',
        params: { name: 'demo-extfail', session: 'shell' },
        technical: 'could not open terminal window',
        details: [],
        hints: ['terminal.hint.command'],
        output: '',
      }),
    )
    renderTab({ agent: 'shell' }, 'demo-extfail')

    await user.click(
      await screen.findByRole('button', { name: 'Открыть оболочку' }),
    )
    const row = await screen.findByTestId('sandbox-terminal-session')
    await user.click(within(row).getByRole('button', { name: 'Внешнее окно' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Не удалось открыть окно терминала.')
    expect(alert).toHaveTextContent(
      'Откройте терминал сами и выполните команду сеанса вручную.',
    )
    expect(screen.getByTestId('sandbox-terminal-session')).toBeInTheDocument()
  })

  it('работающий сеанс из списка — подключение без нового открытия', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'listSessions').mockResolvedValue([
      ptyView('demo-existing', 'pty-existing'),
    ])
    const open = vi.spyOn(api, 'openSession')
    const captured: Array<{ handlers: PtyAttachmentHandlers }> = []
    vi.spyOn(api, 'attach').mockImplementation((_id, handlers) => {
      captured.push({ handlers })
      return fakeAttachment()
    })
    renderTab({ agent: 'shell' }, 'demo-existing')

    await waitFor(() =>
      expect(api.listSessions).toHaveBeenCalledWith('demo-existing'),
    )
    await user.click(
      await screen.findByRole('button', { name: 'Открыть оболочку' }),
    )
    const row = await screen.findByTestId('sandbox-terminal-session')
    expect(within(row).getByText('оболочка')).toBeInTheDocument()
    expect(open).not.toHaveBeenCalled()
    expect(api.attach).toHaveBeenCalledWith('pty-existing', expect.anything())
    expect(await screen.findByText('Подключаюсь…')).toBeInTheDocument()

    // Обрыв соединения — состояние переподключения
    act(() => {
      captured[0]?.handlers.onStateChange('closed')
    })
    expect(
      await screen.findByText('Соединение потеряно, переподключаюсь…'),
    ).toBeInTheDocument()
  })

  it('пять неудачных переподключений — соединение потеряно без новых попыток', async () => {
    // Таймеры — поддельные, но идут и в реальном времени: опрос findBy не виснет
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout'],
      shouldAdvanceTime: true,
    })
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
      vi.spyOn(api, 'listSessions').mockResolvedValue([
        ptyView('demo-lost', 'pty-lost'),
      ])
      const captured: Array<{ handlers: PtyAttachmentHandlers }> = []
      vi.spyOn(api, 'attach').mockImplementation((_id, handlers) => {
        captured.push({ handlers })
        return fakeAttachment()
      })
      renderTab({ agent: 'shell' }, 'demo-lost')

      await waitFor(() =>
        expect(api.listSessions).toHaveBeenCalledWith('demo-lost'),
      )
      await user.click(
        await screen.findByRole('button', { name: 'Открыть оболочку' }),
      )
      await waitFor(() => expect(captured).toHaveLength(1))

      // Пять обрывов без готовности — пять переподключений с паузой 500 мс
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        act(() => {
          captured[attempt - 1]?.handlers.onStateChange('closed')
        })
        expect(
          await screen.findByText('Соединение потеряно, переподключаюсь…'),
        ).toBeInTheDocument()
        await act(async () => {
          await vi.advanceTimersByTimeAsync(500)
        })
        expect(captured).toHaveLength(attempt + 1)
      }

      // Шестой обрыв: попыток больше нет
      act(() => {
        captured[5]?.handlers.onStateChange('closed')
      })
      expect(
        await screen.findByText(
          'Соединение с сеансом потеряно. Откройте сеанс заново.',
        ),
      ).toBeInTheDocument()
      expect(
        screen.queryByText('Соединение потеряно, переподключаюсь…'),
      ).not.toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: 'Открыть заново' }),
      ).toBeInTheDocument()
      expect(captured).toHaveLength(6)
    } finally {
      vi.useRealTimers()
    }
  })

  it('завершённый сеанс показывает «Сеанс завершён» и «Открыть заново»', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    const open = vi.spyOn(api, 'openSession')
    renderTab({ agent: 'shell' }, 'demo-exit')

    await user.click(
      await screen.findByRole('button', { name: 'Открыть оболочку' }),
    )
    const term = await waitForPrompt()
    act(() => {
      term.emitData('exit\r')
    })

    expect(await screen.findByText('Сеанс завершён')).toBeInTheDocument()
    const row = screen.getByTestId('sandbox-terminal-session')
    expect(within(row).getByText('завершён (код 0)')).toBeInTheDocument()
    const reopen = screen.getByRole('button', { name: 'Открыть заново' })
    await user.click(reopen)
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2))
    await waitFor(() => {
      expect(
        within(screen.getByTestId('sandbox-terminal-session')).getByText(
          'работает',
        ),
      ).toBeInTheDocument()
    })
  })

  it('уведомление о внешнем окне относится к своему сеансу и скрывается при переключении', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'openSession').mockImplementation(async (_sandbox, input) =>
      ptyView(
        'demo-switch',
        input?.session === 'opencode' ? 'pty-opencode' : 'pty-shell',
        { session: input?.session ?? 'shell' },
      ),
    )
    vi.spyOn(api, 'attach').mockReturnValue(fakeAttachment())
    vi.spyOn(api, 'openTerminal').mockResolvedValue({
      sandbox: 'demo-switch',
      session: 'shell',
      kind: 'windows_terminal',
      command: 'sbx exec -it demo-switch bash',
    })
    renderTab({ agent: 'opencode' }, 'demo-switch')

    await user.click(
      await screen.findByRole('button', { name: 'Открыть оболочку' }),
    )
    let bar = await screen.findByTestId('sandbox-terminal-session')
    expect(within(bar).getByText('оболочка')).toBeInTheDocument()
    await user.click(within(bar).getByRole('button', { name: 'Внешнее окно' }))
    expect(
      await screen.findByText(
        'Окно терминала открыто: оболочка (Windows Terminal)',
      ),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Открыть OpenCode' }))
    bar = await screen.findByTestId('sandbox-terminal-session')
    await waitFor(() =>
      expect(within(bar).getByText('OpenCode')).toBeInTheDocument(),
    )
    expect(
      screen.queryByText('Окно терминала открыто: оболочка (Windows Terminal)'),
    ).not.toBeInTheDocument()
  })
})
