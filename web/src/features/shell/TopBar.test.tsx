// Тесты верхней строки (6.3, T-3.12.24): путь к экрану «раздел › пункт › хвост»;
// на страницах верхнего уровня названия нет — заголовок страницы остаётся один.

import { render, screen, waitFor, within } from '@testing-library/react'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'

function renderShell(path: string) {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = createAppRouter(history)
  const view = render(<RouterProvider router={router} />)
  return { view }
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  window.localStorage.clear()
})

describe('TopBar: путь к экрану (T-3.12.24)', () => {
  it('/environment/keys → «Окружение › Ключи»', async () => {
    renderShell('/environment/keys')
    const banner = await screen.findByRole('banner')
    expect(within(banner).getByText('Окружение › Ключи')).toBeInTheDocument()
  })

  it('путь к экрану — навигация с подписью (T-3.13.116)', async () => {
    renderShell('/environment/keys')
    const banner = await screen.findByRole('banner')
    const trail = within(banner).getByRole('navigation', {
      name: 'Путь к экрану',
    })
    expect(trail.tagName).toBe('NAV')
    expect(trail).toHaveTextContent('Окружение › Ключи')
  })

  it('на странице верхнего уровня без пути навигации нет', async () => {
    renderShell('/sandboxes')
    const banner = await screen.findByRole('banner')
    expect(within(banner).queryByRole('navigation')).toBeNull()
  })

  it('/settings → «Настройки приложения» без владельца «Настройки»', async () => {
    renderShell('/settings')
    const banner = await screen.findByRole('banner')
    expect(within(banner).getByText('Настройки приложения')).toBeInTheDocument()
    expect(within(banner).queryByText(/Настройки ›/)).toBeNull()
  })

  it('/settings/sbx → «Настройки sbx»', async () => {
    renderShell('/settings/sbx')
    const banner = await screen.findByRole('banner')
    expect(within(banner).getByText('Настройки sbx')).toBeInTheDocument()
  })

  it('/sandboxes/dotnet10 → «Песочницы › dotnet10»', async () => {
    renderShell('/sandboxes/dotnet10')
    const banner = await screen.findByRole('banner')
    expect(within(banner).getByText('Песочницы › dotnet10')).toBeInTheDocument()
  })

  it('страницы верхнего уровня без вложенного адреса названия не показывают', async () => {
    const cases = [
      { path: '/sandboxes', title: 'Песочницы' },
      { path: '/', title: 'Обзор' },
      { path: '/runs', title: 'Запуски' },
    ]
    for (const { path, title } of cases) {
      const { view } = renderShell(path)
      const banner = await screen.findByRole('banner')
      expect(within(banner).queryByText(title), path).toBeNull()
      view.unmount()
    }
  })

  it('заголовок вкладки страниц верхнего уровня — «<Раздел> — sbx-studio»', async () => {
    const cases = [
      { path: '/', title: 'Обзор' },
      { path: '/runs', title: 'Запуски' },
      { path: '/sandboxes', title: 'Песочницы' },
      { path: '/library', title: 'Библиотека' },
      { path: '/images', title: 'Образы' },
      { path: '/network', title: 'Сеть' },
    ]
    for (const { path, title } of cases) {
      const { view } = renderShell(path)
      await screen.findByRole('banner')
      await waitFor(() =>
        expect(document.title, path).toBe(`${title} — sbx-studio`),
      )
      view.unmount()
    }
  })

  it('/runs/new → «Запуски › Новый профиль»', async () => {
    renderShell('/runs/new')
    const banner = await screen.findByRole('banner')
    expect(
      within(banner).getByText('Запуски › Новый профиль'),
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
      expect(within(banner).getByText('Песочницы')).toBeInTheDocument(),
    )
    expect(within(banner).queryByText(/no-such-sandbox/)).toBeNull()
  })
})
