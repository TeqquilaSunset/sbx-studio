// Тесты сведения тем (сводка каркаса, п. 1): тема, акцент и язык с сервера
// применяются один раз после первой загрузки настроек; до ответа действуют
// тема index.html и язык ОС; «auto» разрешается в язык ОС (NFR-L10N-01).

import { render, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it } from 'vitest'

import '@/app/i18n'
import { i18n } from '@/app/i18n'
import { api } from '@/shared/api'
import { resetMockSettings } from '@/shared/api/mock/mock-api'
import { ThemeProvider } from '@/shared/lib/theme-context'
import { ApplyAppearance } from './ApplyAppearance'
import { queryKeys } from '@/shared/api/events'

function renderWith(client: QueryClient) {
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <ApplyAppearance />
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

function makeClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

/** Подменяет navigator.language на время проверки (jsdom — только чтение) */
function withNavigatorLanguage(language: string, run: () => Promise<void>) {
  const original = navigator.language
  Object.defineProperty(navigator, 'language', {
    value: language,
    configurable: true,
  })
  return run().finally(() => {
    Object.defineProperty(navigator, 'language', {
      value: original,
      configurable: true,
    })
  })
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.accent
  document.documentElement.lang = 'ru'
})

describe('ApplyAppearance (сведение тем)', () => {
  it('применяет тему, акцент и язык из настроек ядра', async () => {
    await api.patchSettings({ theme: 'dark', accent: 'plum', language: 'en' })
    renderWith(makeClient())

    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe('dark')
      expect(document.documentElement.dataset.accent).toBe('plum')
      expect(document.documentElement.lang).toBe('en')
    })
  })

  it('до ответа сервера действует загрузочное значение из index.html', async () => {
    await api.patchSettings({ theme: 'dark' })
    delete document.documentElement.dataset.theme
    delete document.documentElement.dataset.accent
    renderWith(makeClient())
    // Настройки ещё не пришли: атрибуты — загрузочные (system → светлая
    // в тестовой среде), а не серверные
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.dataset.accent).toBe('blue')
  })

  it('language auto разрешается в язык ОС: английская ОС — английский', async () => {
    await api.patchSettings({ language: 'auto' })
    await withNavigatorLanguage('en-US', async () => {
      renderWith(makeClient())
      await waitFor(() => {
        expect(document.documentElement.lang).toBe('en')
        expect(i18n.language).toBe('en')
      })
    })
  })

  it('language auto разрешается в язык ОС: русская ОС — русский', async () => {
    await api.patchSettings({ language: 'auto' })
    await i18n.changeLanguage('en')
    await withNavigatorLanguage('ru-RU', async () => {
      renderWith(makeClient())
      await waitFor(() => {
        expect(document.documentElement.lang).toBe('ru')
        expect(i18n.language).toBe('ru')
      })
    })
  })

  it('явные ru и en в настройках побеждают язык ОС', async () => {
    await api.patchSettings({ language: 'en' })
    await withNavigatorLanguage('ru-RU', async () => {
      renderWith(makeClient())
      await waitFor(() => {
        expect(document.documentElement.lang).toBe('en')
        expect(i18n.language).toBe('en')
      })
    })
  })

  it('повторное обновление кеша не перебивает применённое', async () => {
    await api.patchSettings({ theme: 'dark' })
    const client = makeClient()
    renderWith(client)
    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe('dark')
    })

    // Кеш обновился уже после первого применения: повторного применения нет,
    // локального несохранённого состояния не остаётся
    const settings = await api.getSettings()
    client.setQueryData(queryKeys.settings, { ...settings, theme: 'light' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(document.documentElement.dataset.theme).toBe('dark')
  })
})
