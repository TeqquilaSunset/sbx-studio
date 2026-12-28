// Тесты диалога очистки места (T-3.6.2, FR-DIA-05): `sbx prune` не умеет
// адресную очистку, поэтому перечень показывается целиком без флажков по
// кандидатам; подтверждение второго класса — один флажок «Удалить
// перечисленное», операция подаётся со всем перечнем из предпросмотра.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { ApiError, api } from '@/shared/api'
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
  const onPreviewChanged = vi.fn()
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
        onPreviewChanged={onPreviewChanged}
      />
    </QueryClientProvider>,
  )
  return { onSubmitted, onClose, onPreviewChanged }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('DiskCleanupDialog', () => {
  it('перечень целиком без флажков по кандидатам; подтверждение — один флажок', async () => {
    const user = userEvent.setup()
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Очистка места',
    })
    for (const item of CANDIDATES) {
      expect(
        within(dialog).getByText(item.name, { exact: true }),
      ).toBeInTheDocument()
    }
    expect(dialog).toHaveTextContent('Будут удалены все перечисленные объекты.')
    // Флажков по кандидатам нет
    expect(
      dialog.querySelectorAll('[data-cleanup-name] input[type="checkbox"]'),
    ).toHaveLength(0)
    // Флажок подтверждения один — «Удалить перечисленное»
    const checkboxes = within(dialog).getAllByRole('checkbox')
    expect(checkboxes).toHaveLength(1)
    expect(checkboxes[0]).toHaveAccessibleName('Удалить перечисленное')

    const action = within(dialog).getByRole('button', { name: 'Очистить' })
    expect(action).toBeDisabled()
    await user.click(checkboxes[0]!)
    expect(action).toBeEnabled()
  })

  it('подтверждение подаёт операцию со всем перечнем из предпросмотра', async () => {
    const user = userEvent.setup()
    const submit = vi
      .spyOn(api, 'submitDiskCleanup')
      .mockResolvedValue(OPERATION)
    const { onSubmitted, onClose } = renderDialog()

    const dialog = await screen.findByRole('dialog', { name: 'Очистка места' })
    await user.click(
      within(dialog).getByRole('checkbox', { name: 'Удалить перечисленное' }),
    )
    await user.click(within(dialog).getByRole('button', { name: 'Очистить' }))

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

  it('Ctrl+Enter подтверждает только при отмеченном флажке', async () => {
    const user = userEvent.setup()
    const submit = vi
      .spyOn(api, 'submitDiskCleanup')
      .mockResolvedValue(OPERATION)
    renderDialog()

    const dialog = await screen.findByRole('dialog', { name: 'Очистка места' })
    dialog.focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(submit).not.toHaveBeenCalled()

    await user.click(
      within(dialog).getByRole('checkbox', { name: 'Удалить перечисленное' }),
    )
    dialog.focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith([
        'dotnet10',
        'sbx-kit-builder',
        'sbxstudio-build-opencode',
      ]),
    )
  })

  it('cleanup.preview_changed закрывает диалог и передаёт ошибку родителю', async () => {
    const user = userEvent.setup()
    const errorBody = {
      code: 'cleanup.preview_changed',
      params: { added: 1, removed: 2 },
      technical: 'test: preview changed',
      details: [],
      hints: [],
      output: '',
    }
    vi.spyOn(api, 'submitDiskCleanup').mockRejectedValue(
      new ApiError(400, errorBody),
    )
    const { onClose, onPreviewChanged } = renderDialog()

    const dialog = await screen.findByRole('dialog', { name: 'Очистка места' })
    await user.click(
      within(dialog).getByRole('checkbox', { name: 'Удалить перечисленное' }),
    )
    await user.click(within(dialog).getByRole('button', { name: 'Очистить' }))

    await waitFor(() => {
      expect(onPreviewChanged).toHaveBeenCalledWith(errorBody)
    })
    expect(onClose).toHaveBeenCalledOnce()
  })
})
