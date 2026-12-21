// Тесты выбора папки (FR-SBX-03, 10.61): в окне приложения с мостом папку
// выбирает системный диалог проводника; без моста (вкладка браузера, старая
// сборка оболочки) и при отказе моста — свой браузер каталогов.

import type { ComponentProps } from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { api } from '@/shared/api'
import { resetMockSettings } from '@/shared/api/mock/mock-api'
import { FolderPicker } from './FolderPicker'

function installBridge(selectDirectory: ReturnType<typeof vi.fn> | undefined) {
  Object.defineProperty(window, 'sbxDesktop', {
    configurable: true,
    value: {
      version: '0.2.0',
      platform: 'win32',
      electronVersion: '45.7.0',
      ...(selectDirectory ? { selectDirectory } : {}),
    },
  })
}

function mockBrowse() {
  return vi.spyOn(api, 'browseDirectories').mockResolvedValue({
    path: 'C:/',
    parent: null,
    entries: [
      { name: 'work', path: 'C:/work', kind: 'dir', hasManifest: false },
    ],
  })
}

function renderPicker(
  props: Partial<ComponentProps<typeof FolderPicker>> = {},
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const onChoose = vi.fn()
  const onClose = vi.fn()
  render(
    <QueryClientProvider client={client}>
      <FolderPicker open onChoose={onChoose} onClose={onClose} {...props} />
    </QueryClientProvider>,
  )
  return { onChoose, onClose }
}

afterEach(() => {
  resetMockSettings()
  vi.restoreAllMocks()
  delete window.sbxDesktop
})

describe('FolderPicker (T-3.11.3)', () => {
  it('без моста открывает свой браузер каталогов', async () => {
    const browse = mockBrowse()
    renderPicker()
    const dialog = await screen.findByRole('dialog', { name: 'Выбор папки' })
    await waitFor(() => expect(browse).toHaveBeenCalledTimes(1))
    expect(
      await within(dialog).findByRole('button', { name: 'work' }),
    ).toBeInTheDocument()
  })

  it('с мостом вызывает системный диалог один раз и отдаёт выбранную папку', async () => {
    const selectDirectory = vi.fn().mockResolvedValue('C:/chosen')
    installBridge(selectDirectory)
    const browse = mockBrowse()
    const { onChoose, onClose } = renderPicker({ initialPath: ' C:/start ' })

    await waitFor(() => expect(onChoose).toHaveBeenCalledWith('C:/chosen'))
    // Заголовок и стартовая папка поля — в системный диалог
    expect(selectDirectory).toHaveBeenCalledTimes(1)
    expect(selectDirectory).toHaveBeenCalledWith({
      title: 'Выбор папки',
      defaultPath: 'C:/start',
    })
    expect(onClose).not.toHaveBeenCalled()
    // Свой диалог не открывался
    expect(screen.queryByRole('dialog', { name: 'Выбор папки' })).toBeNull()
    expect(browse).not.toHaveBeenCalled()
  })

  it('отмена системного диалога закрывает выбор без папки', async () => {
    installBridge(vi.fn().mockResolvedValue(null))
    const { onChoose, onClose } = renderPicker()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(onChoose).not.toHaveBeenCalled()
  })

  it('отказ моста откатывает к своему браузеру каталогов', async () => {
    const selectDirectory = vi
      .fn()
      .mockRejectedValue(new Error('bridge failed'))
    installBridge(selectDirectory)
    mockBrowse()
    const { onChoose } = renderPicker()
    const dialog = await screen.findByRole('dialog', { name: 'Выбор папки' })
    await userEvent.setup().click(
      await within(dialog).findByRole('button', {
        name: 'Выбрать эту папку',
      }),
    )
    expect(onChoose).toHaveBeenCalledWith('C:/')
    // Повторных вызовов моста после отказа нет
    expect(selectDirectory).toHaveBeenCalledTimes(1)
  })

  it('устаревшая сборка оболочки без метода: свой браузер каталогов', async () => {
    installBridge(undefined)
    mockBrowse()
    renderPicker()
    expect(
      await screen.findByRole('dialog', { name: 'Выбор папки' }),
    ).toBeInTheDocument()
  })
})
