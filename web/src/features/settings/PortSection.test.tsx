// Раздел «Сервер» (FR-APP-04, T-3.12.40): ответ сохранения, пришедший во
// время новой правки поля, не затирает её; своей кнопки «Сохранить» у раздела
// нет — сохранение общее через реестр страницы.

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { api, queryKeys } from '@/shared/api'
import type { Settings } from '@/shared/api/contracts'
import { useSettings } from '@/shared/api/queries'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

import { PortSection } from './PortSection'
import { useSettingsSaves } from './settings-save'
import { SettingsSaveProvider } from './settings-save-context'

function SaveAllButton() {
  const { saveAll } = useSettingsSaves()
  return (
    <button type="button" onClick={() => void saveAll()}>
      Сохранить всё
    </button>
  )
}

function Harness() {
  const settings = useSettings()
  if (!settings.data) return null
  return (
    <SettingsSaveProvider>
      <PortSection settings={settings.data} />
      <SaveAllButton />
    </SettingsSaveProvider>
  )
}

async function renderSection(serverPort: number) {
  const base = await api.getSettings()
  const queryClient = new QueryClient()
  queryClient.setQueryData(queryKeys.settings, { ...base, serverPort })
  render(
    <QueryClientProvider client={queryClient}>
      <Harness />
    </QueryClientProvider>,
  )
  return { base, queryClient }
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  vi.restoreAllMocks()
})

describe('PortSection', () => {
  it('порт 0 — поле подписано и подсказывает «авто»', async () => {
    await renderSection(0)
    const input = screen.getByLabelText('Порт')
    expect(input).toHaveValue('')
    expect(input).toHaveAttribute('placeholder', 'авто')
  })

  it('сохранённое значение подставляется в поле после ответа', async () => {
    const user = userEvent.setup()
    const { base } = await renderSection(0)
    const patch = vi.spyOn(api, 'patchSettings').mockResolvedValue({
      ...base,
      serverPort: 5191,
    })
    const input = screen.getByRole('textbox')

    await user.clear(input)
    await user.type(input, '5191')
    await user.click(screen.getByRole('button', { name: 'Сохранить всё' }))

    await waitFor(() => expect(input).toHaveValue('5191'))
    expect(patch).toHaveBeenCalledWith({ serverPort: 5191 })
    const section = screen.getByRole('region', { name: 'Сервер' })
    expect(
      screen.queryByRole('button', { name: 'Сохранить' }),
    ).not.toBeInTheDocument()
    expect(section).toBeInTheDocument()
  })

  it('ответ сохранения не затирает правку, начатую до его прихода', async () => {
    const user = userEvent.setup()
    const { base, queryClient } = await renderSection(0)
    let answer: ((settings: Settings) => void) | undefined
    vi.spyOn(api, 'patchSettings').mockImplementation(
      () =>
        new Promise<Settings>((resolve) => {
          answer = resolve
        }),
    )
    const input = screen.getByRole('textbox')

    await user.clear(input)
    await user.type(input, '5191')
    await user.click(screen.getByRole('button', { name: 'Сохранить всё' }))
    // Сохранение в полёте: пользователь вернул прежнее значение
    await user.clear(input)
    await user.type(input, '0')
    // Приходит ответ первого сохранения — как сделала бы страница, перечитав настройки
    answer?.({ ...base, serverPort: 5191 })
    queryClient.setQueryData(queryKeys.settings, { ...base, serverPort: 5191 })

    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(''))
  })

  it('ввод 0 показывает «авто», а сохранение шлёт автопорт', async () => {
    const user = userEvent.setup()
    const { base } = await renderSection(5191)
    const patch = vi.spyOn(api, 'patchSettings').mockResolvedValue({
      ...base,
      serverPort: 0,
    })
    const input = screen.getByLabelText('Порт')
    await user.clear(input)
    await user.type(input, '0')
    expect(input).toHaveValue('')
    expect(input).toHaveAttribute('placeholder', 'авто')
    await user.click(screen.getByRole('button', { name: 'Сохранить всё' }))
    await waitFor(() => expect(patch).toHaveBeenCalledWith({ serverPort: 0 }))
    await waitFor(() => expect(input).toHaveValue(''))
  })
})
