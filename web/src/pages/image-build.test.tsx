// Тесты страницы сборки образа (T-3.13.45): несуществующий образ — экран
// «Образ не найден» без «Собрать»; `?op=` удалённой операции — обычный экран
// сборки с тихой строкой «Прежняя операция не найдена».

import { render, screen, within } from '@testing-library/react'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { ApiError, api } from '@/shared/api'
import { resetMockLibrary } from '@/shared/api/mock/world'

function renderAt(path: string) {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = createAppRouter(history)
  render(<RouterProvider router={router} />)
  return router
}

beforeEach(() => {
  resetMockLibrary()
})

afterEach(async () => {
  await i18n.changeLanguage('ru')
  vi.restoreAllMocks()
})

describe('ImageBuildPage', () => {
  it('несуществующий образ: экран «Образ не найден» без кнопки «Собрать»', async () => {
    vi.spyOn(api, 'readImage').mockRejectedValue(
      new ApiError(404, {
        code: 'render.image_not_found',
        params: { name: 'missing' },
        technical: 'image not found',
        details: [],
        hints: [],
        output: '',
      }),
    )
    vi.spyOn(api, 'imageReport').mockResolvedValue(null)
    renderAt('/images/missing/build')

    expect(
      await screen.findByText('Образ не найден', {}, { timeout: 3_000 }),
    ).toBeInTheDocument()
    const main = screen.getByRole('main')
    expect(
      within(main).getByRole('link', { name: 'К списку образов' }),
    ).toHaveAttribute('href', '/images')
    expect(
      within(main).queryByRole('button', { name: 'Собрать' }),
    ).not.toBeInTheDocument()
    expect(
      within(main).queryByText('Образ ещё не собирали'),
    ).not.toBeInTheDocument()
  })

  it('?op= удалённой операции: обычный экран сборки с тихой строкой и без «Повторить»', async () => {
    vi.spyOn(api, 'getOperation').mockRejectedValue(
      new ApiError(404, {
        code: 'operation.not_found',
        params: { id: 'op-gone' },
        technical: 'operation not found',
        details: [],
        hints: [],
        output: '',
      }),
    )
    vi.spyOn(api, 'imageReport').mockResolvedValue(null)
    vi.spyOn(api, 'logPage').mockResolvedValue({ lines: [], next: 0 })
    renderAt('/images/dotnet10/build?op=op-gone')

    expect(
      await screen.findByText(
        'Прежняя операция не найдена',
        {},
        { timeout: 3_000 },
      ),
    ).toBeInTheDocument()
    const main = screen.getByRole('main')
    expect(
      await within(main).findByRole('heading', {
        name: /Сборка: \.NET 10 SDK \+ OpenCode/,
      }),
    ).toBeInTheDocument()
    expect(
      await within(main).findByText('Образ ещё не собирали'),
    ).toBeInTheDocument()
    expect(
      within(main).getByRole('button', { name: 'Собрать' }),
    ).toBeInTheDocument()
    expect(
      within(main).queryByRole('button', { name: 'Повторить' }),
    ).not.toBeInTheDocument()
    expect(
      within(main).queryByText('Не удалось загрузить данные'),
    ).not.toBeInTheDocument()
  })
})
