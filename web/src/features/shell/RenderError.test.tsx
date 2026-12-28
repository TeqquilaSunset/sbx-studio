// Тесты границы ошибок отрисовки (P2-31): исключение страницы показывает
// карточку «Не удалось показать экран» с повтором и переходом в журнал
// операций; техническое сообщение скрыто под раскрытием.

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'

const state = vi.hoisted(() => ({ shouldThrow: true }))

vi.mock('@/pages/overview', () => ({
  OverviewPage: () => {
    if (state.shouldThrow) throw new Error('render failed: overview')
    return <h1>Обзор восстановлен</h1>
  },
}))

function renderShell() {
  const history = createMemoryHistory({ initialEntries: ['/'] })
  const router = createAppRouter(history)
  render(<RouterProvider router={router} />)
  return router
}

beforeEach(() => {
  state.shouldThrow = true
})

afterEach(async () => {
  await i18n.changeLanguage('ru')
})

describe('Граница ошибок отрисовки (P2-31)', () => {
  it('исключение страницы показывает карточку, а не пустое окно', async () => {
    renderShell()

    expect(
      await screen.findByText('Не удалось показать экран'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'При отображении экрана произошла ошибка интерфейса. Повторите попытку или откройте журнал операций.',
      ),
    ).toBeInTheDocument()
    // Техническое сообщение — под раскрытием
    const summary = screen.getByText('Технические подробности')
    const details = summary.closest('details')
    expect(details).not.toBeNull()
    expect(details).not.toHaveAttribute('open')
    expect(
      within(details as HTMLElement).getByText('render failed: overview'),
    ).toBeInTheDocument()

    expect(
      screen.getByRole('button', { name: 'Повторить' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Открыть журнал операций' }),
    ).toBeInTheDocument()
  })

  it('«Повторить» рендерит страницу после устранения причины', async () => {
    const user = userEvent.setup()
    renderShell()
    const retry = await screen.findByRole('button', { name: 'Повторить' })

    state.shouldThrow = false
    await user.click(retry)

    expect(
      await screen.findByRole('heading', { name: 'Обзор восстановлен' }),
    ).toBeInTheDocument()
    expect(screen.queryByText('Не удалось показать экран')).toBeNull()
  })

  it('«Открыть журнал операций» ведёт на /operations', async () => {
    const user = userEvent.setup()
    const router = renderShell()
    const openLog = await screen.findByRole('button', {
      name: 'Открыть журнал операций',
    })

    await user.click(openLog)

    expect(router.state.location.pathname).toBe('/operations')
    expect(
      await screen.findByRole('heading', { name: 'Операции', level: 1 }),
    ).toBeInTheDocument()
  })
})
