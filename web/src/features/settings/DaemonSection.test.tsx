// Раздел «Демон sbx» (T-3.6.1, FR-DIA-07): переключатель daemonAutoStart
// сохраняется в настройках ядра; значение по умолчанию — включено и без поля.

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { api, queryKeys } from '@/shared/api'
import type { Settings } from '@/shared/api/contracts'
import { resetMockSettings } from '@/shared/api/mock/mock-api'
import { useSettings } from '@/shared/api/queries'

import { DaemonSection } from './DaemonSection'

function Harness() {
  const settings = useSettings()
  if (!settings.data) return null
  return <DaemonSection settings={settings.data} />
}

async function renderSection(overrides: Partial<Settings> = {}) {
  const base = await api.getSettings()
  const initial: Settings = { ...base, ...overrides }
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  queryClient.setQueryData(queryKeys.settings, initial)
  render(
    <QueryClientProvider client={queryClient}>
      <Harness />
    </QueryClientProvider>,
  )
  const patch = vi
    .spyOn(api, 'patchSettings')
    .mockImplementation(async (changes) => {
      const next = queryClient.getQueryData<Settings>(queryKeys.settings)
      return { ...(next ?? initial), ...changes } as Settings
    })
  return { base, patch, queryClient }
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  vi.restoreAllMocks()
})

describe('DaemonSection (T-3.6.1)', () => {
  it('переключатель «Запускать демон sbx при старте приложения» сохраняется', async () => {
    const user = userEvent.setup()
    const { patch } = await renderSection({ daemonAutoStart: true })

    expect(
      screen.getByRole('heading', { name: 'Демон sbx' }),
    ).toBeInTheDocument()
    const toggle = screen.getByRole('switch', {
      name: 'Запускать демон sbx при старте приложения',
    })
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    // Подсказка объясняет, что делает настройка и когда применяется
    expect(
      screen.getByText(/При старте ядра, если sbx установлен/),
    ).toBeInTheDocument()

    await user.click(toggle)
    await waitFor(() => {
      expect(patch).toHaveBeenCalledWith({ daemonAutoStart: false })
    })
    await waitFor(() => {
      expect(toggle).toHaveAttribute('aria-checked', 'false')
    })
  })

  it('без поля в настройках включено по умолчанию', async () => {
    await renderSection({ daemonAutoStart: undefined })

    expect(
      screen.getByRole('switch', {
        name: 'Запускать демон sbx при старте приложения',
      }),
    ).toHaveAttribute('aria-checked', 'true')
  })
})
