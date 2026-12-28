// Тесты экрана «Переменные окружения» (SC-15, T-3.12.30, FR-ENV-08):
// один заголовок и одна кнопка перехода к редактору образа, теория уровней
// свёрнута в details, последний открытый образ запоминается в localStorage.

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api } from '@/shared/api'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

function renderPage() {
  const history = createMemoryHistory({
    initialEntries: ['/environment/variables'],
  })
  const router = createAppRouter(history)
  const view = render(<RouterProvider router={router} />)
  return { router, unmount: view.unmount }
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('VariablesPage', () => {
  it('показывает заголовок «Переменные образа» один раз', async () => {
    renderPage()
    expect(
      await screen.findByRole('heading', { name: 'Переменные образа' }),
    ).toBeInTheDocument()
    expect(
      screen.getAllByRole('heading', { name: 'Переменные образа' }),
    ).toHaveLength(1)
  })

  it('предлагает один переход в редактор и не повторяет подсказки', async () => {
    const [firstImage] = await api.listImages()
    expect(firstImage).toBeDefined()
    if (!firstImage) throw new Error('в заглушке нет образов')

    renderPage()
    const links = await screen.findAllByRole('link', {
      name: 'Открыть в редакторе образа',
    })
    expect(links).toHaveLength(1)
    expect(links[0]).toHaveAttribute('href', `/images?image=${firstImage.id}`)
    expect(
      screen.queryByText(
        'Переменные образа редактируются в «Образах», вкладка «Переменные».',
      ),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText('Выберите образ библиотеки.'),
    ).not.toBeInTheDocument()
  })

  it('сворачивает теорию уровней и раскрывает её по клику', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByRole('heading', { name: 'Переменные образа' })
    const details = screen.getByTestId('variables-levels')
    expect(details).not.toHaveAttribute('open')

    const description = screen.getByText(
      'Переменные задаются в описании образа (поле env).',
    )
    expect(description).not.toBeVisible()

    await user.click(
      screen.getByText('Уровни переменных: образ → песочница → сеанс'),
    )
    expect(details).toHaveAttribute('open')
    expect(description).toBeVisible()
  })

  it('запоминает последний открытый образ и выбирает его после перемонтирования', async () => {
    const user = userEvent.setup()
    const images = await api.listImages()
    const first = images[0]
    const second = images[1]
    expect(first).toBeDefined()
    expect(second).toBeDefined()
    if (!first || !second) throw new Error('в заглушке меньше двух образов')

    const view = renderPage()
    const select = await screen.findByLabelText('Образ', { exact: true })
    expect(select).toHaveValue(first.id)

    await user.selectOptions(select, second.id)
    expect(select).toHaveValue(second.id)
    expect(window.localStorage.getItem('sbx.variables.imageId')).toBe(second.id)
    view.unmount()

    renderPage()
    const again = await screen.findByLabelText('Образ', { exact: true })
    expect(again).toHaveValue(second.id)
  })

  it('при запрете localStorage выбирает образ и не падает', async () => {
    const user = userEvent.setup()
    const images = await api.listImages()
    const first = images[0]
    const second = images[1]
    expect(first).toBeDefined()
    expect(second).toBeDefined()
    if (!first || !second) throw new Error('в заглушке меньше двух образов')

    const originalGetItem = Storage.prototype.getItem
    const originalSetItem = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      if (key === 'sbx.variables.imageId') {
        throw new Error('storage denied')
      }
      return originalGetItem.call(this, key)
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === 'sbx.variables.imageId') {
        throw new Error('storage denied')
      }
      originalSetItem.call(this, key, value)
    })

    renderPage()
    const select = await screen.findByLabelText('Образ', { exact: true })
    expect(select).toHaveValue(first.id)
    await user.selectOptions(select, second.id)
    expect(select).toHaveValue(second.id)
  })

  it('выбирает первый образ, если запомненного идентификатора нет в списке', async () => {
    const user = userEvent.setup()
    const [firstImage, secondImage] = await api.listImages()
    expect(firstImage).toBeDefined()
    expect(secondImage).toBeDefined()
    if (!firstImage || !secondImage) {
      throw new Error('в заглушке меньше двух образов')
    }

    window.localStorage.setItem('sbx.variables.imageId', 'missing-image')
    renderPage()
    const select = await screen.findByLabelText('Образ', { exact: true })
    expect(select).toHaveValue(firstImage.id)

    await user.selectOptions(select, secondImage.id)
    expect(window.localStorage.getItem('sbx.variables.imageId')).toBe(
      secondImage.id,
    )
  })
})
