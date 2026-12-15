// Тесты хука журнала демона (FR-DIA-03): хвост на 100 тысяч строк, новые
// строки по теме daemon.log без дублей, отсечение старых на 200 тысячах,
// пауза с буфером, очистка показа и флаг автопрокрутки.

import type { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import { DaemonLogEventBus, api } from '@/shared/api'
import type { EventBridge } from '@/shared/api'
import { BridgeContext } from '@/shared/api/bridge-context'
import type { DaemonLogTail } from '@/shared/api/contracts'

import {
  DAEMON_LOG_MAX_LINES,
  DAEMON_LOG_TAIL_LINES,
  useDaemonLog,
} from './use-daemon-log'

function tail(
  lines: Array<{ n: number; text: string }>,
  firstLine = lines[0]?.n ?? 1,
): DaemonLogTail {
  return { lines, firstLine, truncated: false }
}

function renderDaemonLog() {
  const daemonLogBus = new DaemonLogEventBus()
  const bridge = { daemonLogBus } as unknown as EventBridge
  const wrapper = ({ children }: { children: ReactNode }) => (
    <BridgeContext.Provider value={bridge}>{children}</BridgeContext.Provider>
  )
  const view = renderHook(() => useDaemonLog(), { wrapper })
  return { ...view, daemonLogBus }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useDaemonLog (FR-DIA-03)', () => {
  it('читает хвост на 100000 строк и добавляет события без дублей', async () => {
    const getTail = vi.spyOn(api, 'getDaemonLogTail').mockResolvedValue(
      tail([
        { n: 1, text: 'line one' },
        { n: 2, text: 'line two' },
      ]),
    )
    const { result, daemonLogBus } = renderDaemonLog()

    expect(result.current.loading).toBe(true)
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(getTail).toHaveBeenCalledWith(DAEMON_LOG_TAIL_LINES)
    expect(DAEMON_LOG_TAIL_LINES).toBe(100_000)
    expect(result.current.lines).toEqual([
      { n: 1, text: 'line one' },
      { n: 2, text: 'line two' },
    ])

    act(() => {
      daemonLogBus.publish({
        lines: [
          { n: 2, text: 'line two duplicate' },
          { n: 3, text: 'line three' },
          { n: 3, text: 'line three duplicate' },
        ],
      })
    })
    // Строки добавляются тактом (DAEMON_LOG_FLUSH_MS), а не по одному событию
    await waitFor(() =>
      expect(result.current.lines).toEqual([
        { n: 1, text: 'line one' },
        { n: 2, text: 'line two' },
        { n: 3, text: 'line three' },
      ]),
    )

    // Старый номер после очистки тоже не возвращается
    act(() => {
      daemonLogBus.publish({ lines: [{ n: 1, text: 'old line' }] })
    })
    expect(result.current.lines).toHaveLength(3)
  })

  it('события одного такта добавляются одной пачкой', async () => {
    vi.spyOn(api, 'getDaemonLogTail').mockResolvedValue(tail([]))
    const { result, daemonLogBus } = renderDaemonLog()
    await waitFor(() => expect(result.current.loading).toBe(false))

    act(() => {
      daemonLogBus.publish({ lines: [{ n: 1, text: 'a' }] })
    })
    act(() => {
      daemonLogBus.publish({ lines: [{ n: 2, text: 'b' }] })
    })
    // До такта показ не перестраивался
    expect(result.current.lines).toEqual([])
    await waitFor(() =>
      expect(result.current.lines.map((line) => line.n)).toEqual([1, 2]),
    )
  })

  it('пауза копит строки в буфере со счётчиком, продолжение добавляет', async () => {
    vi.spyOn(api, 'getDaemonLogTail').mockResolvedValue(
      tail([{ n: 10, text: 'line ten' }]),
    )
    const { result, daemonLogBus } = renderDaemonLog()
    await waitFor(() => expect(result.current.loading).toBe(false))

    act(() => result.current.pause())
    expect(result.current.paused).toBe(true)

    act(() => {
      daemonLogBus.publish({
        lines: [
          { n: 11, text: 'line eleven' },
          { n: 12, text: 'line twelve' },
        ],
      })
    })
    expect(result.current.lines).toHaveLength(1)
    expect(result.current.pending).toBe(2)

    // Повтор номера во время паузы счётчик не увеличивает
    act(() => {
      daemonLogBus.publish({ lines: [{ n: 11, text: 'again' }] })
    })
    expect(result.current.pending).toBe(2)

    act(() => result.current.resume())
    expect(result.current.paused).toBe(false)
    expect(result.current.pending).toBe(0)
    expect(result.current.lines.map((line) => line.n)).toEqual([10, 11, 12])
  })

  it('очистка очищает показ и буфер, следующие события продолжают приходить', async () => {
    vi.spyOn(api, 'getDaemonLogTail').mockResolvedValue(
      tail([
        { n: 1, text: 'one' },
        { n: 2, text: 'two' },
      ]),
    )
    const { result, daemonLogBus } = renderDaemonLog()
    await waitFor(() => expect(result.current.loading).toBe(false))

    act(() => result.current.clear())
    expect(result.current.lines).toEqual([])

    act(() => {
      daemonLogBus.publish({
        lines: [
          { n: 2, text: 'old' },
          { n: 3, text: 'new' },
        ],
      })
    })
    await waitFor(() =>
      expect(result.current.lines).toEqual([{ n: 3, text: 'new' }]),
    )

    // Очистка во время паузы сбрасывает и накопленный буфер
    act(() => result.current.pause())
    act(() => {
      daemonLogBus.publish({ lines: [{ n: 4, text: 'buffered' }] })
    })
    expect(result.current.pending).toBe(1)
    act(() => result.current.clear())
    expect(result.current.pending).toBe(0)
    act(() => result.current.resume())
    expect(result.current.lines).toEqual([])
  })

  it('держит не более 200 тысяч строк, старые отбрасываются', async () => {
    vi.spyOn(api, 'getDaemonLogTail').mockResolvedValue(tail([]))
    const { result, daemonLogBus } = renderDaemonLog()
    await waitFor(() => expect(result.current.loading).toBe(false))

    const extra = 5
    const incoming = Array.from(
      { length: DAEMON_LOG_MAX_LINES + extra },
      (_, index) => ({ n: index + 1, text: `line ${index + 1}` }),
    )
    act(() => {
      daemonLogBus.publish({ lines: incoming })
    })
    await waitFor(() => {
      expect(result.current.lines).toHaveLength(DAEMON_LOG_MAX_LINES)
      expect(result.current.lines[0]?.n).toBe(extra + 1)
      expect(result.current.lines.at(-1)?.n).toBe(DAEMON_LOG_MAX_LINES + extra)
    })
  }, 30_000)

  it('флаг автопрокрутки переключается', async () => {
    vi.spyOn(api, 'getDaemonLogTail').mockResolvedValue(tail([]))
    const { result } = renderDaemonLog()
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.autoScroll).toBe(true)
    act(() => result.current.setAutoScroll(false))
    expect(result.current.autoScroll).toBe(false)
  })
})
