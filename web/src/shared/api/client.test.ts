// Тесты клиента WebSocket: подписки, догон по `since`, reset, переподключение

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createEventsConnection } from './client'
import type { SbxEvent } from './contracts'

class FakeWebSocket {
  static instances: FakeWebSocket[] = []

  url: string
  readyState = 0
  onopen: ((event: unknown) => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: ((event: { code: number }) => void) | null = null
  sent: string[] = []

  constructor(url: string) {
    this.url = url
    FakeWebSocket.instances.push(this)
  }

  send(data: string) {
    this.sent.push(data)
  }

  close(code = 1000) {
    this.readyState = 3
    this.onclose?.({ code })
  }

  simulateOpen() {
    this.readyState = 1
    this.onopen?.({})
  }

  receive(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) })
  }
}

const event = (seq: number, kind = 'op.log'): SbxEvent =>
  ({
    seq,
    ts: '2026-12-14T10:00:00.000Z',
    kind,
    op: 'op-1',
    data: {},
  }) as SbxEvent

describe('createEventsConnection', () => {
  beforeEach(() => {
    FakeWebSocket.instances = []
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const fakeSocketFactory = () => (url: string) =>
    new FakeWebSocket(url) as unknown as WebSocket

  const noopHandlers = {
    onEvent: () => {},
    onReset: () => {},
    onStateChange: () => {},
  }

  it('подключается с пустым since и подписывается на темы после открытия', () => {
    const connection = createEventsConnection(fakeSocketFactory())
    connection.setTopics(['operations', 'system'])
    connection.setHandlers(noopHandlers)
    connection.connect()

    const socket = FakeWebSocket.instances[0]
    expect(socket?.url).toContain('/api/v1/events?since=')
    socket?.simulateOpen()
    const subscribe = socket?.sent.find((message) =>
      message.includes('subscribe'),
    )
    expect(subscribe).toBeDefined()
    expect(JSON.parse(subscribe ?? '{}').topics).toEqual([
      'operations',
      'system',
    ])
    connection.close()
  })

  it('по умолчанию подписывается на все события: «*», а не пустой набор', () => {
    // Пустой набор тем у ядра означает «не доставлять ничего» (events/bus.py):
    // каркас без явных тем обязан подписаться на «*», иначе события не идут
    const connection = createEventsConnection(fakeSocketFactory())
    connection.setHandlers(noopHandlers)
    connection.connect()
    const socket = FakeWebSocket.instances[0]
    socket?.simulateOpen()
    const subscribe = socket?.sent.find((message) =>
      message.includes('subscribe'),
    )
    expect(subscribe).toBeDefined()
    expect(JSON.parse(subscribe ?? '{}').topics).toEqual(['*'])
    connection.close()
  })

  it('setTopics отписывает от прежних тем и подписывает на новые', () => {
    const connection = createEventsConnection(fakeSocketFactory())
    connection.setHandlers(noopHandlers)
    connection.setTopics(['operations'])
    connection.connect()
    const socket = FakeWebSocket.instances[0]
    socket?.simulateOpen()
    socket!.sent.length = 0

    connection.setTopics(['sandboxes', 'templates'])

    expect(socket?.sent.map((message) => JSON.parse(message))).toEqual([
      { type: 'unsubscribe', topics: ['operations'] },
      { type: 'subscribe', topics: ['sandboxes', 'templates'] },
    ])
    connection.close()
  })

  it('доставляет события по порядку и игнорирует повторы seq', () => {
    const received: SbxEvent[] = []
    const connection = createEventsConnection(fakeSocketFactory())
    connection.setHandlers({
      ...noopHandlers,
      onEvent: (e) => received.push(e),
    })
    connection.connect()
    const socket = FakeWebSocket.instances[0]
    socket?.simulateOpen()

    socket?.receive(event(1))
    socket?.receive(event(2))
    socket?.receive(event(2)) // повтор

    expect(received.map((item) => item.seq)).toEqual([1, 2])
    expect(connection.getLastSeq()).toBe(2)
    connection.close()
  })

  it('сообщает о reset и продолжает с указанной позиции', () => {
    const reset: number[] = []
    const received: SbxEvent[] = []
    const connection = createEventsConnection(fakeSocketFactory())
    connection.setHandlers({
      onEvent: (e) => received.push(e),
      onReset: (from) => reset.push(from),
      onStateChange: () => {},
    })
    connection.connect()
    const socket = FakeWebSocket.instances[0]
    socket?.simulateOpen()

    socket?.receive(event(10))
    socket?.receive({ type: 'reset', data: { from: 42 } })
    expect(reset).toEqual([42])
    expect(connection.getLastSeq()).toBe(42)

    socket?.receive(event(43))
    expect(received.map((item) => item.seq)).toEqual([10, 43])
    connection.close()
  })

  it('переподключается с экспоненциальной паузой и последним seq', () => {
    const connection = createEventsConnection(fakeSocketFactory())
    connection.setHandlers(noopHandlers)
    connection.connect()
    const first = FakeWebSocket.instances[0]
    first?.simulateOpen()
    first?.receive(event(7))

    // Разрыв без успешного открытия переподключаемого сокета — пауза растёт
    first?.close(1006)
    vi.advanceTimersByTime(499)
    expect(FakeWebSocket.instances).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(FakeWebSocket.instances).toHaveLength(2)

    const second = FakeWebSocket.instances[1]
    expect(second?.url).toContain('since=7')
    // Второй сокет не открывался: следующая пауза — 1000 мс
    second?.close(1006)
    vi.advanceTimersByTime(999)
    expect(FakeWebSocket.instances).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(FakeWebSocket.instances).toHaveLength(3)

    const third = FakeWebSocket.instances[2]
    expect(third?.url).toContain('since=7')
    // Успешное открытие сбрасывает счётчик неудач
    third?.simulateOpen()
    third?.close(1006)
    vi.advanceTimersByTime(500)
    expect(FakeWebSocket.instances).toHaveLength(4)
    connection.close()
  })

  it('после кода 1013 переподключается почти сразу', () => {
    const connection = createEventsConnection(fakeSocketFactory())
    connection.setHandlers(noopHandlers)
    connection.connect()
    const first = FakeWebSocket.instances[0]
    first?.simulateOpen()
    first?.receive(event(3))

    first?.close(1013)
    vi.advanceTimersByTime(500)
    const second = FakeWebSocket.instances[1]
    expect(second?.url).toContain('since=3')
    connection.close()
  })

  it('ping отправляется и close() останавливает переподключение', () => {
    const connection = createEventsConnection(fakeSocketFactory())
    connection.setHandlers(noopHandlers)
    connection.connect()
    const socket = FakeWebSocket.instances[0]
    socket?.simulateOpen()

    connection.ping()
    expect(socket?.sent).toContain('{"type":"ping"}')

    // Служебный пинг по интервалу
    vi.advanceTimersByTime(25_000)
    expect(
      socket?.sent.filter((message) => message.includes('ping')),
    ).toHaveLength(2)

    connection.close()
    socket?.close(1006)
    vi.advanceTimersByTime(60_000)
    expect(FakeWebSocket.instances).toHaveLength(1)
  })
})
