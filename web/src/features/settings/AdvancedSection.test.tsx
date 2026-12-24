// Раздел «Опасные действия» (FR-APP-07): включение — через подтверждение с
// перечнем того, что разрешает режим; отключение — сразу, без диалога.

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { api, queryKeys } from '@/shared/api'
import type { Settings } from '@/shared/api/contracts'
import { resetMockSettings } from '@/shared/api/mock/mock-api'
import { useSettings } from '@/shared/api/queries'

import { AdvancedSection } from './AdvancedSection'

function Harness() {
  const settings = useSettings()
  if (!settings.data) return null
  return <AdvancedSection settings={settings.data} />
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
  return { base, initial, queryClient, patch }
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  vi.restoreAllMocks()
})

describe('AdvancedSection', () => {
  it('включение требует подтверждения и показывает, что разрешает режим', async () => {
    const user = userEvent.setup()
    const { patch } = await renderSection({ advancedMode: false })

    expect(
      screen.getByRole('heading', { name: 'Опасные действия' }),
    ).toBeInTheDocument()
    const toggle = screen.getByRole('switch', {
      name: 'Разрешить опасные действия',
    })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(
      screen.getByText(
        'Разрешает удаление системной песочницы сборщика китов и другие действия, недоступные в обычном режиме',
      ),
    ).toBeInTheDocument()

    await user.click(toggle)
    const dialog = screen.getByRole('dialog', {
      name: 'Разрешить опасные действия?',
    })
    expect(
      within(dialog).getByText(
        'Опасные действия могут повредить окружение sbx. Разрешение включается после подтверждения.',
      ),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('Разрешает:')).toBeInTheDocument()
    expect(
      within(dialog).getByText('Удаление системной песочницы сборщика китов'),
    ).toBeInTheDocument()
    expect(patch).not.toHaveBeenCalled()
    // До подтверждения режим остаётся выключенным.
    expect(toggle).toHaveAttribute('aria-checked', 'false')

    await user.click(within(dialog).getByRole('button', { name: 'Включить' }))
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith({ advancedMode: true }),
    )
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('отмена подтверждения оставляет режим выключенным', async () => {
    const user = userEvent.setup()
    const { patch } = await renderSection({ advancedMode: false })

    await user.click(
      screen.getByRole('switch', { name: 'Разрешить опасные действия' }),
    )
    const dialog = screen.getByRole('dialog', {
      name: 'Разрешить опасные действия?',
    })
    await user.click(within(dialog).getByRole('button', { name: 'Отменить' }))

    expect(patch).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(
      screen.getByRole('switch', { name: 'Разрешить опасные действия' }),
    ).toHaveAttribute('aria-checked', 'false')
  })

  it('отключение применяется сразу, без диалога', async () => {
    const user = userEvent.setup()
    const { patch } = await renderSection({ advancedMode: true })

    const toggle = screen.getByRole('switch', {
      name: 'Разрешить опасные действия',
    })
    expect(toggle).toHaveAttribute('aria-checked', 'true')

    await user.click(toggle)
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith({ advancedMode: false }),
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
  })
})
