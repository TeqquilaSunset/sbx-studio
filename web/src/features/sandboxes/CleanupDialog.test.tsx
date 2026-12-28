// Тесты диалога очистки остановленных песочниц (T-3.9.10, FR-SBX-12):
// предпросмотр с флажками, системная песочница защищена и недоступна,
// итог «Выбрано N», подтверждение с числом и подача sandbox.cleanup.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { ApiError, api } from '@/shared/api'
import type { CleanupPreview, Operation } from '@/shared/api/contracts'

import { CleanupDialog } from './CleanupDialog'

const PREVIEW: CleanupPreview = {
  items: [
    {
      name: 'dotnet10',
      agent: 'shell',
      status: 'stopped',
      image: 'sandbox-kit-assembled:f077',
      system: false,
      removable: true,
      reason: null,
    },
    {
      name: 'sbx-kit-builder',
      agent: 'sbx-kit-builder',
      status: 'stopped',
      image: '',
      system: true,
      removable: false,
      reason: null,
    },
  ],
}

function cleanupOperation(
  status: Operation['status'] = 'succeeded',
): Operation {
  return {
    id: 'op-cleanup-1',
    type: 'sandbox.cleanup',
    status,
    title: { code: 'op.sandbox.cleanup', params: {} },
    object: null,
    queueClass: 'sandbox',
    createdAt: '2026-12-16T10:00:00.000Z',
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt: '2026-12-16T10:00:01.000Z',
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function renderDialog(
  props: {
    onClose?: () => void
    onSubmitted?: (operation: Operation) => void
  } = {},
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const onClose = props.onClose ?? vi.fn()
  const onSubmitted = props.onSubmitted ?? vi.fn()
  render(
    <QueryClientProvider client={client}>
      <CleanupDialog open onClose={onClose} onSubmitted={onSubmitted} />
    </QueryClientProvider>,
  )
  return { onClose, onSubmitted }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('CleanupDialog (T-3.9.10)', () => {
  it('показывает таблицу, защищает системную песочницу и подаёт выбранные имена', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'cleanupPreview').mockResolvedValue(PREVIEW)
    const submit = vi
      .spyOn(api, 'submitCleanup')
      .mockResolvedValue(cleanupOperation())
    const { onClose, onSubmitted } = renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Очистка остановленных песочниц',
    })
    expect(await within(dialog).findByText('dotnet10')).toBeInTheDocument()
    expect(within(dialog).getByText('системная — защищена')).toBeInTheDocument()

    const systemCheckbox = within(dialog).getByRole('checkbox', {
      name: 'Выбрать песочницу sbx-kit-builder',
    })
    expect(systemCheckbox).toBeDisabled()
    const removableCheckbox = within(dialog).getByRole('checkbox', {
      name: 'Выбрать песочницу dotnet10',
    })
    expect(removableCheckbox).toBeEnabled()
    expect(within(dialog).getByText('Выбрано: 0')).toBeInTheDocument()

    await user.click(removableCheckbox)
    expect(within(dialog).getByText('Выбрано: 1')).toBeInTheDocument()

    const confirm = within(dialog).getByRole('button', { name: 'Очистить' })
    expect(confirm).toBeEnabled()
    await user.click(confirm)

    const confirmDialog = await screen.findByRole('dialog', {
      name: 'Очистить остановленные песочницы (1)?',
    })
    await user.click(
      within(confirmDialog).getByRole('button', { name: 'Очистить' }),
    )

    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith({ names: ['dotnet10'] }),
    )
    expect(onSubmitted).toHaveBeenCalledWith(cleanupOperation())
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('Ctrl+Enter открывает подтверждение только при выбранной песочнице', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'cleanupPreview').mockResolvedValue(PREVIEW)
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Очистка остановленных песочниц',
    })
    await within(dialog).findByText('dotnet10')
    dialog.focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(
      screen.queryByRole('dialog', {
        name: 'Очистить остановленные песочницы (1)?',
      }),
    ).toBeNull()

    await user.click(
      within(dialog).getByRole('checkbox', {
        name: 'Выбрать песочницу dotnet10',
      }),
    )
    dialog.focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(
      await screen.findByRole('dialog', {
        name: 'Очистить остановленные песочницы (1)?',
      }),
    ).toBeInTheDocument()
  })

  it('пустой предпросмотр: объяснение и кнопка очистки недоступна', async () => {
    vi.spyOn(api, 'cleanupPreview').mockResolvedValue({ items: [] })
    renderDialog()

    expect(
      await screen.findByText('Остановленных песочниц нет'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Очистить' })).toBeDisabled()
  })

  it('«Выбрать все доступные» выбирает доступных; строка переключается кликом по любому месту', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'cleanupPreview').mockResolvedValue(PREVIEW)
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Очистка остановленных песочниц',
    })
    await within(dialog).findByText('dotnet10')
    const removableCheckbox = within(dialog).getByRole('checkbox', {
      name: 'Выбрать песочницу dotnet10',
    })
    const systemCheckbox = within(dialog).getByRole('checkbox', {
      name: 'Выбрать песочницу sbx-kit-builder',
    })

    // «Выбрать все доступные» — системная остаётся невыбранной
    await user.click(
      within(dialog).getByRole('checkbox', { name: 'Выбрать все доступные' }),
    )
    expect(removableCheckbox).toBeChecked()
    expect(systemCheckbox).not.toBeChecked()
    expect(within(dialog).getByText('Выбрано: 1')).toBeInTheDocument()

    // Клик по строке (не по флажку) снимает выбор — одно переключение
    const row = within(dialog)
      .getByText('dotnet10')
      .closest('tr') as HTMLElement
    await user.click(within(row).getByText('shell'))
    expect(removableCheckbox).not.toBeChecked()
    expect(within(dialog).getByText('Выбрано: 0')).toBeInTheDocument()

    // Клик по флажку — тоже одно переключение
    await user.click(removableCheckbox)
    expect(removableCheckbox).toBeChecked()

    // Строка системной песочницы кликом не выбирается
    const systemRow = within(dialog)
      .getAllByText('sbx-kit-builder')[0]
      ?.closest('tr') as HTMLElement
    await user.click(within(systemRow).getByText('системная — защищена'))
    expect(systemCheckbox).not.toBeChecked()
  })

  it('только системные остановленные: пояснение вместо молча выключенного «Выбрать все доступные»', async () => {
    vi.spyOn(api, 'cleanupPreview').mockResolvedValue({
      items: [PREVIEW.items[1] as (typeof PREVIEW.items)[number]],
    })
    renderDialog()

    expect(
      await screen.findByText(
        'Удалять нечего: все остановленные песочницы — системные, они защищены.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('checkbox', { name: 'Выбрать все доступные' }),
    ).toBeNull()
    expect(
      screen.getByRole('checkbox', {
        name: 'Выбрать песочницу sbx-kit-builder',
      }),
    ).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Очистить' })).toBeDisabled()
  })

  it('ошибка sandbox.cleanup_failed показывается карточкой и оставляет предпросмотр', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'cleanupPreview').mockResolvedValue(PREVIEW)
    vi.spyOn(api, 'submitCleanup').mockRejectedValue(
      new ApiError(409, {
        code: 'sandbox.cleanup_failed',
        params: { failed: 1, total: 1 },
        technical: 'cleanup failed',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Очистка остановленных песочниц',
    })
    await within(dialog).findByText('dotnet10')
    await user.click(
      within(dialog).getByRole('checkbox', {
        name: 'Выбрать песочницу dotnet10',
      }),
    )
    await user.click(within(dialog).getByRole('button', { name: 'Очистить' }))
    const confirmDialog = await screen.findByRole('dialog', {
      name: 'Очистить остановленные песочницы (1)?',
    })
    await user.click(
      within(confirmDialog).getByRole('button', { name: 'Очистить' }),
    )

    expect(
      await screen.findByText('Очистить песочницы не удалось'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Не удалось удалить песочниц: 1 из 1'),
    ).toBeInTheDocument()
    // Предпросмотр снова открыт, таблица на месте
    expect(
      await screen.findByRole('dialog', {
        name: 'Очистка остановленных песочниц',
      }),
    ).toBeInTheDocument()
  })
})
