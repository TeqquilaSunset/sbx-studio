// Действие «Ярлык» на карточке профиля (T-3.4.1, FR-PRF-09): выбор места,
// создание, удаление существующего, уведомление с путём и пояснение
// shortcut.requires_desktop_app.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api, ApiError } from '@/shared/api'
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

describe('ProfileCard: ярлык профиля', () => {
  it('создаёт ярлык на рабочем столе и показывает путь уведомлением', async () => {
    const user = userEvent.setup()
    const created = {
      location: 'desktop' as const,
      path: 'C:/Users/demo/Desktop/sbx-studio OpenCode.lnk',
    }
    vi.spyOn(api, 'listProfileShortcuts').mockResolvedValue([])
    const create = vi
      .spyOn(api, 'createProfileShortcut')
      .mockResolvedValue(created)
    renderRuns()

    const card = await screen.findByTestId('profile-card')
    await user.click(within(card).getByRole('button', { name: /^Ещё: / }))
    await user.click(within(card).getByRole('menuitem', { name: 'Ярлык…' }))

    const dialog = await screen.findByRole('dialog', {
      name: 'Ярлык на профиль «OpenCode»',
    })
    expect(
      await within(dialog).findByRole('button', {
        name: 'На рабочем столе',
      }),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'В меню «Пуск»' }),
    ).toBeInTheDocument()

    await user.click(
      within(dialog).getByRole('button', { name: 'На рабочем столе' }),
    )

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith('demo-opencode', 'desktop'),
    )
    expect(await screen.findByText('Ярлык создан')).toBeInTheDocument()
    expect(screen.getByText(created.path)).toBeInTheDocument()
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', {
          name: 'Ярлык на профиль «OpenCode»',
        }),
      ).not.toBeInTheDocument(),
    )
  })

  it('показывает существующий ярлык и удаляет его', async () => {
    const user = userEvent.setup()
    const existing = {
      location: 'desktop' as const,
      path: 'C:/Users/demo/Desktop/sbx-studio OpenCode.lnk',
    }
    vi.spyOn(api, 'listProfileShortcuts').mockResolvedValue([existing])
    const remove = vi
      .spyOn(api, 'deleteProfileShortcut')
      .mockResolvedValue(undefined)
    renderRuns()

    const card = await screen.findByTestId('profile-card')
    await user.click(within(card).getByRole('button', { name: /^Ещё: / }))
    await user.click(within(card).getByRole('menuitem', { name: 'Ярлык…' }))

    const dialog = await screen.findByRole('dialog', {
      name: 'Ярлык на профиль «OpenCode»',
    })
    expect(await within(dialog).findByText(existing.path)).toBeInTheDocument()
    // Занятое место не предлагается к повторному созданию.
    expect(
      within(dialog).queryByRole('button', { name: 'На рабочем столе' }),
    ).not.toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'В меню «Пуск»' }),
    ).toBeInTheDocument()

    await user.click(
      within(dialog).getByRole('button', { name: 'Удалить ярлык' }),
    )
    await waitFor(() =>
      expect(remove).toHaveBeenCalledWith('demo-opencode', 'desktop'),
    )
    expect(await screen.findByText('Ярлык удалён')).toBeInTheDocument()
    expect(screen.getByText(existing.path)).toBeInTheDocument()
  })

  it('shortcut.requires_desktop_app показывает пояснение в диалоге', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listProfileShortcuts').mockResolvedValue([])
    vi.spyOn(api, 'createProfileShortcut').mockRejectedValue(
      new ApiError(409, {
        code: 'shortcut.requires_desktop_app',
        params: {},
        technical: 'desktop executable is not known to the core',
        details: [],
        hints: ['shortcut.hint.desktop_app'],
        output: '',
      }),
    )
    renderRuns()

    const card = await screen.findByTestId('profile-card')
    await user.click(within(card).getByRole('button', { name: /^Ещё: / }))
    await user.click(within(card).getByRole('menuitem', { name: 'Ярлык…' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Ярлык на профиль «OpenCode»',
    })
    await user.click(
      await within(dialog).findByRole('button', {
        name: 'На рабочем столе',
      }),
    )

    expect(
      await within(dialog).findByText(
        'Ярлык создаёт приложение sbx-studio для рабочего стола — в браузере он недоступен',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Откройте sbx-studio в настольном приложении и повторите',
      ),
    ).toBeInTheDocument()
    // Диалог остаётся открытым: можно повторить в приложении для рабочего стола.
    expect(
      screen.getByRole('dialog', { name: 'Ярлык на профиль «OpenCode»' }),
    ).toBeInTheDocument()
  })
})
