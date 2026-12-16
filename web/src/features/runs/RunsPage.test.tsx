// Тесты экрана запусков: карточка профиля, пустое состояние и подтверждение
// удаления класса 2 с перечнем того, что пропадёт.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api } from '@/shared/api'
import type { ProfileView } from '@/shared/api/contracts'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

function renderRuns() {
  const history = createMemoryHistory({ initialEntries: ['/runs'] })
  const router = createAppRouter(history)
  render(<RouterProvider router={router} />)
  return router
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  vi.restoreAllMocks()
})

describe('RunsPage', () => {
  it('карточка профиля: образ, папки, режим, провайдер, состояние и действия', async () => {
    const user = userEvent.setup()
    const del = vi.spyOn(api, 'deleteProfile').mockResolvedValue(undefined)
    renderRuns()

    const card = await screen.findByTestId('profile-card')
    expect(card).toHaveAttribute('data-profile-id', 'demo-opencode')
    expect(
      within(card).getByRole('heading', { name: 'OpenCode' }),
    ).toBeInTheDocument()
    expect(within(card).getByText('opencode')).toBeInTheDocument()
    expect(within(card).getByText('C:/work/demo')).toBeInTheDocument()
    expect(within(card).getByText('Сервер и клиент')).toBeInTheDocument()
    expect(within(card).getByText('из образа')).toBeInTheDocument()
    expect(within(card).getByText('не создана')).toBeInTheDocument()
    expect(
      within(card).getByRole('button', { name: 'Запустить' }),
    ).toBeInTheDocument()
    expect(
      within(card).getByRole('button', { name: 'Изменить' }),
    ).toBeInTheDocument()
    expect(
      within(card).queryByRole('link', { name: 'Открыть клиента' }),
    ).not.toBeInTheDocument()

    await user.click(within(card).getByRole('button', { name: 'Удалить' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Удалить профиль «OpenCode»?',
    })
    expect(
      within(dialog).getByText('Профиль запуска «OpenCode» и его настройки'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Сохранённый пароль сервера этого профиля'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Песочница «demo-opencode» не удаляется'),
    ).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(del).toHaveBeenCalledWith('demo-opencode'))
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', {
          name: 'Удалить профиль «OpenCode»?',
        }),
      ).not.toBeInTheDocument(),
    )
  })

  it('пустое состояние ведёт к созданию профиля', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listProfiles').mockResolvedValue([])
    const router = renderRuns()

    expect(
      await screen.findByText('Профилей запуска пока нет'),
    ).toBeInTheDocument()
    const createButtons = screen.getAllByRole('button', {
      name: 'Создать профиль',
    })
    await user.click(createButtons[createButtons.length - 1] as HTMLElement)
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/runs/new'),
    )
  })

  it('работающий профиль показывает адрес и кнопку открытия клиента', async () => {
    const view: ProfileView = {
      profile: (await api.readProfile('demo-opencode')).profile,
      sandbox: { name: 'demo-opencode', state: 'running', agent: 'opencode' },
      address: 'http://127.0.0.1:4096',
    }
    vi.spyOn(api, 'listProfiles').mockResolvedValue([view])
    renderRuns()

    const card = await screen.findByTestId('profile-card')
    expect(within(card).getByText('работает')).toBeInTheDocument()
    const link = within(card).getByRole('link', {
      name: 'http://127.0.0.1:4096',
    })
    expect(link).toHaveAttribute('href', 'http://127.0.0.1:4096')
    expect(
      within(card).getByRole('link', { name: 'Открыть клиента' }),
    ).toHaveAttribute('target', '_blank')
  })
})
