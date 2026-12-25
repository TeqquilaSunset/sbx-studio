// Тесты маршрута мастера создания образа и баннера незаконченного образа
// в списке (T-3.12.18/19/20/21): переход с «Создать образ» на /images/new,
// черновик между возвратами, «Продолжить» и «Отбросить».

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'

import { createAppRouter } from '@/app/router'
import { resetMockSettings } from '@/shared/api/mock/mock-api'
import { resetMockLibrary } from '@/shared/api/mock/world'
import { __resetDraftStorageForTests } from '@/shared/lib/draft-store'

function renderApp(initialPath = '/images') {
  const history = createMemoryHistory({ initialEntries: [initialPath] })
  const router = createAppRouter(history)
  render(<RouterProvider router={router} />)
  return router
}

const titleInput = () => screen.getByLabelText(/^Название/)

beforeEach(() => {
  __resetDraftStorageForTests()
  window.sessionStorage.clear()
  resetMockSettings()
  resetMockLibrary()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Маршрут мастера и баннер незаконченного образа', () => {
  it('без черновика баннера нет; «Создать образ» ведёт на /images/new; после ввода и возврата — баннер и «Продолжить» с сохранёнными значениями', async () => {
    const user = userEvent.setup()
    const router = renderApp('/images')
    expect(
      await screen.findByRole('heading', { name: 'Образы', level: 1 }),
    ).toBeInTheDocument()
    expect(
      screen.queryByText('Есть незаконченный образ'),
    ).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Создать образ' }))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/images/new'),
    )
    expect(
      await screen.findByRole('heading', { name: 'Мастер создания образа' }),
    ).toBeInTheDocument()

    await user.type(titleInput(), 'Незаконченный образ')
    await user.click(screen.getByRole('button', { name: 'Назад к образам' }))

    expect(
      await screen.findByRole('heading', { name: 'Образы', level: 1 }),
    ).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/images')
    expect(
      await screen.findByText('Есть незаконченный образ'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Мастер заполнен не до конца. Введённое сохранено до конца сеанса вкладки.',
      ),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Продолжить' }))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/images/new'),
    )
    expect(
      await screen.findByRole('heading', { name: 'Мастер создания образа' }),
    ).toBeInTheDocument()
    expect(titleInput()).toHaveValue('Незаконченный образ')
    expect(
      screen.queryByText('Есть незаконченный образ'),
    ).not.toBeInTheDocument()
  })

  it('«Отбросить» удаляет баннер и черновик', async () => {
    const user = userEvent.setup()
    const router = renderApp('/images')
    await screen.findByRole('heading', { name: 'Образы', level: 1 })

    await user.click(screen.getByRole('button', { name: 'Создать образ' }))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/images/new'),
    )
    await user.type(
      await screen.findByLabelText(/^Название/),
      'Образ к отбрасыванию',
    )
    await user.click(screen.getByRole('button', { name: 'Назад к образам' }))
    expect(
      await screen.findByText('Есть незаконченный образ'),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Отбросить' }))
    await waitFor(() =>
      expect(
        screen.queryByText('Есть незаконченный образ'),
      ).not.toBeInTheDocument(),
    )

    await user.click(screen.getByRole('button', { name: 'Создать образ' }))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/images/new'),
    )
    expect(await screen.findByLabelText(/^Название/)).toHaveValue('')
  })
})
