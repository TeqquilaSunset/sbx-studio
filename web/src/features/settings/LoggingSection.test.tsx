// Раздел «Журнал» (FR-OPS-07, FR-APP-05): уровень, срок хранения и число
// операций сохраняются одним PATCH; ошибки проверки и сохранения видны.

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { api, ApiError, queryKeys } from '@/shared/api'
import type { Settings } from '@/shared/api/contracts'
import { useSettings } from '@/shared/api/queries'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

import { LoggingSection } from './LoggingSection'

function Harness() {
  const settings = useSettings()
  return <LoggingSection settings={settings.data as Settings} />
}

async function renderSection(initial?: Partial<Settings['logging']>) {
  const base = await api.getSettings()
  const settings: Settings = {
    ...base,
    logging: { ...base.logging, ...initial },
  }
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  queryClient.setQueryData(queryKeys.settings, settings)
  render(
    <QueryClientProvider client={queryClient}>
      <Harness />
    </QueryClientProvider>,
  )
  return { settings, queryClient }
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  vi.restoreAllMocks()
})

describe('LoggingSection', () => {
  it('показывает уровень, срок хранения и число операций; warning подписан', async () => {
    const user = userEvent.setup()
    await renderSection({
      level: 'info',
      retentionDays: 14,
      maxOperations: 200,
    })

    expect(screen.getByRole('heading', { name: 'Журнал' })).toBeInTheDocument()
    const level = screen.getByLabelText('Уровень журнала')
    expect(level).toHaveValue('info')
    expect(screen.getByLabelText('Срок хранения журналов, дней')).toHaveValue(
      '14',
    )
    expect(screen.getByLabelText('Количество операций в журнале')).toHaveValue(
      '200',
    )
    await user.selectOptions(level, 'warning')
    expect(level).toHaveValue('warning')
    expect(
      screen.getByRole('option', { name: 'Предупреждения и ошибки' }),
    ).toBeInTheDocument()
  })

  it('сохраняет все три параметра одним PATCH и блокирует кнопку после ответа', async () => {
    const user = userEvent.setup()
    const { settings } = await renderSection()
    const saved: Settings = {
      ...settings,
      logging: { level: 'debug', retentionDays: 30, maxOperations: 500 },
    }
    const patch = vi.spyOn(api, 'patchSettings').mockResolvedValue(saved)

    await user.selectOptions(screen.getByLabelText('Уровень журнала'), 'debug')
    const retention = screen.getByLabelText('Срок хранения журналов, дней')
    await user.clear(retention)
    await user.type(retention, '30')
    const maxOperations = screen.getByLabelText('Количество операций в журнале')
    await user.clear(maxOperations)
    await user.type(maxOperations, '500')

    await user.click(screen.getByRole('button', { name: 'Сохранить' }))

    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith({
        logging: { level: 'debug', retentionDays: 30, maxOperations: 500 },
      }),
    )
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled(),
    )
  })

  it('отвергает срок вне 1…365 и количество вне 10…5000, не отправляя PATCH', async () => {
    const user = userEvent.setup()
    await renderSection()
    const patch = vi.spyOn(api, 'patchSettings')

    const retention = screen.getByLabelText('Срок хранения журналов, дней')
    await user.clear(retention)
    await user.type(retention, '0')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(screen.getByText('Число от 1 до 365')).toBeInTheDocument()
    expect(patch).not.toHaveBeenCalled()

    await user.clear(retention)
    await user.type(retention, '30')
    const maxOperations = screen.getByLabelText('Количество операций в журнале')
    await user.clear(maxOperations)
    await user.type(maxOperations, '5')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(screen.getByText('Число от 10 до 5000')).toBeInTheDocument()
    expect(patch).not.toHaveBeenCalled()
  })

  it('ошибка сохранения показывается карточкой SaveErrorCard', async () => {
    const user = userEvent.setup()
    await renderSection()
    vi.spyOn(api, 'patchSettings').mockRejectedValueOnce(
      new ApiError(400, {
        code: 'settings.invalid',
        params: {},
        technical: 'settings update failed validation',
        details: [],
        hints: [],
        output: '',
      }),
    )

    await user.selectOptions(screen.getByLabelText('Уровень журнала'), 'debug')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect(
      await screen.findByText('Изменение не сохранено'),
    ).toBeInTheDocument()
  })
})
