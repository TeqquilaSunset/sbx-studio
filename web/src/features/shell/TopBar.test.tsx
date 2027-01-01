// Тесты верхней строки (6.3, FR-NAV-01/02, T-3.14.21/22): крошки на
// вложенных экранах «раздел › объект › вкладка» со ссылками на уровни,
// на страницах верхнего уровня крошек нет — заголовок страницы один;
// кнопки «Назад»/«Вперёд» выключены при прямом входе. Целевая структура
// меню — 01.01.2027 (T-3.14.2, T-3.14.27).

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
  return { view, router }
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('TopBar: крошки и кнопки истории (T-3.14.21, T-3.14.22)', () => {
  it('страница верхнего уровня крошек не показывает', async () => {
    renderShell('/environment/keys')
    const banner = await screen.findByRole('banner')
    expect(within(banner).queryByRole('navigation')).toBeNull()
    expect(within(banner).queryByText('Ключи')).toBeNull()
  })

  it('крошки — навигация с подписью (T-3.13.116)', async () => {
    renderShell('/sandboxes/dotnet10?tab=network')
    const banner = await screen.findByRole('banner')
    const crumbs = within(banner).getByRole('navigation', {
      name: 'Хлебные крошки',
    })
    expect(crumbs.tagName).toBe('NAV')
    expect(crumbs).toHaveTextContent('Песочницы')
    expect(crumbs).toHaveTextContent('dotnet10')
    expect(crumbs).toHaveTextContent('Сеть')
    expect(
      within(crumbs).getByRole('link', { name: 'Песочницы' }),
    ).toHaveAttribute('href', '/sandboxes')
    expect(
      within(crumbs).getByRole('link', { name: 'dotnet10' }),
    ).toHaveAttribute('href', '/sandboxes/dotnet10')
    const current = within(crumbs).getByText('Сеть')
    expect(current).toHaveAttribute('aria-current', 'page')
    expect(current.closest('a')).toBeNull()
  })

  it('карточка песочницы по умолчанию — вкладка «Обзор»', async () => {
    renderShell('/sandboxes/dotnet10')
    const banner = await screen.findByRole('banner')
    const crumbs = within(banner).getByRole('navigation', {
      name: 'Хлебные крошки',
    })
    expect(within(crumbs).getByText('Обзор')).toHaveAttribute(
      'aria-current',
      'page',
    )
  })

  it('редактор образа: «Образы › dotnet10 › вкладка»', async () => {
    renderShell('/images?image=dotnet10&tab=source')
    const banner = await screen.findByRole('banner')
    const crumbs = within(banner).getByRole('navigation', {
      name: 'Хлебные крошки',
    })
    expect(
      within(crumbs).getByRole('link', { name: 'Образы' }),
    ).toHaveAttribute('href', '/images')
    expect(within(crumbs).getByText('dotnet10')).toBeInTheDocument()
    expect(within(crumbs).getByText('Исходник')).toHaveAttribute(
      'aria-current',
      'page',
    )
  })

  it('/runs/new → «Песочницы › Профили запуска › Новый профиль»', async () => {
    renderShell('/runs/new')
    const banner = await screen.findByRole('banner')
    const crumbs = within(banner).getByRole('navigation', {
      name: 'Хлебные крошки',
    })
    expect(crumbs).toHaveTextContent('Песочницы›Профили запуска›Новый профиль')
    expect(within(crumbs).getByText('Новый профиль')).toHaveAttribute(
      'aria-current',
      'page',
    )
  })

  it('/operations/<id> → «Диагностика › Операции › abc»', async () => {
    renderShell('/operations/abc')
    const banner = await screen.findByRole('banner')
    const crumbs = within(banner).getByRole('navigation', {
      name: 'Хлебные крошки',
    })
    expect(
      within(crumbs).getByRole('link', { name: 'Операции' }),
    ).toHaveAttribute('href', '/operations')
    expect(within(crumbs).getByText('abc')).toHaveAttribute(
      'aria-current',
      'page',
    )
  })

  it('страницы верхнего уровня без вложенного адреса названия не показывают', async () => {
    const cases = [
      { path: '/', title: 'Обзор' },
      { path: '/network', title: 'Сеть' },
      { path: '/library', title: 'Библиотека' },
      // «Образы» — единственный пункт группы с тем же названием: владелец не дублируется
      { path: '/images', title: 'Образы' },
      { path: '/settings', title: 'Настройки приложения' },
    ]
    for (const { path, title } of cases) {
      const { view } = renderShell(path)
      const banner = await screen.findByRole('banner')
      expect(within(banner).queryByText(title), path).toBeNull()
      expect(within(banner).queryByRole('navigation'), path).toBeNull()
      view.unmount()
    }
  })

  it('заголовок вкладки: у страницы раздела — название раздела, у вложенной — крошки', async () => {
    const cases = [
      { path: '/', title: 'Обзор — sbx-studio' },
      { path: '/network', title: 'Сеть — sbx-studio' },
      { path: '/library', title: 'Библиотека — sbx-studio' },
      { path: '/images', title: 'Образы — sbx-studio' },
      { path: '/environment/keys', title: 'Ключи — sbx-studio' },
      { path: '/settings', title: 'Настройки приложения — sbx-studio' },
      { path: '/runs', title: 'Профили запуска — sbx-studio' },
      { path: '/sandboxes', title: 'Созданные песочницы — sbx-studio' },
      {
        path: '/sandboxes/dotnet10?tab=network',
        title: 'Песочницы › dotnet10 › Сеть — sbx-studio',
      },
    ]
    for (const { path, title } of cases) {
      const { view } = renderShell(path)
      await screen.findByRole('banner')
      await waitFor(() => expect(document.title, path).toBe(title))
      view.unmount()
    }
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
        within(banner).getByRole('navigation', { name: 'Хлебные крошки' }),
      ).toHaveTextContent('Песочницы'),
    )
    expect(within(banner).queryByText(/no-such-sandbox/)).toBeNull()
  })

  it('режим сотрудника: каталог — без крошек, карточка песочницы — с крошками', async () => {
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      ...(await api.getSettings()),
      simpleInterface: true,
    })
    const catalog = renderShell('/catalog')
    const catalogBanner = await screen.findByRole('banner')
    expect(within(catalogBanner).queryByRole('navigation')).toBeNull()
    catalog.view.unmount()

    const sandbox = renderShell('/sandboxes/dotnet10?tab=ports')
    const sandboxBanner = await screen.findByRole('banner')
    const crumbs = within(sandboxBanner).getByRole('navigation', {
      name: 'Хлебные крошки',
    })
    expect(crumbs).toHaveTextContent('Песочницы›dotnet10›Порты')
    sandbox.view.unmount()
  })

  it('при прямом входе «Назад» и «Вперёд» выключены', async () => {
    renderShell('/diagnostics')
    await screen.findByRole('banner')
    expect(screen.getByTestId('nav-back')).toBeDisabled()
    expect(screen.getByTestId('nav-forward')).toBeDisabled()
    expect(
      screen.getByRole('button', { name: 'Последние страницы' }),
    ).toBeDisabled()
  })
})
