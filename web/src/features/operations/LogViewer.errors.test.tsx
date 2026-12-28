// Тесты сбоев журнала операции (T-3.13.55): «Повторить» после ошибки первой
// загрузки перезапускает чтение; «Скачать журнал» при сбое сети и пустом
// ответе показывает карточку ошибки.

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { api } from '@/shared/api'
import { BridgeContext, getBridge } from '@/shared/api/bridge-context'
import type { LogLine, Operation } from '@/shared/api/contracts'

import { LogViewer } from './LogViewer'

const operation: Operation = {
  id: 'op-log',
  type: 'image.render',
  status: 'running',
  title: { code: 'op.image.render', params: { name: 'demo:1' } },
  object: 'demo:1',
  queueClass: 'build',
  createdAt: '2026-12-14T09:00:00.000Z',
  startedAt: '2026-12-14T09:00:01.000Z',
  finishedAt: null,
  steps: [],
  progress: null,
  cancellable: false,
  logSize: 20,
  logLines: 1,
  error: null,
}

const line: LogLine = {
  line: 1,
  ts: '2026-12-14T09:00:02.000Z',
  stream: 'stdout',
  level: 'info',
  text: 'first log line',
}

function renderViewer() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  const bridge = getBridge(queryClient)
  render(
    <QueryClientProvider client={queryClient}>
      <BridgeContext.Provider value={bridge}>
        <LogViewer operationId="op-log" height={240} />
      </BridgeContext.Provider>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('LogViewer — сбои журнала (T-3.13.55)', () => {
  it('после ошибки первой загрузки «Повторить» перезапускает чтение', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getOperation').mockResolvedValue(operation)
    const logPage = vi
      .spyOn(api, 'logPage')
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValue({ lines: [line], next: 0 })
    renderViewer()

    expect(
      await screen.findByText('Не удалось загрузить данные'),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Повторить' }))

    expect(await screen.findByText('1 строка')).toBeInTheDocument()
    expect(logPage).toHaveBeenCalledTimes(2)
    expect(
      screen.queryByText('Не удалось загрузить данные'),
    ).not.toBeInTheDocument()
  })

  it('сбой сети при скачивании показывает карточку ошибки', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getOperation').mockResolvedValue(operation)
    vi.spyOn(api, 'logPage').mockResolvedValue({ lines: [line], next: 0 })
    vi.spyOn(api, 'logText').mockRejectedValue(new Error('network down'))
    renderViewer()
    await screen.findByText('1 строка')

    await user.click(screen.getByRole('button', { name: 'Скачать журнал' }))

    expect(
      await screen.findByText(
        'Не удалось получить журнал от ядра — проверьте соединение и повторите',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText('Не удалось скачать журнал')).toBeInTheDocument()
  })

  it('пустой ответ при скачивании показывает карточку ошибки', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getOperation').mockResolvedValue(operation)
    vi.spyOn(api, 'logPage').mockResolvedValue({ lines: [line], next: 0 })
    vi.spyOn(api, 'logText').mockResolvedValue('')
    renderViewer()
    await screen.findByText('1 строка')

    await user.click(screen.getByRole('button', { name: 'Скачать журнал' }))

    expect(
      await screen.findByText('Журнал операции пуст — скачивать нечего'),
    ).toBeInTheDocument()
  })
})
