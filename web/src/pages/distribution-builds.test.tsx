// Тесты экрана «История сборок» (SC-30, T-3.5.5): маршрут /distribution/builds
// открывает страницу с таблицей записей демо-заглушки, пункт навигации
// «История сборок» ведёт на неё, карточка записи открывает журнал.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

function renderBuilds() {
  const history = createMemoryHistory({
    initialEntries: ['/distribution/builds'],
  })
  const router = createAppRouter(history)
  render(<RouterProvider router={router} />)
  return router
}

afterEach(async () => {
  vi.restoreAllMocks()
  resetMockSettings()
  await i18n.changeLanguage('ru')
})

describe('DistributionBuildsPage (SC-30, T-3.5.5)', () => {
  it('открывает историю сборок: пункт навигации, записи демо, карточка с журналом', async () => {
    const user = userEvent.setup()
    renderBuilds()

    expect(
      await screen.findByRole('heading', { name: 'История сборок', level: 1 }),
    ).toBeInTheDocument()
    expect(screen.queryByText('Экран в разработке')).not.toBeInTheDocument()

    const nav = screen.getByRole('navigation', { name: 'sbx-studio' })
    expect(
      within(nav).getByRole('link', { name: 'История сборок' }),
    ).toHaveAttribute('href', '/distribution/builds')

    const table = await screen.findByRole('table', {
      name: 'Записи сборок',
    })
    expect(
      within(table).getByRole('columnheader', { name: 'Образ' }),
    ).toBeInTheDocument()
    expect(
      await within(table).findByRole('link', { name: 'dotnet10' }),
    ).toHaveAttribute('href', '/images?image=dotnet10')
    const row = table.querySelector<HTMLElement>(
      '[data-build-ref="demo-build-dotnet10"]',
    )
    if (!row) throw new Error('no demo build row')
    expect(within(row).getByText('завершена')).toBeInTheDocument()

    await user.click(within(row).getByRole('button', { name: 'Открыть' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Запись сборки demo-build-dotnet10',
    })
    expect(await within(dialog).findByText('linux/amd64')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Журнал' }))
    expect(await within(dialog).findByTestId('build-log')).toHaveTextContent(
      '#1 [internal] load build definition from Dockerfile',
    )
    await waitFor(() =>
      expect(
        screen.getByRole('dialog', {
          name: 'Запись сборки demo-build-dotnet10',
        }),
      ).toBeInTheDocument(),
    )
  })
})
