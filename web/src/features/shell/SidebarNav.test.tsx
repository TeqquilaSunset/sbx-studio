// Тесты выделения в боковой навигации: подсвечен ровно один пункт —
// с самым длинным путём-префиксом адреса. Дефект «двойное выделение»:
// на /settings/sbx подсвечивались и «Приложения», и «sbx».

import { render, screen, waitFor, within } from '@testing-library/react'
import { RouterProvider } from '@tanstack/react-router'
import { createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { activeNavId } from '@/features/shell/nav'
import { api } from '@/shared/api'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

async function highlighted(path: string): Promise<string[]> {
  const history = createMemoryHistory({ initialEntries: [path] })
  const view = render(<RouterProvider router={createAppRouter(history)} />)
  const nav = await screen.findByRole('navigation', { name: 'sbx-studio' })
  const labels = within(nav)
    .getAllByRole('link')
    .filter((link) => link.getAttribute('data-active') === 'true')
    .map((link) => (link.textContent ?? '').trim())
  // Несколько адресов в одном тесте: предыдущее дерево убираем
  view.unmount()
  return labels
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('SidebarNav: одно выделение', () => {
  it('вложенный адрес подсвечивает только вложенный пункт', async () => {
    expect(await highlighted('/settings/sbx')).toEqual(['sbx'])
    expect(await highlighted('/diagnostics/logs')).toEqual(['Журнал демона'])
  })

  it('адрес без вложенного пункта подсвечивает раздел-владелец', async () => {
    expect(await highlighted('/sandboxes')).toEqual(['Песочницы'])
    expect(await highlighted('/sandboxes/demo')).toEqual(['Песочницы'])
    // Каталог хранилища — вложенный маршрут без своего пункта меню
    expect(await highlighted('/distribution/stores/corp-nexus')).toEqual([
      'Хранилища',
    ])
    // Параметры адреса на выделение не влияют
    expect(await highlighted('/environment/keys?host=api.z.ai')).toEqual([
      'Ключи',
    ])
    // Якорь «Доктора» — тот же раздел
    expect(await highlighted('/diagnostics#disk')).toEqual(['Доктор'])
  })

  it('экран журнала операций не подсвечивает ничего', () => {
    expect(activeNavId('/operations/abc')).toBeNull()
  })
})

describe('SidebarNav: упрощённый режим (FR-APP-08)', () => {
  it('остаются запуск, хранилища, диагностика и настройки; хранилища — сами по себе', async () => {
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      ...(await api.getSettings()),
      simpleInterface: true,
    })
    const history = createMemoryHistory({
      initialEntries: ['/distribution/stores'],
    })
    render(<RouterProvider router={createAppRouter(history)} />)
    const nav = await screen.findByRole('navigation', { name: 'sbx-studio' })
    const labels = () =>
      within(nav)
        .getAllByRole('link')
        .map((link) => (link.textContent ?? '').trim())

    await waitFor(() => {
      expect(labels()).toEqual([
        'Обзор',
        'Запуски',
        'Песочницы',
        'Хранилища',
        'Доктор',
        'Журнал демона',
        'Приложения',
        'sbx',
      ])
    })
    // Хранилища — самостоятельный пункт: название группы «Раздача» не показывается
    expect(within(nav).queryByText('Раздача')).toBeNull()
    // На адресе хранилищ подсвечен он сам
    expect(
      within(nav)
        .getAllByRole('link')
        .filter((link) => link.getAttribute('data-active') === 'true')
        .map((link) => (link.textContent ?? '').trim()),
    ).toEqual(['Хранилища'])
  })
})
