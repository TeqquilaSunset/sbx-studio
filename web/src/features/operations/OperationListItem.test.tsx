// Тесты пункта списка операций: у идущей операции кольцо прогресса,
// у законченной — значок результата (12.8, T-3.12.13).

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'

import { api } from '@/shared/api'
import type { Operation } from '@/shared/api/contracts'

import { OperationListItem } from './OperationListItem'

function renderWithClient(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

function operation(patch: Partial<Operation>): Operation {
  return {
    id: 'op-test',
    type: 'image.render',
    status: 'succeeded',
    title: { code: 'op.image.render', params: { name: 'demo:1' } },
    object: 'demo:1',
    queueClass: 'build',
    createdAt: '2026-12-14T09:00:00.000Z',
    startedAt: '2026-12-14T09:00:01.000Z',
    finishedAt: '2026-12-14T09:05:00.000Z',
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
    ...patch,
  }
}

describe('OperationListItem — значок операции', () => {
  it('у идущей операции с прогрессом — кольцо с дугой, без значка результата', () => {
    const { container } = renderWithClient(
      <OperationListItem
        operation={operation({
          status: 'running',
          finishedAt: null,
          progress: { done: 3, total: 10, unit: 'шагов' },
        })}
      />,
    )

    const ring = container.querySelector('.sbx-ring')
    expect(ring).not.toBeNull()
    expect(ring?.querySelectorAll('circle')).toHaveLength(2)
    expect(
      container.querySelector(
        '.sbx-op-mark[data-status="succeeded"], .sbx-op-mark[data-status="failed"], .sbx-op-mark[data-status="interrupted"]',
      ),
    ).toBeNull()
  })

  it('у идущей операции без прогресса — вращающийся сектор', () => {
    const { container } = renderWithClient(
      <OperationListItem
        operation={operation({ status: 'running', finishedAt: null })}
      />,
    )

    const ring = container.querySelector('.sbx-ring')
    expect(ring).not.toBeNull()
    expect(ring).toHaveAttribute('data-indeterminate', 'true')
  })

  it('в очереди — пустое серое кольцо без вращения', () => {
    const { container } = renderWithClient(
      <OperationListItem
        operation={operation({ status: 'queued', finishedAt: null })}
      />,
    )

    const ring = container.querySelector('.sbx-ring')
    expect(ring).not.toBeNull()
    expect(ring).not.toHaveAttribute('data-indeterminate')
    expect(ring?.querySelectorAll('circle')).toHaveLength(1)
  })

  it.each([
    ['succeeded', 'success'],
    ['failed', 'danger'],
    ['interrupted', 'warning'],
  ] as const)(
    'у законченной операции %s — значок результата тона %s',
    (status, tone) => {
      const { container } = renderWithClient(
        <OperationListItem operation={operation({ status })} />,
      )

      expect(container.querySelector('.sbx-ring')).toBeNull()
      const mark = container.querySelector('.sbx-op-mark')
      expect(mark).not.toBeNull()
      expect(mark).toHaveAttribute('data-status', status)
      expect(mark).toHaveAttribute('data-tone', tone)
    },
  )
})

describe('OperationListItem — отмена операции (T-3.13.53)', () => {
  it.each(['queued', 'running'] as const)(
    'у очереди и идущей отменяемой операции — кнопка «Отменить»',
    (status) => {
      renderWithClient(
        <OperationListItem
          operation={operation({
            status,
            finishedAt: null,
            cancellable: true,
          })}
        />,
      )

      expect(
        screen.getByRole('button', {
          name: 'Отменить операцию Предпросмотр рендера demo:1',
        }),
      ).toBeInTheDocument()
    },
  )

  it('у прерывающейся операции кнопки отмены нет', () => {
    renderWithClient(
      <OperationListItem
        operation={operation({
          status: 'cancelling',
          finishedAt: null,
          cancellable: true,
        })}
      />,
    )

    expect(
      screen.queryByRole('button', {
        name: 'Отменить операцию Предпросмотр рендера demo:1',
      }),
    ).not.toBeInTheDocument()
  })

  it('у неуменяемой операции кнопки отмены нет', () => {
    renderWithClient(
      <OperationListItem
        operation={operation({
          status: 'running',
          finishedAt: null,
          cancellable: false,
        })}
      />,
    )

    expect(
      screen.queryByRole('button', {
        name: 'Отменить операцию Предпросмотр рендера demo:1',
      }),
    ).not.toBeInTheDocument()
  })

  it('отмена очереди подаёт существующий запрос отмены', async () => {
    const user = userEvent.setup()
    const cancel = vi
      .spyOn(api, 'cancelOperation')
      .mockResolvedValue(operation({ status: 'queued', cancellable: false }))
    renderWithClient(
      <OperationListItem
        operation={operation({
          status: 'queued',
          finishedAt: null,
          cancellable: true,
        })}
      />,
    )

    await user.click(
      screen.getByRole('button', {
        name: 'Отменить операцию Предпросмотр рендера demo:1',
      }),
    )
    expect(cancel).toHaveBeenCalledWith('op-test')
    vi.restoreAllMocks()
  })

  it('сбой отмены показывает «Не удалось отменить операцию» и причину', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'cancelOperation').mockRejectedValue(
      new Error('network down'),
    )
    renderWithClient(
      <OperationListItem
        operation={operation({
          status: 'running',
          finishedAt: null,
          cancellable: true,
        })}
      />,
    )

    await user.click(
      screen.getByRole('button', {
        name: 'Отменить операцию Предпросмотр рендера demo:1',
      }),
    )

    expect(
      await screen.findByText('Не удалось отменить операцию'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
    vi.restoreAllMocks()
  })
})

describe('OperationListItem — причина провала (T-3.13.54)', () => {
  const failure = {
    code: 'render.kit_invalid',
    params: { name: 'alpine-tools:0.3' },
    technical: 'own kit check found 1 issue(s)',
    details: [],
    hints: [],
    output: '',
  }

  it('переводит код ошибки, прячет техническую строку под раскрытием', async () => {
    const user = userEvent.setup()
    const { container } = renderWithClient(
      <OperationListItem
        operation={operation({
          status: 'failed',
          params: { name: 'demo:1' },
          error: failure,
        })}
      />,
    )

    expect(
      screen.getByText('Проверка кита alpine-tools:0.3 нашла проблемы'),
    ).toBeInTheDocument()
    const details = container.querySelector('details')
    expect(details).not.toBeNull()
    expect(details?.open).toBe(false)
    await user.click(screen.getByText('Технические подробности'))
    expect(details?.open).toBe(true)
    expect(
      screen.getByText('own kit check found 1 issue(s)'),
    ).toBeInTheDocument()
  })

  it('предлагает действия «Открыть» и «Повторить»', async () => {
    const user = userEvent.setup()
    const onOpen = vi.fn()
    const repeat = vi
      .spyOn(api, 'repeatOperation')
      .mockResolvedValue(operation({ id: 'op-repeat' }))
    renderWithClient(
      <OperationListItem
        operation={operation({
          id: 'op-fail',
          status: 'failed',
          params: { name: 'demo:1' },
          error: failure,
        })}
        onOpen={onOpen}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Открыть' }))
    expect(onOpen).toHaveBeenCalledWith('op-fail')
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(repeat).toHaveBeenCalledWith('op-fail', undefined)
    vi.restoreAllMocks()
  })

  it('не-API сбой повтора показывает причину', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'repeatOperation').mockRejectedValue(
      new Error('network down'),
    )
    renderWithClient(
      <OperationListItem
        operation={operation({
          id: 'op-fail',
          status: 'failed',
          params: { name: 'demo:1' },
          error: failure,
        })}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Повторить' }))

    expect(
      await screen.findByText(
        'Неизвестная ошибка — подробности в журнале операций',
      ),
    ).toBeInTheDocument()
    vi.restoreAllMocks()
  })
})
