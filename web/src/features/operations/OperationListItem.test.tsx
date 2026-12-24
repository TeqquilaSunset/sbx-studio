// Тесты пункта списка операций: у идущей операции кольцо прогресса,
// у законченной — значок результата (12.8, T-3.12.13).

import { render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'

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
