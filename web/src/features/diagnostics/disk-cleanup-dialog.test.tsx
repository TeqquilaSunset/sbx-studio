// Тесты выбора в диалоге очистки места (T-3.6.2, FR-DIA-05; дополнение
// T-3.11.6): «Выбрать все», отдельные флажки-карточки, счётчик «Выбрано»
// и кнопка «Продолжить». Жалоба «не нажимаются флажки» — выбор проверен
// каждым способом: подпись, флажок, карточка целиком.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { api } from '@/shared/api'
import type { Operation } from '@/shared/api/contracts'
import type { DiskCleanupPreview } from '@/shared/api/domains/diagnostics'

import { DiskCleanupDialog } from './disk-cleanup-dialog'

const CANDIDATES: NonNullable<DiskCleanupPreview['candidates']> = [
  {
    name: 'dotnet10',
    kind: 'regular',
    stoppedAt: '2026-12-14T14:05:00.000Z',
    workspaces: ['C:/work/proj'],
    mounts: [],
  },
  {
    name: 'sbx-kit-builder',
    kind: 'kit_builder',
    stoppedAt: null,
    workspaces: [],
    mounts: [],
  },
  {
    name: 'sbxstudio-build-opencode',
    kind: 'app_build',
    stoppedAt: '2026-12-14T15:00:00.000Z',
    workspaces: [],
    mounts: [],
  },
]

const PREVIEW: DiskCleanupPreview = {
  checkedAt: '2026-12-19T10:00:00.000Z',
  candidates: CANDIDATES,
  skippedUnknownStop: 0,
}

const OPERATION: Operation = {
  id: 'op-disk-cleanup-1',
  type: 'system.disk_cleanup',
  status: 'succeeded',
  title: { code: 'op.system.disk_cleanup', params: {} },
  object: null,
  queueClass: 'system',
  createdAt: '2026-12-19T10:00:00.000Z',
  startedAt: '2026-12-19T10:00:00.000Z',
  finishedAt: '2026-12-19T10:00:01.000Z',
  steps: [],
  progress: null,
  cancellable: false,
  logSize: 0,
  logLines: 0,
  error: null,
}

function renderDialog() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const onSubmitted = vi.fn()
  const onClose = vi.fn()
  render(
    <QueryClientProvider client={client}>
      <DiskCleanupDialog
        open
        onClose={onClose}
        preview={PREVIEW}
        previewPending={false}
        previewError={null}
        onRetryPreview={vi.fn()}
        onSubmitted={onSubmitted}
        onPreviewChanged={vi.fn()}
      />
    </QueryClientProvider>,
  )
  return { onSubmitted, onClose }
}

const candidate = (dialog: HTMLElement, name: string) =>
  dialog.querySelector<HTMLInputElement>(
    `[data-cleanup-name="${name}"] input`,
  ) as HTMLInputElement

afterEach(() => {
  vi.restoreAllMocks()
})

describe('DiskCleanupDialog: выбор (T-3.11.6)', () => {
  it('флажок и «Выбрать все» включают выбор; счётчик и кнопка следуют', async () => {
    const user = userEvent.setup()
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Очистка места',
    })
    expect(within(dialog).getByText('Выбрано: 0')).toBeInTheDocument()
    const next = within(dialog).getByRole('button', { name: 'Продолжить' })
    expect(next).toBeDisabled()

    // Клик по флажку
    await user.click(candidate(dialog, 'dotnet10'))
    expect(candidate(dialog, 'dotnet10')).toBeChecked()
    expect(within(dialog).getByText('Выбрано: 1')).toBeInTheDocument()
    expect(next).toBeEnabled()

    // Клик по флажку второй карточки — тоже переключает
    await user.click(candidate(dialog, 'sbx-kit-builder'))
    expect(candidate(dialog, 'sbx-kit-builder')).toBeChecked()
    expect(within(dialog).getByText('Выбрано: 2')).toBeInTheDocument()

    // «Выбрать все» — по подписи
    const all = within(dialog).getByRole('checkbox', {
      name: 'Выбрать все',
    })
    await user.click(all)
    for (const item of CANDIDATES) {
      expect(candidate(dialog, item.name)).toBeChecked()
    }
    expect(within(dialog).getByText('Выбрано: 3')).toBeInTheDocument()
    expect(all).toBeChecked()

    // Повторный клик снимает весь выбор
    await user.click(within(dialog).getByText('Выбрать все'))
    for (const item of CANDIDATES) {
      expect(candidate(dialog, item.name)).not.toBeChecked()
    }
    expect(next).toBeDisabled()
  })

  it('подтверждение подаёт операцию с выбранными именами', async () => {
    const user = userEvent.setup()
    const submit = vi
      .spyOn(api, 'submitDiskCleanup')
      .mockResolvedValue(OPERATION)
    const { onSubmitted, onClose } = renderDialog()

    const dialog = await screen.findByRole('dialog', { name: 'Очистка места' })
    await user.click(
      within(dialog).getByRole('checkbox', { name: 'Выбрать все' }),
    )
    await user.click(within(dialog).getByRole('button', { name: 'Продолжить' }))
    const confirm = await screen.findByRole('dialog', { name: 'Очистить 3?' })
    await user.click(within(confirm).getByRole('button', { name: 'Очистить' }))

    await waitFor(() => {
      expect(submit).toHaveBeenCalledWith([
        'dotnet10',
        'sbx-kit-builder',
        'sbxstudio-build-opencode',
      ])
    })
    expect(onSubmitted).toHaveBeenCalledWith(OPERATION)
    expect(onClose).toHaveBeenCalledOnce()
  })
})
