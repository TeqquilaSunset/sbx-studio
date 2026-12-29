// Тесты блока прогресса операции хранилища (СИСТ-3): сбой отмены
// показывается уведомлением с причиной.

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'

import { api } from '@/shared/api'
import type { Operation } from '@/shared/api/contracts'

import { StoreOperationProgress } from './StoreOperationProgress'

const RUNNING: Operation = {
  id: 'op-store-1',
  type: 'store.fetch',
  status: 'running',
  title: { code: 'op.store.fetch', params: { image: 'dotnet10' } },
  object: 'corp-nexus',
  queueClass: 'store:corp-nexus',
  createdAt: '2026-12-28T10:00:00.000Z',
  startedAt: '2026-12-28T10:00:01.000Z',
  finishedAt: null,
  steps: [],
  progress: null,
  cancellable: true,
  logSize: 0,
  logLines: 0,
  error: null,
}

describe('StoreOperationProgress', () => {
  it('сбой отмены показывает «Не удалось отменить операцию» и причину', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'cancelOperation').mockRejectedValue(
      new Error('network down'),
    )
    const client = new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    })
    render(
      <QueryClientProvider client={client}>
        <StoreOperationProgress
          operation={RUNNING}
          stepsLabel="Шаги операции"
        />
      </QueryClientProvider>,
    )

    await user.click(screen.getByRole('button', { name: 'Отменить' }))

    expect(
      await screen.findByText('Не удалось отменить операцию'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
    vi.restoreAllMocks()
  })
})
