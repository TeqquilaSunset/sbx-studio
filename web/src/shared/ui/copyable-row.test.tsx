import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, vi, describe, expect, it } from 'vitest'

import '@/app/i18n'

import ruCommon from '@/locales/ru/common.json'
import ruUi from '@/locales/ru/ui.json'
import { CopyableRow } from '@/shared/ui/copyable-row'

function stubClipboard(): ReturnType<typeof vi.fn> {
  const writeText = vi.fn<(text: string) => Promise<void>>()
  writeText.mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
  return writeText
}

describe('CopyableRow', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'clipboard')
  })

  it('значение моноширинно и кнопка копирования с именем', () => {
    stubClipboard()
    render(<CopyableRow value={ruUi.copyable.command} />)
    expect(screen.getByText(ruUi.copyable.command)).toHaveClass('font-mono')
    expect(
      screen.getByRole('button', { name: ruCommon.actions.copy }),
    ).toBeInTheDocument()
  })

  it('копирование пишет значение и подтверждает словом', async () => {
    const user = userEvent.setup()
    const writeText = stubClipboard()
    render(<CopyableRow value={ruUi.copyable.command} />)
    await user.click(
      screen.getByRole('button', { name: ruCommon.actions.copy }),
    )
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(ruUi.copyable.command)
    })
    expect(screen.getByText(ruUi.copyable.copied)).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(ruUi.copyable.copied)
  })

  it('маска скрывает значение до показа; показ переключается', async () => {
    const user = userEvent.setup()
    stubClipboard()
    render(<CopyableRow value={ruUi.copyable.secret} masked />)
    expect(screen.getByText('••••••••')).toBeInTheDocument()
    expect(screen.queryByText(ruUi.copyable.secret)).toBeNull()
    await user.click(
      screen.getByRole('button', { name: ruCommon.actions.show }),
    )
    expect(screen.getByText(ruUi.copyable.secret)).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: ruCommon.actions.hide }),
    ).toHaveAttribute('aria-pressed', 'true')
  })

  it('копируется целиком, даже пока маска скрыта', async () => {
    const user = userEvent.setup()
    const writeText = stubClipboard()
    render(<CopyableRow value={ruUi.copyable.secret} masked />)
    await user.click(
      screen.getByRole('button', { name: ruCommon.actions.copy }),
    )
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(ruUi.copyable.secret)
    })
  })

  it('на кнопках копирования и показа виден фокус', async () => {
    const user = userEvent.setup()
    stubClipboard()
    render(<CopyableRow value={ruUi.copyable.address} masked />)
    await user.tab()
    expect(
      screen.getByRole('button', { name: ruCommon.actions.copy }),
    ).toHaveFocus()
    await user.tab()
    expect(
      screen.getByRole('button', { name: ruCommon.actions.show }),
    ).toHaveFocus()
  })

  it('при отказе буфера показывает уведомление и выделяет значение', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn<(text: string) => Promise<void>>()
    writeText.mockRejectedValue(new Error('denied'))
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    const execCommand = vi.fn(() => false)
    Object.defineProperty(document, 'execCommand', {
      value: execCommand,
      configurable: true,
    })
    try {
      render(<CopyableRow value={ruUi.copyable.command} />)
      await user.click(
        screen.getByRole('button', { name: ruCommon.actions.copy }),
      )
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent(
          ruCommon.actions.copyFailed,
        )
      })
      expect(screen.queryByRole('status')).toBeNull()
      expect(window.getSelection()?.toString()).toBe(ruUi.copyable.command)
    } finally {
      Reflect.deleteProperty(document, 'execCommand')
    }
  })
})
