// Тесты встроенного терминала (T-3.3.4): xterm и FitAddon подменены —
// проверяется передача ввода в sendInput, вывода в term.write, подгонка
// размера и resize после ready, очистка при размонтировании, Ctrl+C через
// clipboard, переподключение до 5 раз с term.reset и его отсутствие после exit.

import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/shared/api'
import type {
  PtyAttachment,
  PtyAttachmentHandlers,
  PtySessionView,
} from '@/shared/api/contracts'

const xtermMock = vi.hoisted(() => {
  const fits: FitAddon[] = []

  class FitAddon {
    fitCalls = 0
    terminal: { rows: number; cols: number } | null = null

    constructor() {
      fits.push(this)
    }

    activate(terminal: { rows: number; cols: number }) {
      this.terminal = terminal
    }

    dispose() {}

    fit() {
      this.fitCalls += 1
      if (this.terminal) {
        this.terminal.rows = 30
        this.terminal.cols = 100
      }
    }
  }

  class Terminal {
    static instances: Terminal[] = []

    rows = 24
    cols = 80
    textarea: HTMLTextAreaElement | undefined = undefined
    options: Record<string, unknown>
    writes: string[] = []
    resets = 0
    disposed = false
    selection = ''
    cleared = 0
    dataHandlers: Array<(data: string) => void> = []
    keyHandlers: Array<(event: KeyboardEvent) => boolean> = []

    constructor(options: Record<string, unknown>) {
      this.options = options
      Terminal.instances.push(this)
    }

    loadAddon(addon: FitAddon) {
      addon.activate(this)
    }

    open(host: HTMLElement) {
      this.textarea = document.createElement('textarea')
      host.appendChild(this.textarea)
    }

    onData(handler: (data: string) => void) {
      this.dataHandlers.push(handler)
      return { dispose: () => {} }
    }

    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) {
      this.keyHandlers.push(handler)
    }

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
      return this.selection
    }

    clearSelection() {
      this.selection = ''
      this.cleared += 1
    }

    emitData(data: string) {
      for (const handler of this.dataHandlers) handler(data)
    }
  }

  return { Terminal, FitAddon, fits }
})

vi.mock('@xterm/xterm', () => ({ Terminal: xtermMock.Terminal }))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: xtermMock.FitAddon }))

import PtyTerminal from './PtyTerminal'

function view(overrides: Partial<PtySessionView> = {}): PtySessionView {
  return {
    id: 'pty-1',
    sandbox: 'dotnet10',
    session: 'shell',
    state: 'running',
    exitCode: null,
    rows: 30,
    cols: 100,
    command: 'sbx exec -it dotnet10 bash',
    demo: false,
    ...overrides,
  }
}

interface Captured {
  sessionId: string
  handlers: PtyAttachmentHandlers
  attachment: {
    sendInput: ReturnType<typeof vi.fn>
    resize: ReturnType<typeof vi.fn>
    close: ReturnType<typeof vi.fn>
  }
}

function captureAttachments(): Captured[] {
  const captured: Captured[] = []
  vi.spyOn(api, 'attach').mockImplementation((sessionId, handlers) => {
    const attachment = {
      sendInput: vi.fn(),
      resize: vi.fn(),
      close: vi.fn(),
    }
    captured.push({ sessionId, handlers, attachment })
    return attachment as unknown as PtyAttachment
  })
  return captured
}

beforeEach(() => {
  xtermMock.Terminal.instances = []
  xtermMock.fits.length = 0
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('PtyTerminal', () => {
  it('создаёт xterm, подключается, пишет вывод и отправляет ввод', () => {
    const captured = captureAttachments()
    const onEnded = vi.fn()
    const onPhaseChange = vi.fn()
    const { unmount } = render(
      <PtyTerminal
        sandbox="dotnet10"
        session="shell"
        sessionId="pty-1"
        demo={false}
        label="Терминал: оболочка"
        onEnded={onEnded}
        onPhaseChange={onPhaseChange}
      />,
    )

    const term = xtermMock.Terminal.instances[0]
    expect(term).toBeDefined()
    expect(term?.options.cursorBlink).toBe(true)
    expect(term?.options.scrollback).toBe(10_000)
    expect(term?.options.fontSize).toBe(13)
    expect(typeof term?.options.fontFamily).toBe('string')
    expect(term?.options.theme).toBeTypeOf('object')

    const region = screen.getByRole('region', {
      name: 'Терминал: оболочка',
    })
    expect(region).toHaveAttribute('data-testid', 'sandbox-terminal')
    expect(region).toHaveAttribute('data-sandbox', 'dotnet10')
    expect(region).toHaveAttribute('data-session', 'shell')
    expect(region).toHaveAttribute('data-demo', 'false')
    expect(term?.textarea?.getAttribute('aria-label')).toBe(
      'Терминал: оболочка',
    )

    expect(captured).toHaveLength(1)
    expect(captured[0]?.sessionId).toBe('pty-1')
    expect(onPhaseChange).toHaveBeenLastCalledWith('connecting')

    // Вывод до ready пишется сразу, ввод уходит в sendInput
    act(() => {
      captured[0]?.handlers.onOutput('banner\r\n')
    })
    expect(term?.writes).toContain('banner\r\n')
    act(() => {
      term?.emitData('ls\r')
    })
    expect(captured[0]?.attachment.sendInput).toHaveBeenCalledWith('ls\r')

    // После ready — fit и resize терминала, затем open
    const fitAddon = xtermMock.fits[0]
    expect(fitAddon?.fitCalls).toBe(0)
    act(() => {
      captured[0]?.handlers.onReady(view())
    })
    expect(onPhaseChange).toHaveBeenLastCalledWith('open')
    expect(fitAddon?.fitCalls).toBeGreaterThanOrEqual(1)
    expect(captured[0]?.attachment.resize).toHaveBeenLastCalledWith(30, 100)

    // Повторный onOutput попадает в term.write
    act(() => {
      captured[0]?.handlers.onOutput('app  data  README.md')
    })
    expect(term?.writes).toContain('app  data  README.md')

    unmount()
    expect(captured[0]?.attachment.close).toHaveBeenCalled()
    expect(term?.disposed).toBe(true)
  })

  it('Ctrl+C при выделении копирует его, без выделения отдаёт xterm', async () => {
    captureAttachments()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    render(
      <PtyTerminal
        sandbox="dotnet10"
        session="shell"
        sessionId="pty-1"
        demo={false}
        label="Терминал: оболочка"
      />,
    )
    const term = xtermMock.Terminal.instances[0]
    const handler = term?.keyHandlers[0]
    expect(handler).toBeDefined()

    const withSelection = {
      type: 'keydown',
      ctrlKey: true,
      altKey: false,
      metaKey: false,
      key: 'c',
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent
    term!.selection = 'скопировать'
    expect(handler?.(withSelection)).toBe(false)
    expect(withSelection.preventDefault).toHaveBeenCalled()
    expect(writeText).toHaveBeenCalledWith('скопировать')
    await Promise.resolve()
    expect(term?.cleared).toBe(1)

    const withoutSelection = {
      type: 'keydown',
      ctrlKey: true,
      altKey: false,
      metaKey: false,
      key: 'c',
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent
    expect(handler?.(withoutSelection)).toBe(true)
    expect(withoutSelection.preventDefault).not.toHaveBeenCalled()
  })

  it('переподключается до 5 раз с паузой 500 мс и term.reset, затем сдаётся', () => {
    vi.useFakeTimers()
    const captured = captureAttachments()
    const onPhaseChange = vi.fn()
    render(
      <PtyTerminal
        sandbox="dotnet10"
        session="shell"
        sessionId="pty-1"
        demo={false}
        label="Терминал: оболочка"
        onPhaseChange={onPhaseChange}
      />,
    )
    const term = xtermMock.Terminal.instances[0]
    expect(captured).toHaveLength(1)
    expect(term?.resets).toBe(0)

    for (let attempt = 0; attempt < 5; attempt += 1) {
      act(() => {
        captured[captured.length - 1]?.handlers.onStateChange('closed')
      })
      expect(onPhaseChange).toHaveBeenLastCalledWith('reconnecting')
      act(() => {
        vi.advanceTimersByTime(499)
      })
      expect(term?.resets).toBe(attempt)
      expect(captured).toHaveLength(attempt + 1)
      act(() => {
        vi.advanceTimersByTime(1)
      })
      expect(term?.resets).toBe(attempt + 1)
      expect(captured).toHaveLength(attempt + 2)
    }
    expect(term?.resets).toBe(5)
    expect(captured).toHaveLength(6)

    // После пятой попытки обрыв больше не переподключает
    act(() => {
      captured[captured.length - 1]?.handlers.onStateChange('closed')
    })
    expect(onPhaseChange).toHaveBeenLastCalledWith('lost')
    act(() => {
      vi.advanceTimersByTime(5_000)
    })
    expect(captured).toHaveLength(6)
    expect(term?.resets).toBe(5)
  })

  it('после завершения сеанса не переподключается', () => {
    vi.useFakeTimers()
    const captured = captureAttachments()
    const onEnded = vi.fn()
    const onPhaseChange = vi.fn()
    render(
      <PtyTerminal
        sandbox="dotnet10"
        session="shell"
        sessionId="pty-1"
        demo={false}
        label="Терминал: оболочка"
        onEnded={onEnded}
        onPhaseChange={onPhaseChange}
      />,
    )

    act(() => {
      captured[0]?.handlers.onExit(42)
    })
    expect(onEnded).toHaveBeenCalledWith(42)
    expect(onPhaseChange).toHaveBeenLastCalledWith('exited')
    act(() => {
      captured[0]?.handlers.onStateChange('closed')
      vi.advanceTimersByTime(5_000)
    })
    expect(captured).toHaveLength(1)
    expect(onPhaseChange).toHaveBeenLastCalledWith('exited')
  })
})
