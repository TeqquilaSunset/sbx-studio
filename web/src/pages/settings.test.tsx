// Тесты экрана настроек (T-1.8.1): группы, мгновенное применение
// оформления, библиотеки (добавить, сделать текущей, переименовать, убрать),
// ошибка сохранения — карточка и введённое не теряется.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import { i18n } from '@/app/i18n'
import { api, ApiError } from '@/shared/api'
import { resetMockSettings } from '@/shared/api/mock/mock-api'
import { ThemeProvider } from '@/shared/lib/theme-context'
import { SettingsPage } from '@/pages/settings'

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <SettingsPage />
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.accent
  vi.restoreAllMocks()
})

describe('SettingsPage (T-1.8.1)', () => {
  it('показывает группы: оформление, библиотеки, сервер', async () => {
    renderPage()
    expect(
      screen.getByRole('heading', { name: 'Настройки приложения' }),
    ).toBeInTheDocument()
    expect(
      await screen.findByRole('heading', { name: 'Оформление' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Библиотеки образов' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Сервер' })).toBeInTheDocument()
    // Библиотека из настроек заглушки в таблице
    expect(await screen.findByText('Демо-библиотека')).toBeInTheDocument()
  })

  it('тема и акцент применяются сразу и сохраняются в настройках', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByRole('radio', { name: 'Тёмная' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    await waitFor(async () => {
      expect((await api.getSettings()).theme).toBe('dark')
    })

    await user.click(screen.getByRole('radio', { name: 'Слива' }))
    expect(document.documentElement.dataset.accent).toBe('plum')
    await waitFor(async () => {
      expect((await api.getSettings()).accent).toBe('plum')
    })
  })

  it('язык меняется без перезагрузки и сохраняется', async () => {
    const user = userEvent.setup()
    renderPage()

    await screen.findByRole('heading', { name: 'Оформление' })
    await user.selectOptions(screen.getByLabelText('Язык'), 'en')
    expect(document.documentElement.lang).toBe('en')
    // Словарь переключился: заголовок раздела на английском
    expect(
      await screen.findByRole('heading', { name: 'Appearance' }),
    ).toBeInTheDocument()
    await waitFor(async () => {
      expect((await api.getSettings()).language).toBe('en')
    })
  })

  it('библиотека добавляется и делается текущей', async () => {
    const user = userEvent.setup()
    renderPage()

    await screen.findByText('Демо-библиотека')
    await user.type(screen.getByLabelText('Папка'), 'C:/new/library')
    await user.click(screen.getByRole('button', { name: 'Создать новую' }))
    // Новая запись появилась в таблице
    expect(await screen.findByText('library')).toBeInTheDocument()
    await waitFor(async () => {
      const settings = await api.getSettings()
      expect(settings.libraries).toHaveLength(2)
      expect(settings.libraries?.at(-1)?.path).toBe('C:/new/library')
      // Имя по умолчанию — имя папки
      expect(settings.libraries?.at(-1)?.name).toBe('library')
    })

    // Сделать текущей
    await user.click(
      screen.getByRole('button', {
        name: 'Сделать текущей библиотеку library',
      }),
    )
    await waitFor(async () => {
      expect((await api.getSettings()).currentLibrary).toMatch(/^lib-/)
    })
  })

  it('переименование и удаление из списка: файлы не трогаются', async () => {
    const user = userEvent.setup()
    renderPage()

    await screen.findByText('Демо-библиотека')

    // Переименование: диалог с полем, значением по умолчанию
    await user.click(
      screen.getByRole('button', {
        name: 'Переименовать библиотеку Демо-библиотека',
      }),
    )
    const dialog = screen.getByRole('dialog')
    const input = within(dialog).getByLabelText('Имя библиотеки')
    expect(input).toHaveValue('Демо-библиотека')
    await user.clear(input)
    await user.type(input, 'Основная')
    await user.click(
      within(dialog).getByRole('button', { name: 'Переименовать' }),
    )
    expect(await screen.findByText('Основная')).toBeInTheDocument()
    await waitFor(async () => {
      const settings = await api.getSettings()
      expect(settings.libraries?.at(0)?.name).toBe('Основная')
    })

    // Удаление из списка: подтверждение с перечнем
    await user.click(
      screen.getByRole('button', {
        name: 'Убрать библиотеку Основная из списка',
      }),
    )
    const confirm = screen.getByRole('dialog')
    expect(
      within(confirm).getByText('файлы библиотеки на диске не трогаются'),
    ).toBeInTheDocument()
    await user.click(within(confirm).getByRole('button', { name: 'Убрать' }))
    await waitFor(async () => {
      expect(screen.queryByText('Основная')).not.toBeInTheDocument()
    })
    await waitFor(async () => {
      expect((await api.getSettings()).libraries).toHaveLength(0)
    })
  })

  it('ошибка сохранения: карточка ошибки, введённое не теряется', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'patchSettings').mockRejectedValueOnce(
      new ApiError(400, {
        code: 'settings.invalid',
        technical: 'settings update failed validation',
        details: [],
        hints: [],
      }),
    )
    renderPage()

    await screen.findByText('Демо-библиотека')
    await user.type(screen.getByLabelText('Папка'), 'C:/broken/library')
    await user.click(
      screen.getByRole('button', { name: 'Подключить существующую' }),
    )

    // Карточка ошибки с кодом от ядра
    expect(
      await screen.findByText('Изменение не сохранено'),
    ).toBeInTheDocument()
    expect(screen.getByText('settings.invalid')).toBeInTheDocument()
    // Введённое осталось в форме
    expect(screen.getByLabelText('Папка')).toHaveValue('C:/broken/library')
  })
})
