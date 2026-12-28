// Тесты кнопки отмены операции (СИСТ-3): сбой отмены показывается
// уведомлением с причиной, в том числе для не-API исключения.

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'

import { api } from '@/shared/api'
import type { Operation } from '@/shared/api/contracts'

import { OperationCancelButton } from './OperationCancelButton'

function operation(patch: Partial<Operation> = {}): Operation {
  return {
    id: 'op-test',
    type: 'image.render',
    status: 'running',
    title: { code: 'op.image.render', params: { name: 'demo:1' } },
    object: 'demo:1',
    queueClass: 'render',
    createdAt: '2026-12-28T10:00:00.000Z',
    startedAt: '2026-12-28T10:00:01.000Z',
    finishedAt: null,
    steps: [],
    progress: null,
    cancellable: true,
    logSize: 0,
    logLines: 0,
    error: null,
    ...patch,
  }
}

function renderButton() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <OperationCancelButton operation={operation()} />
    </QueryClientProvider>,
  )
}

describe('OperationCancelButton', () => {
  it('сбой отмены показывает «Не удалось отменить операцию» и причину', async () => {
    const user = userEvent.setup()
    const cancel = vi
      .spyOn(api, 'cancelOperation')
      .mockRejectedValue(new Error('network down'))

    renderButton()
    await user.click(screen.getByRole('button', { name: 'Отменить' }))

    expect(cancel).toHaveBeenCalledWith('op-test')
    expect(
      await screen.findByText('Не удалось отменить операцию'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
    vi.restoreAllMocks()
  })
})
