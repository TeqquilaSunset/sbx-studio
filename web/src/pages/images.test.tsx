// Тесты экрана «Образы» (T-3.13.76): адрес — источник истины для списка и
// редактора: открытие из списка пишет `image`, смена `?image=` в открытом
// редакторе переключает образ.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api } from '@/shared/api'
import { resetMockSettings } from '@/shared/api/mock/mock-api'
import { resetMockLibrary } from '@/shared/api/mock/world'

function renderAt(path: string) {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = createAppRouter(history)
  const view = render(<RouterProvider router={router} />)
  return { router, unmount: view.unmount }
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  resetMockLibrary()
  vi.restoreAllMocks()
})

describe('ImagesPage — адрес как источник истины (T-3.13.76)', () => {
  it('открытие образа из списка пишет image в адрес и открывает редактор', async () => {
    const user = userEvent.setup()
    const { router } = renderAt('/images')
    expect(
      await screen.findByRole('heading', { name: 'Образы' }),
    ).toBeInTheDocument()
    const row = await waitFor(() => {
      const element = document.querySelector<HTMLElement>(
        '[data-image-id="dotnet10"]',
      )
      if (element === null) throw new Error('строка dotnet10 не найдена')
      return element
    })
    await user.click(within(row).getByRole('button', { name: 'Открыть' }))

    await waitFor(() =>
      expect(router.state.location.search).toEqual({ image: 'dotnet10' }),
    )
    expect(
      await screen.findByText('images/dotnet10.yaml', { exact: true }),
    ).toBeInTheDocument()
  })

  it('смена ?image= в открытом редакторе переключает образ', async () => {
    const { router } = renderAt('/images?image=dotnet10')
    expect(
      await screen.findByText('images/dotnet10.yaml', { exact: true }),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByLabelText(/^Название/)).toHaveValue(
        '.NET 10 SDK + OpenCode',
      ),
    )

    await router.navigate({ to: '/images', search: { image: 'legacy' } })

    expect(
      await screen.findByText('images/legacy.yaml', { exact: true }),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByLabelText(/^Название/)).toHaveValue(
        'Устаревший образ с проблемами проверки',
      ),
    )
    expect(
      screen.queryByText('images/dotnet10.yaml', { exact: true }),
    ).not.toBeInTheDocument()
  })

  it('показывает предупреждение о нечитаемых файлах библиотеки со ссылкой на «Библиотеку»', async () => {
    const base = await api.currentLibrary()
    vi.spyOn(api, 'currentLibrary').mockResolvedValue({
      ...base,
      brokenCount: 2,
    })
    renderAt('/images')

    expect(
      await screen.findByText('2 файла библиотеки не читаются'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Открыть «Библиотеку»' }),
    ).toHaveAttribute('href', '/library')
  })
})
