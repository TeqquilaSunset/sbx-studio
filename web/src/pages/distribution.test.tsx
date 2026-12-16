// Тесты экрана «Раздача» (SC-20, SC-11, T-2.3.6…10): маршрут
// /distribution/tars открывает страницу с разделами «Тары» и «Шаблоны sbx»,
// пустое состояние таров, записи шаблонов демо и пункт навигации.

import { render, screen, within } from '@testing-library/react'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

function renderDistribution() {
  const history = createMemoryHistory({
    initialEntries: ['/distribution/tars'],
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

describe('DistributionPage (SC-20, SC-11)', () => {
  it('открывает «Раздачу»: разделы таров и шаблонов, записи демо, пустые тары', async () => {
    renderDistribution()

    expect(
      await screen.findByRole('heading', { name: 'Раздача', level: 1 }),
    ).toBeInTheDocument()
    expect(screen.queryByText('Экран в разработке')).not.toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Тары', level: 2 }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Шаблоны sbx', level: 2 }),
    ).toBeInTheDocument()

    // Тары в демо пусты, меняющие кнопки не показываются — есть объяснение
    expect(await screen.findByText('Таров пока нет')).toBeInTheDocument()
    expect(
      screen.getByText(/Демо-режим: экспорт и импорт таров недоступны/),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Экспортировать тар' }),
    ).not.toBeInTheDocument()

    // Шаблоны приходят из записей демо
    const dotnet = await screen.findByText('docker.io/library/dotnet10:1.0.0')
    expect(dotnet).toBeInTheDocument()
    expect(screen.getByText('127.0.0.1:8083/bigclean:2')).toBeInTheDocument()
    const templatesSection = screen
      .getByRole('heading', { name: 'Шаблоны sbx', level: 2 })
      .closest('section')
    if (!templatesSection) throw new Error('no templates section')
    expect(
      within(templatesSection).getByText(/Демо-режим: шаблоны не удаляются/),
    ).toBeInTheDocument()
    expect(
      within(templatesSection).queryByRole('button', { name: 'Удалить' }),
    ).not.toBeInTheDocument()

    // Пункт навигации ведёт на страницу, а не на заглушку
    const nav = screen.getByRole('navigation', { name: 'sbx-studio' })
    expect(within(nav).getByRole('link', { name: 'Тары' })).toHaveAttribute(
      'href',
      '/distribution/tars',
    )
  })
})
