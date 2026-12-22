// Раздел «Пароль сервера агента» (T-3.11.14, FR-PRF-06): место хранения
// выбирается из трёх вариантов, предупреждение о файле видно до сохранения,
// ошибка сохранения показывается карточкой.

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

import { PasswordStoreSection } from './PasswordStoreSection'

function Harness() {
  const settings = useSettings()
  return <PasswordStoreSection settings={settings.data as Settings} />
}

async function renderSection(
  serverPasswordStore: Settings['serverPasswordStore'] = 'keyring',
) {
  const base = await api.getSettings()
  const settings: Settings = { ...base, serverPasswordStore }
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

describe('PasswordStoreSection', () => {
  it('показывает сохранённое место и его подсказку; „Сохранить“ недоступна без изменений', async () => {
    await renderSection('keyring')

    expect(
      screen.getByRole('heading', { name: 'Пароль сервера агента' }),
    ).toBeInTheDocument()
    const select = screen.getByLabelText('Хранение пароля')
    expect(select).toHaveValue('keyring')
    expect(
      screen.getByRole('option', { name: 'Хранилище ОС' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('option', { name: 'Только память' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('option', { name: 'Файл профиля' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Пароль хранится в хранилище учётных данных ОС; в файл профиля не попадает.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
    expect(
      screen.queryByText(
        'Пароль сервера записывается в файл профиля на диске в открытом виде.',
      ),
    ).not.toBeInTheDocument()
  })

  it('выбор файла профиля показывает предупреждение до сохранения и шлёт один PATCH', async () => {
    const user = userEvent.setup()
    const { settings } = await renderSection('keyring')
    const patch = vi
      .spyOn(api, 'patchSettings')
      .mockResolvedValue({ ...settings, serverPasswordStore: 'file' })
    const select = screen.getByLabelText('Хранение пароля')
    const save = screen.getByRole('button', { name: 'Сохранить' })

    await user.selectOptions(select, 'file')

    expect(
      screen.getByText(
        'Пароль сервера записывается в файл профиля на диске в открытом виде.',
      ),
    ).toBeInTheDocument()
    expect(save).toBeEnabled()
    expect(patch).not.toHaveBeenCalled()

    await user.click(save)

    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1))
    expect(patch).toHaveBeenCalledWith({ serverPasswordStore: 'file' })
    await waitFor(() => expect(save).toBeDisabled())
    expect(select).toHaveValue('file')
  })

  it('ответ сохранения не затирает правку, начатую до его прихода', async () => {
    const user = userEvent.setup()
    const { settings: base, queryClient } = await renderSection('keyring')
    let answer: ((settings: Settings) => void) | undefined
    vi.spyOn(api, 'patchSettings').mockImplementation(
      () =>
        new Promise<Settings>((resolve) => {
          answer = resolve
        }),
    )
    const save = screen.getByRole('button', { name: 'Сохранить' })
    const select = screen.getByLabelText('Хранение пароля')

    await user.selectOptions(select, 'file')
    await user.click(save)
    // Сохранение в полёте: пользователь выбрал другое место
    await user.selectOptions(select, 'memory')
    // Приходит ответ первого сохранения — как сделала бы страница, перечитав настройки
    answer?.({ ...base, serverPasswordStore: 'file' })
    queryClient.setQueryData(queryKeys.settings, {
      ...base,
      serverPasswordStore: 'file',
    })

    await waitFor(() => expect(select).toHaveValue('memory'))
    await waitFor(() => expect(save).toBeEnabled())
  })

  it('ошибка сохранения показывается карточкой SaveErrorCard', async () => {
    const user = userEvent.setup()
    await renderSection('keyring')
    const patch = vi.spyOn(api, 'patchSettings').mockRejectedValueOnce(
      new ApiError(400, {
        code: 'settings.invalid',
        params: {},
        technical: 'settings update failed validation',
        details: [],
        hints: [],
        output: '',
      }),
    )
    const select = screen.getByLabelText('Хранение пароля')

    await user.selectOptions(select, 'memory')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect(
      await screen.findByText('Изменение не сохранено'),
    ).toBeInTheDocument()
    expect(patch).toHaveBeenCalledTimes(1)
    expect(select).toHaveValue('memory')
  })
})
