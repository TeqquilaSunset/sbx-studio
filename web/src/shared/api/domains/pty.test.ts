// Тесты домена псевдотерминала (T-3.3.3): заглушка (эхо-оболочка в памяти,
// повтор вывода, закрытие, ошибки), HTTP-реализация (пути, тела, ошибки через
// подмену fetch) и подключение по WebSocket (ready/output/exit/error/pong,
// input/resize/close без переподключений).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../errors'
import { createHttpApi } from '../client'
import type { PtyAttachmentHandlers, PtySessionView } from '../contracts'
import { attachPtySocket, createMockPtyApi } from './pty'

const sampleView = (
  overrides: Partial<PtySessionView> = {},
): PtySessionView => ({
  id: 'pty-0123456789ab',
  sandbox: 'dotnet10',
  session: 'shell',
  state: 'running',
  exitCode: null,
  rows: 30,
  cols: 100,
  command: 'sbx exec -it dotnet10 bash',
  demo: false,
  ...overrides,
})

interface RecordedHandlers {
  handlers: PtyAttachmentHandlers
  ready: PtySessionView[]
  outputs: string[]
  exits: Array<number | null>
  states: string[]
  errors: unknown[]
}

function recordedHandlers(): RecordedHandlers {
  const record: RecordedHandlers = {
    handlers: {
      onReady: (view) => record.ready.push(view),
      onOutput: (data) => record.outputs.push(data),
      onExit: (code) => record.exits.push(code),
      onStateChange: (state) => record.states.push(state),
      onError: (error) => record.errors.push(error),
    },
    ready: [],
    outputs: [],
    exits: [],
    states: [],
    errors: [],
  }
  return record
}

const outputText = (record: RecordedHandlers): string => record.outputs.join('')

describe('createMockPtyApi', () => {
  it('открывает сеанс, отдаёт приглашение и эхо команды ls', async () => {
    const api = createMockPtyApi()
    const view = await api.openSession('dotnet10', {
      session: 'shell',
      rows: 30,
      cols: 100,
    })

    expect(view.id).toMatch(/^pty-[0-9a-f]{12}$/)
    expect(view.sandbox).toBe('dotnet10')
    expect(view.session).toBe('shell')
    expect(view.state).toBe('running')
    expect(view.demo).toBe(false)
    expect(view.command).toBe('sbx exec -it dotnet10 bash')
    expect(await api.listSessions('dotnet10')).toEqual([view])

    const record = recordedHandlers()
    const attachment = api.attach(view.id, record.handlers)
    await Promise.resolve()

    expect(record.ready.map((item) => item.id)).toEqual([view.id])
    expect(record.states).toContain('open')
    expect(outputText(record)).toContain('sbx-studio demo shell')
    expect(outputText(record)).toContain('bash-5.2$ ')

    record.outputs.length = 0
    attachment.sendInput('ls\r')
    expect(outputText(record)).toBe('ls\r\napp  data  README.md\r\nbash-5.2$ ')
  })

  it('повторно отдаёт работающий сеанс того же вида и открывает новый после выхода', async () => {
    const api = createMockPtyApi()
    const first = await api.openSession('dotnet10', {
      session: 'agent',
      rows: 30,
      cols: 100,
    })
    const repeat = await api.openSession('dotnet10', {
      session: 'agent',
      rows: 40,
      cols: 120,
    })
    expect(repeat.id).toBe(first.id)
    expect(first.command).toBe('sbx run --name dotnet10')

    const record = recordedHandlers()
    const attachment = api.attach(first.id, record.handlers)
    await Promise.resolve()
    expect(outputText(record)).toContain('✓ sandbox dotnet10 — started')
    expect(outputText(record)).toContain(
      '○ shell — starting in sandbox dotnet10',
    )
    expect(outputText(record)).toContain('workspace none')

    record.outputs.length = 0
    attachment.sendInput('exit\r')
    expect(outputText(record)).toContain('logout\r\n')
    expect(record.exits).toContain(0)
    expect(record.states[record.states.length - 1]).toBe('closed')

    const exited = await api.getSession(first.id)
    expect(exited.state).toBe('exited')
    expect(exited.exitCode).toBe(0)

    const reopened = await api.openSession('dotnet10', {
      session: 'agent',
      rows: 30,
      cols: 100,
    })
    expect(reopened.id).not.toBe(first.id)
    expect(reopened.state).toBe('running')
  })

  it('разбирает Backspace, Ctrl+C, пустую строку, clear и остальные команды', async () => {
    const api = createMockPtyApi()
    const view = await api.openSession('dotnet10', {
      session: 'shell',
      rows: 30,
      cols: 100,
    })
    const record = recordedHandlers()
    const attachment = api.attach(view.id, record.handlers)
    await Promise.resolve()
    const take = (): string => {
      const text = outputText(record)
      record.outputs.length = 0
      return text
    }
    take()

    attachment.sendInput('lz\x7fs\r')
    expect(take()).toBe('lz\b \bs\r\napp  data  README.md\r\nbash-5.2$ ')

    attachment.sendInput('abc\x03')
    expect(take()).toBe('abc^C\r\nbash-5.2$ ')

    attachment.sendInput('\r')
    expect(take()).toBe('\r\nbash-5.2$ ')

    attachment.sendInput('pwd\r')
    expect(take()).toBe('pwd\r\n/workspace\r\nbash-5.2$ ')

    attachment.sendInput('whoami\r')
    expect(take()).toBe('whoami\r\ndev\r\nbash-5.2$ ')

    attachment.sendInput('help\r')
    expect(take()).toContain('help\r\nls\r\npwd\r\nwhoami\r\nclear\r\nexit\r\n')

    attachment.sendInput('clear\r')
    expect(take()).toBe('clear\r\n\x1b[2J\x1b[Hbash-5.2$ ')

    attachment.sendInput('nosuch\r')
    expect(take()).toBe(
      'nosuch\r\nbash: nosuch: command not found\r\nbash-5.2$ ',
    )
  })

  it('отдаёт баннер OpenCode и строки остальных видов сеанса', async () => {
    const api = createMockPtyApi()
    const opencode = await api.openSession('dotnet10', {
      session: 'opencode',
      rows: 30,
      cols: 100,
    })
    expect(opencode.command).toBe('sbx exec -it dotnet10 -- opencode')
    const record = recordedHandlers()
    api.attach(opencode.id, record.handlers)
    await Promise.resolve()
    expect(outputText(record)).toContain('OpenCode (demo)\r\nbash-5.2$ ')

    const agent = await api.openSession('other', {
      session: 'agent',
      rows: 30,
      cols: 100,
    })
    expect((await api.listSessions('dotnet10')).map((item) => item.id)).toEqual(
      [opencode.id],
    )
    expect(agent.sandbox).toBe('other')
  })

  it('повторяет накопленный вывод при переподключении и шлёт resize', async () => {
    const api = createMockPtyApi()
    const view = await api.openSession('dotnet10', {
      session: 'shell',
      rows: 30,
      cols: 100,
    })
    const first = recordedHandlers()
    const firstAttachment = api.attach(view.id, first.handlers)
    await Promise.resolve()
    first.outputs.length = 0
    firstAttachment.sendInput('ls\r')
    firstAttachment.resize(24, 80)
    expect((await api.getSession(view.id)).rows).toBe(24)
    expect((await api.getSession(view.id)).cols).toBe(80)

    const second = recordedHandlers()
    api.attach(view.id, second.handlers)
    await Promise.resolve()
    expect(outputText(second)).toContain('sbx-studio demo shell')
    expect(outputText(second)).toContain('app  data  README.md')
    expect(outputText(second)).toContain('bash-5.2$ ')
  })

  it('закрывает сеанс, убирает его из списка и отвечает 404 на чужой', async () => {
    const api = createMockPtyApi()
    const view = await api.openSession('dotnet10', {
      session: 'shell',
      rows: 30,
      cols: 100,
    })
    const record = recordedHandlers()
    api.attach(view.id, record.handlers)
    await Promise.resolve()

    const closed = await api.closeSession(view.id)
    expect(closed.id).toBe(view.id)
    expect(closed.state).toBe('exited')
    expect(record.exits).toEqual([null])
    expect(record.states[record.states.length - 1]).toBe('closed')
    expect(await api.listSessions('dotnet10')).toEqual([])

    await expect(api.getSession(view.id)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'pty.session_not_found',
    )
    await expect(api.closeSession(view.id)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'pty.session_not_found',
    )
  })

  it('в ограниченном режиме отвечает 503 system.no_sbx', async () => {
    const api = createMockPtyApi({ noSbx: true })
    await expect(api.listSessions('dotnet10')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 503 &&
        error.body.code === 'system.no_sbx',
    )
    await expect(
      api.openSession('dotnet10', { session: 'shell', rows: 30, cols: 100 }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 503 &&
        error.body.code === 'system.no_sbx',
    )
  })
})

interface Call {
  url: string
  method: string
  body?: unknown
  header: string | null
}

const jsonResponse = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  })

describe('createHttpPtyApi', () => {
  let fetchMock: ReturnType<typeof vi.fn>
  const calls: Call[] = []

  beforeEach(() => {
    calls.length = 0
    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : null
      const url = request ? request.url : String(input)
      const method = request?.method ?? init?.method ?? 'GET'
      const text = request
        ? await request.text()
        : typeof init?.body === 'string'
          ? init.body
          : ''
      const header = request
        ? request.headers.get('x-sbx-studio')
        : new Headers(init?.headers).get('x-sbx-studio')
      const body: unknown = text === '' ? undefined : JSON.parse(text)
      calls.push({ url, method, body, header })
      if (method === 'POST') return jsonResponse(sampleView(), 201)
      if (method === 'DELETE') {
        return jsonResponse(
          sampleView({ state: 'exited', exitCode: null }),
          202,
        )
      }
      if (url.endsWith('/api/v1/sandboxes/dotnet10/pty')) {
        return jsonResponse([sampleView()])
      }
      return jsonResponse(sampleView())
    })
    vi.stubGlobal('fetch', fetchMock)
    // openapi-fetch строит Request с относительным адресом — вне браузера
    // нужен базовый URL
    vi.stubGlobal(
      'Request',
      class extends Request {
        constructor(input: RequestInfo | URL, init?: RequestInit) {
          super(new URL(String(input), 'http://127.0.0.1:1'), init)
        }
      },
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('ходит на маршруты песочницы и сеанса с телом открытия', async () => {
    const api = createHttpApi()

    const opened = await api.openSession('dotnet10', {
      session: 'shell',
      rows: 24,
      cols: 80,
    })
    expect(opened.id).toBe('pty-0123456789ab')
    const listed = await api.listSessions('dotnet10')
    expect(listed.map((view) => view.id)).toEqual(['pty-0123456789ab'])
    const read = await api.getSession('pty-0123456789ab')
    expect(read.session).toBe('shell')
    const closed = await api.closeSession('pty-0123456789ab')
    expect(closed.state).toBe('exited')
    await api.openSession('dotnet10')

    expect(calls).toEqual([
      {
        url: 'http://127.0.0.1:1/api/v1/sandboxes/dotnet10/pty',
        method: 'POST',
        body: { session: 'shell', rows: 24, cols: 80 },
        header: '1',
      },
      {
        url: 'http://127.0.0.1:1/api/v1/sandboxes/dotnet10/pty',
        method: 'GET',
        body: undefined,
        header: '1',
      },
      {
        url: 'http://127.0.0.1:1/api/v1/pty/sessions/pty-0123456789ab',
        method: 'GET',
        body: undefined,
        header: '1',
      },
      {
        url: 'http://127.0.0.1:1/api/v1/pty/sessions/pty-0123456789ab',
        method: 'DELETE',
        body: undefined,
        header: '1',
      },
      {
        url: 'http://127.0.0.1:1/api/v1/sandboxes/dotnet10/pty',
        method: 'POST',
        body: { session: 'agent', rows: 30, cols: 100 },
        header: '1',
      },
    ])
  })

  it('разбирает ошибку ответа в ApiError', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          error: {
            code: 'pty.session_not_found',
            params: { id: 'pty-missing' },
            technical: 'missing',
            details: [],
            hints: [],
            output: '',
          },
        },
        404,
      ),
    )
    const api = createHttpApi()
    await expect(api.getSession('pty-missing')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'pty.session_not_found' &&
        error.body.params?.id === 'pty-missing',
    )
  })
})

class FakeWebSocket {
  static instances: FakeWebSocket[] = []
  static OPEN = 1

  url: string
  readyState = 1
  onopen: ((event: unknown) => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: ((event: { code: number }) => void) | null = null
  sent: string[] = []
  closed = false

  constructor(url: string) {
    this.url = url
    FakeWebSocket.instances.push(this)
  }

  send(data: string) {
    this.sent.push(data)
  }

  close(code = 1000) {
    if (this.closed) return
    this.closed = true
    this.readyState = 3
    this.onclose?.({ code })
  }

  receive(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) })
  }
}

describe('attachPtySocket', () => {
  beforeEach(() => {
    FakeWebSocket.instances = []
    vi.stubGlobal('WebSocket', FakeWebSocket)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('подключается по адресу сеанса без переподключений и шлёт ввод и размер', () => {
    const record = recordedHandlers()
    const attachment = attachPtySocket('pty/1 2', record.handlers)
    const socket = FakeWebSocket.instances[0]
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    expect(socket?.url).toBe(
      `${protocol}//${location.host}/api/v1/pty/sessions/${encodeURIComponent('pty/1 2')}`,
    )

    attachment.sendInput('ls\r')
    attachment.resize(24, 80)
    expect(socket?.sent.map((item) => JSON.parse(item))).toEqual([
      { type: 'input', data: 'ls\r' },
      { type: 'resize', rows: 24, cols: 80 },
    ])
    expect(FakeWebSocket.instances).toHaveLength(1)
  })

  it('разбирает ready, output, error, exit, pong и закрытие', () => {
    const record = recordedHandlers()
    const attachment = attachPtySocket('pty-1', record.handlers)
    const socket = FakeWebSocket.instances[0]
    if (!socket) throw new Error('сокет не создан')

    socket.receive({ type: 'ready', session: sampleView() })
    expect(record.states).toEqual(['open'])
    expect(record.ready.map((view) => view.id)).toEqual(['pty-0123456789ab'])

    socket.receive({ type: 'output', data: 'bash-5.2$ ' })
    socket.receive({ type: 'output', data: 'ls' })
    expect(outputText(record)).toBe('bash-5.2$ ls')

    socket.receive({ type: 'pong' })
    socket.receive({ type: 'error', code: 'pty.session_not_found' })
    expect(record.errors).toEqual([
      { type: 'error', code: 'pty.session_not_found' },
    ])

    socket.receive({ type: 'exit', code: 0 })
    expect(record.exits).toEqual([0])

    socket.receive({ type: 'exit', code: null })
    expect(record.exits).toEqual([0, null])

    // Обрыв приходит событием закрытия; переподключение — забота компонента
    socket.close(1013)
    expect(record.states).toEqual(['open', 'closed'])
    expect(FakeWebSocket.instances).toHaveLength(1)

    attachment.close()
    expect(record.states).toEqual(['open', 'closed'])
  })

  it('игнорирует не-JSON и не-объекты в сообщениях', () => {
    const record = recordedHandlers()
    attachPtySocket('pty-1', record.handlers)
    const socket = FakeWebSocket.instances[0]
    if (!socket) throw new Error('сокет не создан')
    socket.onmessage?.({ data: 'not json' })
    socket.receive(null)
    socket.receive('text')
    expect(record.ready).toEqual([])
    expect(record.outputs).toEqual([])
    expect(record.states).toEqual([])
  })

  it('закрытие клиентом сообщает closed и не повторяет close', () => {
    const record = recordedHandlers()
    const attachment = attachPtySocket('pty-1', record.handlers)
    const socket = FakeWebSocket.instances[0]
    attachment.close()
    expect(socket?.closed).toBe(true)
    expect(record.states).toEqual(['closed'])
    attachment.close()
    expect(record.states).toEqual(['closed'])
  })
})
