// Тесты просмотра журнала: окно виртуализации, фильтр, пауза с «+N новых»,
// догон по from после reset соединения, 100 тысяч строк

import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import type { LogLine, Operation } from '@/shared/api/contracts'

// vi.mock поднимается выше импортов — vitest это учитывает
vi.mock('@/shared/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api')>()
  const { createMockApi } = await import('@/shared/api/mock/mock-api')

  const total = 100_000
  const lines: LogLine[] = Array.from({ length: total }, (_, index) => ({
    line: index + 1,
    ts: '2026-12-14T10:00:00.000Z',
    stream: 'stdout',
    level:
      index % 10_000 === 0 ? 'warning' : index % 9_997 === 0 ? 'error' : 'info',
    text: `log line ${index + 1} payload`,
  }))

  const bigOperation: Operation = {
    id: 'big-log',
    type: 'image.render',
    status: 'succeeded',
    title: { code: 'op.image.render', params: { name: 'big:1' } },
    object: 'big:1',
    queueClass: 'build',
    createdAt: '2026-12-14T09:00:00.000Z',
    startedAt: '2026-12-14T09:00:01.000Z',
    finishedAt: '2026-12-14T09:05:00.000Z',
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 1,
    logLines: total,
    error: null,
  }

  const api = createMockApi({
    extraOperations: [bigOperation],
    extraLogs: { 'big-log': lines },
  })
  const originalLogPage = api.logPage.bind(api)
  const logPage = vi.fn(async (id: string, from: number, limit?: number) =>
    originalLogPage(id, from, limit),
  )
  ;(api as unknown as { logPage: typeof logPage }).logPage = logPage

  return { ...actual, api }
})

import { api } from '@/shared/api'
import { BridgeContext, getBridge } from '@/shared/api/bridge-context'
import { LogViewer } from './LogViewer'

// jsdom не делает раскладку: задаём области прокрутки журнала размеры,
// чтобы виртуализатор вычислил видимое окно
function giveScrollAreaSize() {
  const scrollArea = document.querySelector('.sbx-log-scroll')
  if (scrollArea) {
    Object.defineProperty(scrollArea, 'clientWidth', {
      value: 800,
      configurable: true,
    })
    Object.defineProperty(scrollArea, 'clientHeight', {
      value: 240,
      configurable: true,
    })
  }
}

function renderLogViewer() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  const bridge = getBridge(queryClient)
  const view = render(
    <QueryClientProvider client={queryClient}>
      <BridgeContext.Provider value={bridge}>
        <LogViewer operationId="big-log" height={240} />
      </BridgeContext.Provider>
    </QueryClientProvider>,
  )
  return { ...view, logBus: bridge.logBus }
}

describe('LogViewer', () => {
  it('100 тысяч строк: рендерится только видимое окно', async () => {
    const { container } = renderLogViewer()
    // Журнал дочитан постранично до конца; область прокрутки появилась —
    // задаём ей размеры для расчёта видимого окна
    await screen.findByText('100000 строк')
    giveScrollAreaSize()
    await screen.findByText('log line 1 payload')

    const renderedRows = container.querySelectorAll('[data-log-row]').length
    expect(renderedRows).toBeGreaterThan(0)
    expect(renderedRows).toBeLessThan(80)

    // Страницы запрашиваются порциями фиксированного размера
    const logPage = (api as unknown as { logPage: ReturnType<typeof vi.fn> })
      .logPage
    const firstCall = logPage.mock.calls[0] as unknown[] | undefined
    expect(firstCall?.[1]).toBe(0)
  }, 60_000)

  it('фильтр по тексту сужает список строк', async () => {
    const { container } = renderLogViewer()
    await screen.findByText('100000 строк')
    giveScrollAreaSize()
    const input = screen.getByRole('searchbox', {
      name: 'Фильтр строк журнала по тексту',
    })
    fireEvent.change(input, { target: { value: 'line 99999' } })

    await screen.findByText('1 строка')
    // Строка появляется в окне виртуализации после очередного замера
    await vi.waitFor(() => {
      const renderedRows = container.querySelectorAll('[data-log-row]').length
      expect(renderedRows).toBe(1)
    })
    expect(screen.getByText('log line 99999 payload')).toBeInTheDocument()
  }, 60_000)

  it('пауза копит строки со счётчиком «+N новых», продолжение догоняет', async () => {
    const user = userEvent.setup()
    const { logBus } = renderLogViewer()
    await screen.findByText('100000 строк')
    giveScrollAreaSize()
    const bus = logBus

    await user.click(screen.getByRole('button', { name: 'Пауза' }))

    bus.publishLog('big-log', {
      line: 100_001,
      ts: '2026-12-14T10:00:01.000Z',
      stream: 'stdout',
      level: 'info',
      text: 'delayed line one',
    })
    bus.publishLog('big-log', {
      line: 100_002,
      ts: '2026-12-14T10:00:02.000Z',
      stream: 'stdout',
      level: 'info',
      text: 'delayed line two',
    })

    expect(await screen.findByText('+2 новые строки')).toBeInTheDocument()
    // За паузой счётчик строк не изменился
    expect(screen.getByText('100000 строк')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Продолжить' }))
    // Продолжение догоняет: счётчик строк вырос на накопленные
    await screen.findByText('100002 строки')
  }, 60_000)

  it('после reset соединения журнал дочитывается с последней строки', async () => {
    const { logBus } = renderLogViewer()
    await screen.findByText('100000 строк')
    giveScrollAreaSize()
    const bus = logBus
    const logPage = (api as unknown as { logPage: ReturnType<typeof vi.fn> })
      .logPage
    logPage.mockClear()

    bus.publishResync()

    // Догон идёт по `from` — со строки, следующей за последней известной
    await vi.waitFor(() => {
      const calls = logPage.mock.calls as Array<[string, number, number?]>
      const refetch = calls.filter(([, from]) => from >= 100_001)
      expect(refetch.length).toBeGreaterThan(0)
      expect(refetch[0]?.[1]).toBe(100_001)
    })
  }, 60_000)
})
