// Тесты верхней строки (6.3, T-3.12.24): путь к экрану «раздел › пункт › хвост»;
// на страницах верхнего уровня названия нет — заголовок страницы остаётся один.
// Целевая структура меню — 01.01.2027 (T-3.14.2, T-3.14.27).

import { render, screen, waitFor, within } from '@testing-library/react'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api } from '@/shared/api'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

function renderShell(path: string) {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = createAppRouter(history)
  const view = render(<RouterProvider router={router} />)
  return { view }
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('TopBar: путь к экрану (T-3.12.24)', () => {
  it('/environment/keys → «Ключи и провайдеры › Ключи»', async () => {
    renderShell('/environment/keys')
    const banner = await screen.findByRole('banner')
    expect(
      within(banner).getByText('Ключи и провайдеры › Ключи'),
    ).toBeInTheDocument()
  })

  it('путь к экрану — навигация с подписью (T-3.13.116)', async () => {
    renderShell('/environment/keys')
    const banner = await screen.findByRole('banner')
    const trail = within(banner).getByRole('navigation', {
      name: 'Путь к экрану',
    })
    expect(trail.tagName).toBe('NAV')
    expect(trail).toHaveTextContent('Ключи и провайдеры › Ключи')
  })

  it('на странице верхнего уровня без пути навигации нет', async () => {
    renderShell('/network')
    const banner = await screen.findByRole('banner')
    expect(within(banner).queryByRole('navigation')).toBeNull()
  })

  it('/settings → «Настройки › Приложение»', async () => {
    renderShell('/settings')
    const banner = await screen.findByRole('banner')
    expect(
      within(banner).getByText('Настройки › Приложение'),
    ).toBeInTheDocument()
  })

  it('/settings/sbx → «Настройки › sbx»', async () => {
    renderShell('/settings/sbx')
    const banner = await screen.findByRole('banner')
    expect(within(banner).getByText('Настройки › sbx')).toBeInTheDocument()
  })

  it('/sandboxes/dotnet10 → «Песочницы › Созданные › dotnet10»', async () => {
    renderShell('/sandboxes/dotnet10')
    const banner = await screen.findByRole('banner')
    expect(
      within(banner).getByText('Песочницы › Созданные › dotnet10'),
    ).toBeInTheDocument()
  })

  it('страницы верхнего уровня без вложенного адреса названия не показывают', async () => {
    const cases = [
      { path: '/', title: 'Обзор' },
      { path: '/network', title: 'Сеть' },
      { path: '/library', title: 'Библиотека' },
      // «Образы» — единственный пункт группы с тем же названием: владелец не дублируется
      { path: '/images', title: 'Образы' },
    ]
    for (const { path, title } of cases) {
      const { view } = renderShell(path)
      const banner = await screen.findByRole('banner')
      expect(within(banner).queryByText(title), path).toBeNull()
      view.unmount()
    }
  })

  it('заголовок вкладки: у страницы верхнего уровня — раздел, у вложенной — путь', async () => {
    const cases = [
      { path: '/', title: 'Обзор — sbx-studio' },
      { path: '/network', title: 'Сеть — sbx-studio' },
      { path: '/library', title: 'Библиотека — sbx-studio' },
      { path: '/images', title: 'Образы — sbx-studio' },
      { path: '/runs', title: 'Песочницы › Профили запуска — sbx-studio' },
      { path: '/sandboxes', title: 'Песочницы › Созданные — sbx-studio' },
    ]
    for (const { path, title } of cases) {
      const { view } = renderShell(path)
      await screen.findByRole('banner')
      await waitFor(() => expect(document.title, path).toBe(title))
      view.unmount()
    }
  })

  it('/runs/new → «Песочницы › Профили запуска › Новый профиль»', async () => {
    renderShell('/runs/new')
    const banner = await screen.findByRole('banner')
    expect(
      within(banner).getByText('Песочницы › Профили запуска › Новый профиль'),
    ).toBeInTheDocument()
  })

  it('/operations/<id> → «Операции»', async () => {
    renderShell('/operations/abc')
    const banner = await screen.findByRole('banner')
    expect(within(banner).getByText('Операции')).toBeInTheDocument()
  })

  it('путь к несуществующему объекту его не называет', async () => {
    renderShell('/sandboxes/no-such-sandbox')
    const banner = await screen.findByRole('banner')
    expect(
      await screen.findByText('Песочница не найдена', undefined, {
        timeout: 5000,
      }),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(
        within(banner).getByText('Песочницы › Созданные'),
      ).toBeInTheDocument(),
    )
    expect(within(banner).queryByText(/no-such-sandbox/)).toBeNull()
  })

  it('режим сотрудника: каталог — «Готовые образы › Каталог», сеть — без пути', async () => {
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      ...(await api.getSettings()),
      simpleInterface: true,
    })
    const catalog = renderShell('/catalog')
    const catalogBanner = await screen.findByRole('banner')
    expect(
      within(catalogBanner).getByText('Готовые образы › Каталог'),
    ).toBeInTheDocument()
    catalog.view.unmount()

    const network = renderShell('/network')
    const networkBanner = await screen.findByRole('banner')
    expect(within(networkBanner).queryByRole('navigation')).toBeNull()
    network.view.unmount()
  })
})
