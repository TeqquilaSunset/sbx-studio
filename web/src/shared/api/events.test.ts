// Тесты моста событий: обновление кеша по op.updated, инвалидация по
// library.changed / sandboxes.changed / templates.changed / secrets.changed,
// reset соединения, шина строк журнала

import { QueryClient } from '@tanstack/react-query'
import { waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { createMockApi, type MockEventsConnection } from './mock/mock-api'
import { wireEvents } from './events'
import type { EventBridge } from './events'
import type {
  LogLine,
  Operation,
  StoreCatalogProgressData,
  SystemStatus,
} from './contracts'

const sampleOperation = (id: string): Operation => ({
  id,
  type: 'image.render',
  status: 'running',
  title: { code: 'op.image.render', params: { name: 'x:1' } },
  object: null,
  queueClass: 'build',
  createdAt: '2026-12-14T10:00:00.000Z',
  startedAt: '2026-12-14T10:00:01.000Z',
  finishedAt: null,
  steps: [],
  progress: null,
  cancellable: false,
  logSize: 0,
  logLines: 0,
  error: null,
})

const sampleStatus: SystemStatus = {
  version: '0.2.0',
  demo: false,
  pid: 1,
  port: 2,
  startedAt: '2026-12-14T09:00:00.000Z',
  sbx: null,
  warning: null,
  devOrigin: null,
}

const logLine = (line: number): LogLine => ({
  line,
  ts: '2026-12-14T10:00:02.000Z',
  stream: 'stdout',
  level: 'info',
  text: `line ${line}`,
})

async function setup(): Promise<{
  qc: QueryClient
  bridge: EventBridge
  connection: MockEventsConnection
}> {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const captured: { connection: MockEventsConnection | null } = {
    connection: null,
  }
  const api = createMockApi({
    onConnection: (connection) => {
      captured.connection = connection
    },
  })
  const bridge = wireEvents(api, qc)
  await waitFor(() => {
    if (bridge.connectionStore.getState().state !== 'open')
      throw new Error('не открыт')
  })
  if (!captured.connection) throw new Error('соединение не захвачено')
  return { qc, bridge, connection: captured.connection }
}

describe('wireEvents', () => {
  it('op.updated записывает операцию в кеш списка и по id', async () => {
    const { qc, bridge, connection } = await setup()
    qc.setQueryData(['operations', 'list'], [sampleOperation('old')])

    const op = sampleOperation('op-x')
    connection.emit('op.updated', op.id, { operation: op })

    expect(
      qc.getQueryData<Operation>(['operations', 'detail', 'op-x']),
    ).toEqual(op)
    const list = qc.getQueryData<Operation[]>(['operations', 'list'])
    expect(list?.map((item) => item.id)).toEqual(['op-x', 'old'])
    bridge.close()
  })

  it('library.changed инвалидирует запросы с ключом library', async () => {
    const { qc, bridge, connection } = await setup()
    qc.setQueryData(['library'], { items: [] })
    expect(qc.getQueryState(['library'])?.isInvalidated).toBe(false)

    connection.emit('library.changed', undefined, {})

    await waitFor(() => {
      expect(qc.getQueryState(['library'])?.isInvalidated).toBe(true)
    })
    bridge.close()
  })

  it('sandboxes.changed инвалидирует список, карточки и порты песочниц', async () => {
    const { qc, bridge, connection } = await setup()
    qc.setQueryData(['sandboxes', 'list'], [])
    qc.setQueryData(['sandboxes', 'detail', 'demo'], {})
    qc.setQueryData(['sandboxes', 'ports', 'demo'], [])

    connection.emit('sandboxes.changed', undefined, { reason: 'disk_cleanup' })

    await waitFor(() => {
      expect(qc.getQueryState(['sandboxes', 'list'])?.isInvalidated).toBe(true)
    })
    expect(
      qc.getQueryState(['sandboxes', 'detail', 'demo'])?.isInvalidated,
    ).toBe(true)
    expect(
      qc.getQueryState(['sandboxes', 'ports', 'demo'])?.isInvalidated,
    ).toBe(true)
    bridge.close()
  })

  it('templates.changed инвалидирует запросы раздачи', async () => {
    const { qc, bridge, connection } = await setup()
    qc.setQueryData(['distribution', 'templates'], [])
    qc.setQueryData(['distribution', 'tars'], [])

    connection.emit('templates.changed', undefined, { reason: 'system.reset' })

    await waitFor(() => {
      expect(
        qc.getQueryState(['distribution', 'templates'])?.isInvalidated,
      ).toBe(true)
    })
    expect(qc.getQueryState(['distribution', 'tars'])?.isInvalidated).toBe(true)
    bridge.close()
  })

  it('secrets.changed инвалидирует ключи и пометки провайдеров', async () => {
    const { qc, bridge, connection } = await setup()
    qc.setQueryData(['environment', 'secrets', undefined], [])
    qc.setQueryData(['environment', 'providers'], [])
    qc.setQueryData(['library', 'providers'], [])

    connection.emit('secrets.changed', undefined, { reason: 'system.reset' })

    await waitFor(() => {
      expect(
        qc.getQueryState(['environment', 'secrets', undefined])?.isInvalidated,
      ).toBe(true)
    })
    expect(qc.getQueryState(['environment', 'providers'])?.isInvalidated).toBe(
      true,
    )
    expect(qc.getQueryState(['library', 'providers'])?.isInvalidated).toBe(true)
    bridge.close()
  })

  it('op.log раздаёт строки пакета подписчикам шины журнала по порядку', async () => {
    const { bridge, connection } = await setup()
    const received: LogLine[] = []
    const unsubscribe = bridge.logBus.subscribeLog('op-x', (line) =>
      received.push(line),
    )

    connection.emit('op.log', 'op-x', {
      lines: [logLine(1), logLine(2), logLine(3)],
    })
    connection.emit('op.log', 'other', { lines: [logLine(99)] })

    expect(received).toEqual([logLine(1), logLine(2), logLine(3)])
    unsubscribe()
    bridge.close()
  })

  it('op.log без времени в данных строки берёт время из конверта события', async () => {
    const { bridge, connection } = await setup()
    const received: LogLine[] = []
    const unsubscribe = bridge.logBus.subscribeLog('op-x', (line) =>
      received.push(line),
    )

    connection.emit('op.log', 'op-x', {
      lines: [
        {
          line: 7,
          stream: 'stdout',
          level: 'info',
          text: 'line without ts',
        },
      ],
    })

    expect(received).toHaveLength(1)
    expect(received[0]?.line).toBe(7)
    expect(received[0]?.text).toBe('line without ts')
    expect(received[0]?.ts).toBeTruthy()
    expect(Number.isNaN(new Date(received[0]?.ts ?? '').getTime())).toBe(false)
    unsubscribe()
    bridge.close()
  })

  it('op.log с пустым или неверным пакетом ничего не публикует', async () => {
    const { bridge, connection } = await setup()
    const received: LogLine[] = []
    const unsubscribe = bridge.logBus.subscribeLog('op-x', (line) =>
      received.push(line),
    )

    connection.emit('op.log', 'op-x', { lines: [] })
    connection.emit('op.log', 'op-x', { lines: 'bad' })
    connection.emit('op.log', 'op-x', { line: 1, text: 'old shape' })

    expect(received).toEqual([])
    unsubscribe()
    bridge.close()
  })

  it('daemon.log раздаёт новые строки журнала демона подписчикам шины', async () => {
    const { bridge, connection } = await setup()
    const received: Array<{ n: number; text: string }> = []
    const unsubscribe = bridge.daemonLogBus.subscribe((event) =>
      received.push(...event.lines),
    )

    connection.emit('daemon.log', undefined, {
      lines: [{ n: 100, text: 'daemon line' }],
    })
    connection.emit('daemon.log', undefined, { lines: 'bad' })

    expect(received).toEqual([{ n: 100, text: 'daemon line' }])
    unsubscribe()
    bridge.close()
  })

  it('reset соединения инвалидирует операции, статус, библиотеку и оповещает шину', async () => {
    const { qc, bridge, connection } = await setup()
    const resync = vi.fn()
    bridge.logBus.subscribeResync(resync)
    qc.setQueryData(['system', 'status'], sampleStatus)
    qc.setQueryData(['operations', 'list'], [sampleOperation('op-x')])
    qc.setQueryData(['library', 'images', 'list'], [])

    connection.emitReset(500)

    await waitFor(() => {
      expect(qc.getQueryState(['system', 'status'])?.isInvalidated).toBe(true)
    })
    expect(qc.getQueryState(['operations', 'list'])?.isInvalidated).toBe(true)
    expect(qc.getQueryState(['library', 'images', 'list'])?.isInvalidated).toBe(
      true,
    )
    expect(resync).toHaveBeenCalled()
    bridge.close()
  })

  it('состояние соединения отражается в хранилище', async () => {
    const { bridge, connection } = await setup()
    expect(bridge.connectionStore.getState().state).toBe('open')

    connection.close()
    expect(bridge.connectionStore.getState().state).toBe('closed')
  })
})

// --- пакет 3.2: входящие разрешения -----------------------------------------

const sampleApproval = {
  id: 'network:demo-1',
  sandbox: 'demo-tls',
  title: 'api.example.com:443',
  detail: 'No matching allow rule (default deny)',
  options: [
    { id: 'allow', label: 'Allow' },
    { id: 'dismiss', label: 'Dismiss' },
  ],
}

describe('wireEvents — входящие разрешения (T-3.2.1)', () => {
  it('approval.updated кладёт весь список в кеш', async () => {
    const { qc, bridge, connection } = await setup()

    connection.emit('approval.updated', undefined, {
      approvals: [sampleApproval],
    })

    expect(qc.getQueryData(['network', 'approvals'])).toEqual([sampleApproval])
    // Плохая форма данных список не затирает
    connection.emit('approval.updated', undefined, { approvals: 'bad' })
    expect(qc.getQueryData(['network', 'approvals'])).toEqual([sampleApproval])
    bridge.close()
  })

  it('событие обновляет прежний список', async () => {
    const { qc, bridge, connection } = await setup()

    connection.emit('approval.updated', undefined, {
      approvals: [sampleApproval],
    })
    connection.emit('approval.updated', undefined, { approvals: [] })

    expect(qc.getQueryData(['network', 'approvals'])).toEqual([])
    bridge.close()
  })

  it('завершившаяся операция policy.approval инвалидирует список', async () => {
    const { qc, bridge, connection } = await setup()
    qc.setQueryData(['network', 'approvals'], [sampleApproval])

    const operation: Operation = {
      ...sampleOperation('op-approval'),
      type: 'policy.approval',
      status: 'succeeded',
    }
    connection.emit('op.updated', operation.id, { operation })

    await waitFor(() => {
      expect(qc.getQueryState(['network', 'approvals'])?.isInvalidated).toBe(
        true,
      )
    })
    bridge.close()
  })

  it('reset соединения инвалидирует список запросов', async () => {
    const { qc, bridge, connection } = await setup()
    qc.setQueryData(['network', 'approvals'], [sampleApproval])

    connection.emitReset(500)

    await waitFor(() => {
      expect(qc.getQueryState(['network', 'approvals'])?.isInvalidated).toBe(
        true,
      )
    })
    bridge.close()
  })

  it('завершение store.publish перечитывает публикации, хранилища и библиотеку', async () => {
    const { qc, bridge, connection } = await setup()
    qc.setQueryData(['publications', 'list', '', ''], [])
    qc.setQueryData(['stores', 'list'], [])
    qc.setQueryData(['library'], {})
    const operation: Operation = {
      ...sampleOperation('op-publish'),
      type: 'store.publish',
      status: 'succeeded',
    }

    connection.emit('op.updated', operation.id, { operation })

    await waitFor(() => {
      expect(
        qc.getQueryState(['publications', 'list', '', ''])?.isInvalidated,
      ).toBe(true)
      expect(qc.getQueryState(['stores', 'list'])?.isInvalidated).toBe(true)
      expect(qc.getQueryState(['library'])?.isInvalidated).toBe(true)
    })
    bridge.close()
  })
})

describe('wireEvents — ход чтения каталога хранилища (T-3.13.19)', () => {
  it('store.catalog_progress доставляет ход чтения в шину', async () => {
    const { bridge, connection } = await setup()
    const received: StoreCatalogProgressData[] = []
    const unsubscribe = bridge.catalogProgressBus.subscribe((event) =>
      received.push(event),
    )

    connection.emit('store.catalog_progress', undefined, {
      store: 'corp-nexus',
      repositories: 2,
      total: 5,
    })
    connection.emit('store.catalog_progress', undefined, {
      store: 'corp-nexus',
      repositories: 3,
      total: null,
    })
    connection.emit('store.catalog_progress', undefined, { store: 'bad' })

    expect(received).toEqual([
      { store: 'corp-nexus', repositories: 2, total: 5 },
      { store: 'corp-nexus', repositories: 3, total: null },
    ])
    unsubscribe()
    bridge.close()
  })
})

describe('wireEvents — встроенный терминал (T-3.3.3)', () => {
  it('pty.changed инвалидирует список сеансов песочницы', async () => {
    const { qc, bridge, connection } = await setup()
    qc.setQueryData(['pty', 'dotnet10'], [])
    qc.setQueryData(['pty', 'other'], [])

    connection.emit('pty.changed', undefined, {
      sessionId: 'pty-1',
      sandbox: 'dotnet10',
      session: 'shell',
      state: 'exited',
    })

    await waitFor(() => {
      expect(qc.getQueryState(['pty', 'dotnet10'])?.isInvalidated).toBe(true)
    })
    expect(qc.getQueryState(['pty', 'other'])?.isInvalidated).toBe(false)
    bridge.close()
  })
})
