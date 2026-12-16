// Тесты блока пароля сервера: генерация, показ по нажатию, копирование,
// замена и предупреждение места хранения.

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { api } from '@/shared/api'

import { PasswordBlock } from './PasswordBlock'

function mockClipboard(): ReturnType<typeof vi.fn> {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
  return writeText
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  vi.restoreAllMocks()
})

describe('PasswordBlock', () => {
  it('генерирует пароль и показывает предупреждение хранилища', async () => {
    const user = userEvent.setup()
    const ensure = vi.spyOn(api, 'ensurePassword').mockResolvedValue({
      source: 'memory',
      generated: true,
      warning: { code: 'profile.keyring_unavailable', params: {} },
    })
    render(<PasswordBlock profileId="demo" />)

    await user.click(screen.getByRole('button', { name: 'Сгенерировать' }))
    expect(ensure).toHaveBeenCalledWith('demo')
    expect(await screen.findByText('Пароль сгенерирован')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Хранилище учётных данных ОС недоступно — пароль сервера хранится только в памяти до перезапуска приложения',
      ),
    ).toBeInTheDocument()
  })

  it('показывает значение только по нажатию и скрывает обратно', async () => {
    const user = userEvent.setup()
    const show = vi.spyOn(api, 'showPassword').mockResolvedValue({
      value: 'show-me-value',
      source: 'keyring',
    })
    render(<PasswordBlock profileId="demo" />)

    expect(screen.queryByTestId('password-value')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Показать' }))
    expect(show).toHaveBeenCalledWith('demo')
    expect(await screen.findByText('show-me-value')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Скрыть' }))
    expect(screen.queryByText('show-me-value')).not.toBeInTheDocument()
  })

  it('копирует пароль в буфер и показывает уведомление', async () => {
    const user = userEvent.setup()
    const clipboardWrite = mockClipboard()
    vi.spyOn(api, 'showPassword').mockResolvedValue({
      value: 'copy-me-value',
      source: 'keyring',
    })
    render(<PasswordBlock profileId="demo" />)

    await user.click(screen.getByRole('button', { name: 'Копировать' }))
    await waitFor(() =>
      expect(clipboardWrite).toHaveBeenCalledWith('copy-me-value'),
    )
    expect(
      await screen.findByText('Пароль скопирован в буфер'),
    ).toBeInTheDocument()
  })

  it('заменяет пароль: своё значение и пустое поле — генерация', async () => {
    const user = userEvent.setup()
    const replace = vi
      .spyOn(api, 'replacePassword')
      .mockResolvedValueOnce({
        source: 'keyring',
        generated: false,
        warning: null,
      })
      .mockResolvedValueOnce({
        source: 'keyring',
        generated: true,
        warning: null,
      })
    render(<PasswordBlock profileId="demo" />)

    const field = screen.getByLabelText('Новый пароль')
    await user.type(field, 'new-secret')
    await user.click(screen.getByRole('button', { name: 'Заменить' }))
    expect(replace).toHaveBeenCalledWith('demo', 'new-secret')
    expect(await screen.findByText('Пароль заменён')).toBeInTheDocument()
    expect(field).toHaveValue('')

    await user.click(screen.getByRole('button', { name: 'Заменить' }))
    await waitFor(() => expect(replace).toHaveBeenCalledWith('demo', undefined))
    expect(await screen.findByText('Пароль сгенерирован')).toBeInTheDocument()
  })
})
