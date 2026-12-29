// Раздел «Приложение» (FR-PRF-10, FR-APP-10): автозапуск с системой и
// сворачивание в трей сохраняются в настройках ядра; вне оконного приложения
// показано пояснение, в приложении для рабочего стола — нет; показаны версии
// ядра и оболочки.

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

import { ShellSection } from './ShellSection'

function Harness() {
  const settings = useSettings()
  if (!settings.data) return null
  return <ShellSection settings={settings.data} />
}

async function renderSection(overrides: Partial<Settings> = {}) {
  const base = await api.getSettings()
  const initial: Settings = {
    ...base,
    ...overrides,
    shell: { ...base.shell, ...(overrides.shell ?? {}) },
  }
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
      return {
        ...(next ?? initial),
        ...changes,
        shell: {
          ...(next ?? initial).shell,
          ...(changes.shell ?? {}),
        },
      } as Settings
    })
  return { base, initial, queryClient, patch }
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  delete window.sbxDesktop
  vi.restoreAllMocks()
})

describe('ShellSection', () => {
  it('в браузере показывает пояснение и сохраняет переключатели в shell', async () => {
    const user = userEvent.setup()
    const { patch } = await renderSection()

    expect(
      screen.getByRole('heading', { name: 'Приложение' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Эти настройки действуют в приложении sbx-studio для рабочего стола',
      ),
    ).toBeInTheDocument()

    const autostart = screen.getByRole('switch', {
      name: 'Автозапуск с системой',
    })
    const closeToTray = screen.getByRole('switch', {
      name: 'Сворачивать в трей при закрытии',
    })
    expect(autostart).toHaveAttribute('aria-checked', 'false')
    expect(closeToTray).toHaveAttribute('aria-checked', 'true')
    expect(
      screen.getByText(
        'Запускать sbx-studio при входе в систему — окно останется в трее.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Закрытие окна скрывает его в трей, приложение продолжает работать.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Применяется сразу/)).not.toBeInTheDocument()

    // Первый запуск и версия приложения — в разделе «Приложение»
    expect(screen.getByText('Первый запуск')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Мастер первого запуска проверит sbx и Docker и поможет подключить библиотеку образов.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Открыть мастер' }),
    ).toBeInTheDocument()
    expect(await screen.findByText('sbx-studio 0.2.0')).toBeInTheDocument()

    await user.click(autostart)
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith({
        shell: { autostart: true, closeToTray: true },
      }),
    )
    await waitFor(() =>
      expect(autostart).toHaveAttribute('aria-checked', 'true'),
    )

    await user.click(closeToTray)
    await waitFor(() =>
      expect(patch).toHaveBeenLastCalledWith({
        shell: { autostart: true, closeToTray: false },
      }),
    )
    await waitFor(() =>
      expect(closeToTray).toHaveAttribute('aria-checked', 'false'),
    )
  })

  it('в приложении для рабочего стола пояснение про браузер скрыто', async () => {
    Object.defineProperty(window, 'sbxDesktop', {
      value: {
        version: '0.1.0',
        platform: 'win32',
        electronVersion: '45.7.0',
      },
      configurable: true,
    })
    await renderSection()

    expect(
      screen.queryByText(
        'Эти настройки действуют в приложении sbx-studio для рабочего стола',
      ),
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('switch', { name: 'Автозапуск с системой' }),
    ).toBeInTheDocument()
    // В окне приложения показана и версия оболочки из моста
    expect(
      await screen.findByText('sbx-studio 0.2.0 · оболочка 0.1.0'),
    ).toBeInTheDocument()
  })

  it('показывает значения настроек из ядра', async () => {
    await renderSection({
      shell: { autostart: true, closeToTray: false },
    })

    expect(
      screen.getByRole('switch', { name: 'Автозапуск с системой' }),
    ).toHaveAttribute('aria-checked', 'true')
    expect(
      screen.getByRole('switch', { name: 'Сворачивать в трей при закрытии' }),
    ).toHaveAttribute('aria-checked', 'false')
  })
})
