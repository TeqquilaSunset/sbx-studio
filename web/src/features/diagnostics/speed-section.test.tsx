// Тесты блока «Скорость записи» (T-3.6.3, FR-DIA-04): вердикт «Качается»
// и «Стоит» цветом и текстом, скорость/объём/время пробы, ошибка —
// карточкой, daemon.not_running — с кнопкой запуска демона.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { ApiError, api } from '@/shared/api'
import type { SystemStatus } from '@/shared/api/contracts'
import type { DiskSpeed } from '@/shared/api/domains/diagnostics'

import { SpeedSection } from './speed-section'

function status(): SystemStatus {
  return {
    version: '0.1.0',
    demo: false,
    pid: 1,
    port: 52341,
    startedAt: '2026-12-19T10:00:00.000Z',
    sbx: {
      clientVersion: 'v0.57.0',
      serverVersion: 'v0.57.0',
      daemonState: 'running',
    },
    warning: null,
    devOrigin: null,
  }
}

function speed(verdict: DiskSpeed['verdict']): DiskSpeed {
  return {
    checkedAt: '2026-12-19T10:00:00.000Z',
    bytesWritten: 33_554_432,
    elapsedMs: 850,
    bytesPerSecond: verdict === 'flowing' ? 39_475_800 : 512 * 1024,
    verdict,
    thresholdBytesPerSecond: 1_048_576,
  }
}

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const rootRoute = createRootRoute({ component: () => <SpeedSection /> })
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('SpeedSection (T-3.6.3, FR-DIA-04)', () => {
  it('успешный замер: скорость, объём, время и вердикт «Качается»', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    const measure = vi
      .spyOn(api, 'measureDiskSpeed')
      .mockResolvedValue(speed('flowing'))
    renderSection()

    const card = await screen.findByTestId('speed-card')
    expect(within(card).getByText('Скорость записи')).toBeInTheDocument()
    await user.click(within(card).getByRole('button', { name: 'Измерить' }))

    await waitFor(() => {
      expect(measure).toHaveBeenCalledTimes(1)
    })
    const result = await screen.findByTestId('speed-result')
    expect(within(result).getByTestId('speed-verdict')).toHaveTextContent(
      'Качается',
    )
    expect(within(result).getByTestId('speed-value')).toHaveTextContent(
      /Скорость записи/,
    )
    expect(within(result).getByText(/Объём пробы/)).toBeInTheDocument()
    expect(within(result).getByText(/Время пробы/)).toBeInTheDocument()
  })

  it('вердикт «Стоит» — проблема цветом и текстом', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'measureDiskSpeed').mockResolvedValue(speed('stalled'))
    renderSection()

    const card = await screen.findByTestId('speed-card')
    await user.click(within(card).getByRole('button', { name: 'Измерить' }))

    const result = await screen.findByTestId('speed-result')
    expect(within(result).getByTestId('speed-verdict')).toHaveTextContent(
      'Стоит',
    )
    expect(within(result).getByText(/проверьте диск/)).toBeInTheDocument()
  })

  it('ошибка замера — карточка с переведённой причиной', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'measureDiskSpeed').mockRejectedValue(
      new ApiError(503, {
        code: 'disk_speed.state_dir_unknown',
        params: {},
        technical: 'test: no state dir',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderSection()

    const card = await screen.findByTestId('speed-card')
    await user.click(within(card).getByRole('button', { name: 'Измерить' }))

    expect(
      await screen.findByText('Замер скорости не удался'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Не удалось найти каталог состояния sbx/),
    ).toBeInTheDocument()
  })

  it('daemon.not_running: кнопка запуска демона на месте', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'measureDiskSpeed').mockRejectedValue(
      new ApiError(503, {
        code: 'daemon.not_running',
        params: {},
        technical: 'test: daemon down',
        details: [],
        hints: [],
        output: '',
      }),
    )
    const daemonAction = vi.spyOn(api, 'daemonAction').mockResolvedValue({
      id: 'op-speed-daemon',
      type: 'system.daemon.start',
      status: 'succeeded',
      title: { code: 'op.system.daemon.start', params: {} },
      object: null,
      queueClass: null,
      createdAt: '2026-12-19T10:00:00.000Z',
      startedAt: '2026-12-19T10:00:00.000Z',
      finishedAt: '2026-12-19T10:00:01.000Z',
      steps: [
        {
          id: 'command',
          title: { code: 'step.daemon.command', params: {} },
          status: 'succeeded',
          detail: {},
          startedAt: '2026-12-19T10:00:00.000Z',
          finishedAt: '2026-12-19T10:00:01.000Z',
        },
      ],
      progress: null,
      cancellable: false,
      logSize: 0,
      logLines: 0,
      error: null,
    })
    renderSection()

    const card = await screen.findByTestId('speed-card')
    await user.click(within(card).getByRole('button', { name: 'Измерить' }))
    await user.click(
      await screen.findByRole('button', { name: 'Запустить демон' }),
    )
    await waitFor(() => {
      expect(daemonAction).toHaveBeenCalledWith('start')
    })
    expect(await screen.findByText('Демон sbx запущен')).toBeInTheDocument()
  })
})
