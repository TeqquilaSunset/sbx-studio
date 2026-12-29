// Тесты границы ошибок отрисовки (P2-31): исключение страницы показывает
// карточку «Не удалось показать экран» с повтором и переходом в журнал
// операций; техническое сообщение скрыто под раскрытием. Поиски ведутся
// внутри карточки: панель операций каркаса рядом тоже печатает «Повторить»
// и «Технические подробности» у проваленных операций.
// Требование: NFR-REL-08 — граница отказа отрисовки.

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

/** Карточка ошибки отрисовки вместе со своими кнопками. */
async function findErrorCard(): Promise<HTMLElement> {
  const title = await screen.findByText('Не удалось показать экран')
  const card = title.closest('[role="alert"]')
  if (card === null) throw new Error('карточка ошибки отрисовки не найдена')
  return card.parentElement as HTMLElement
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
    const card = await findErrorCard()

    expect(
      within(card).getByText(
        'При отображении экрана произошла ошибка интерфейса. Повторите попытку или откройте журнал операций.',
      ),
    ).toBeInTheDocument()
    // Техническое сообщение — под раскрытием
    const summary = within(card).getByText('Технические подробности')
    const details = summary.closest('details')
    expect(details).not.toBeNull()
    expect(details).not.toHaveAttribute('open')
    expect(
      within(details as HTMLElement).getByText('render failed: overview'),
    ).toBeInTheDocument()

    expect(
      within(card).getByRole('button', { name: 'Повторить' }),
    ).toBeInTheDocument()
    expect(
      within(card).getByRole('button', { name: 'Открыть журнал операций' }),
    ).toBeInTheDocument()
  })

  it('«Повторить» рендерит страницу после устранения причины', async () => {
    const user = userEvent.setup()
    renderShell()
    const card = await findErrorCard()
    const retry = within(card).getByRole('button', { name: 'Повторить' })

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
