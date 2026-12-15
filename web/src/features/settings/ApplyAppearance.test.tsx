// Тесты сведения тем (сводка каркаса, п. 1): тема, акцент и язык с сервера
// применяются один раз после первой загрузки настроек; до ответа действуют
// атрибуты index.html; «auto» язык интерфейса не трогает.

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

  it('language auto не меняет язык интерфейса', async () => {
    await api.patchSettings({ language: 'auto' })
    document.documentElement.lang = 'en'
    const before = i18n.language
    renderWith(makeClient())
    // Применение настроек не трогает язык: авто — оставить загрузочный
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(document.documentElement.lang).toBe('en')
    expect(i18n.language).toBe(before)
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
