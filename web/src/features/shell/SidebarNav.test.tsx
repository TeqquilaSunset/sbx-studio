// Тесты боковой навигации. Выделение: подсвечен ровно один пункт — с самым
// длинным путём-префиксом адреса; дефект «двойное выделение»: на /settings/sbx
// подсвечивались и «Приложения», и «sbx». Свёрнутое меню (T-3.11.13): значок
// группы — кнопка, открывающая рядом список пунктов группы.

import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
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

/** Каркас со свёрнутым меню: состояние берётся из localStorage */
async function renderCollapsed(path: string) {
  window.localStorage.setItem('sbx.nav.collapsed', 'true')
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: [path] }),
  )
  render(<RouterProvider router={router} />)
  const nav = await screen.findByRole('navigation', { name: 'sbx-studio' })
  return { nav, router }
}

/** Имя ссылки: подпись для диктора (свёрнутое меню) или видимый текст */
const linkName = (link: HTMLElement) =>
  (link.getAttribute('aria-label') ?? link.textContent ?? '').trim()

describe('SidebarNav: свёрнутое меню (T-3.11.13)', () => {
  it('группы с вложенными пунктами — кнопки-значки; список пунктов открывается и ведёт адресом', async () => {
    const user = userEvent.setup()
    const { nav, router } = await renderCollapsed('/')

    // Прежде группа в свёрнутом меню была значком без ссылки — пункты
    // «Окружения», «Раздачи», «Диагностики», «Интеграций» и «Настроек»
    // были недоступны
    const groups = within(nav).getAllByRole('button', { expanded: false })
    expect(groups.map((group) => group.getAttribute('aria-label'))).toEqual([
      'Окружение',
      'Раздача',
      'Диагностика',
      'Интеграции',
      'Настройки',
    ])
    // Листья остаются ссылками, подписанными для диктора
    expect(within(nav).getAllByRole('link').map(linkName)).toEqual([
      'Обзор',
      'Запуски',
      'Песочницы',
      'Библиотека',
      'Образы',
      'Сеть',
    ])
    await user.click(groups[4] as HTMLElement)
    expect(groups[4]).toHaveAttribute('aria-expanded', 'true')
    const list = await screen.findByRole('list', { name: 'Настройки' })
    expect(
      within(list)
        .getAllByRole('link')
        .map((link) => link.textContent?.trim()),
    ).toEqual(['Приложения', 'sbx'])

    await user.click(within(list).getByRole('link', { name: 'sbx' }))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/settings/sbx'),
    )
    // Выбор закрывает список; значок группы подсвечен — открыт её пункт
    // (со сменой адреса группа перемонтируется — значок новый)
    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Настройки' })).toBeNull(),
    )
    const settings = within(nav).getByRole('button', { name: 'Настройки' })
    expect(settings).toHaveAttribute('aria-expanded', 'false')
    expect(settings).toHaveAttribute('data-active', 'true')
    // Другие группы не подсвечены
    expect(
      within(nav).getByRole('button', { name: 'Диагностика' }),
    ).not.toHaveAttribute('data-active')
  })

  it('Escape с фокусом в другом месте список не трогает и фокус не уводит', async () => {
    const user = userEvent.setup()
    const { nav } = await renderCollapsed('/')
    const group = within(nav).getByRole('button', { name: 'Диагностика' })
    await user.click(group)
    await screen.findByRole('list', { name: 'Диагностика' })

    // Escape предназначен диалогу или панели операций: фокус не в списке
    const elsewhere = within(nav).getByRole('button', {
      name: 'Развернуть меню',
    })
    elsewhere.focus()
    await user.keyboard('{Escape}')
    expect(
      screen.getByRole('list', { name: 'Диагностика' }),
    ).toBeInTheDocument()
    expect(elsewhere).toHaveFocus()
  })

  it('прокрутка содержания не закрывает список; прокрутка меню и размер окна закрывают', async () => {
    const user = userEvent.setup()
    const { nav } = await renderCollapsed('/diagnostics/logs')
    const group = within(nav).getByRole('button', { name: 'Диагностика' })

    await user.click(group)
    const list = await screen.findByRole('list', { name: 'Диагностика' })
    // Журнал демона автопрокручивается на каждую порцию строк
    fireEvent.scroll(document.getElementById('sbx-main') as HTMLElement)
    fireEvent.scroll(document.body)
    expect(screen.getByRole('list', { name: 'Диагностика' })).toBe(list)

    // Прокрутка самого меню смещает значок — список закрывается
    fireEvent.scroll(nav)
    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Диагностика' })).toBeNull(),
    )

    // Смена размера окна: фокус был в списке — возвращается значку
    await user.click(group)
    const reopened = await screen.findByRole('list', {
      name: 'Диагностика',
    })
    within(reopened).getByRole('link', { name: 'Журнал демона' }).focus()
    fireEvent(window, new Event('resize'))
    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Диагностика' })).toBeNull(),
    )
    expect(group).toHaveFocus()
  })

  it('смена адреса без клика закрывает список; на возврате он не открывается сам', async () => {
    const user = userEvent.setup()
    const { nav, router } = await renderCollapsed('/settings')
    const group = within(nav).getByRole('button', { name: 'Настройки' })
    await user.click(group)
    await screen.findByRole('list', { name: 'Настройки' })

    // Палитра команд, ссылка верхней строки, «Назад» — без щелчка по списку
    await router.navigate({ to: '/runs' })
    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Настройки' })).toBeNull(),
    )
    router.history.back()
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/settings'),
    )
    expect(screen.queryByRole('list', { name: 'Настройки' })).toBeNull()
    expect(
      within(nav).getByRole('button', { name: 'Настройки' }),
    ).toHaveAttribute('aria-expanded', 'false')
  })

  it('под значком не помещается — список открывается над ним; выше окна — прокручивается', async () => {
    const user = userEvent.setup()
    const { nav } = await renderCollapsed('/')
    const group = within(nav).getByRole('button', {
      name: 'Окружение',
    }) as HTMLElement
    vi.spyOn(group, 'getBoundingClientRect').mockReturnValue({
      top: window.innerHeight - 28,
      bottom: window.innerHeight - 4,
      left: 8,
      x: 8,
      y: window.innerHeight - 28,
      width: 40,
      height: 24,
      right: 48,
      toJSON: () => ({}),
    })
    await user.click(group)
    const list = await screen.findByRole('list', { name: 'Окружение' })
    // Привязан к нижнему краю значка, растёт вверх и не выше поля окна:
    // отступ от края 4 px и поле 8 px (jsdom записывает calc иначе)
    expect(list.style.bottom).toBe('4px')
    expect(list.style.top).toBe('')
    expect(list.style.maxHeight).toMatch(/12px/)
    expect(list).toHaveClass('overflow-y-auto')
  })

  it('Escape закрывает список и возвращает фокус значку; клик мимо закрывает', async () => {
    const user = userEvent.setup()
    const { nav } = await renderCollapsed('/')
    const group = within(nav).getByRole('button', { name: 'Диагностика' })

    await user.click(group)
    await screen.findByRole('list', { name: 'Диагностика' })
    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Диагностика' })).toBeNull(),
    )
    expect(group).toHaveFocus()
    expect(group).toHaveAttribute('aria-expanded', 'false')

    await user.click(group)
    await screen.findByRole('list', { name: 'Диагностика' })
    await user.click(document.body)
    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Диагностика' })).toBeNull(),
    )
  })

  it('кнопка сворачивания названа по делу и разворачивает меню с группами списком', async () => {
    const user = userEvent.setup()
    const { nav } = await renderCollapsed('/')
    // Прежде кнопка называлась «Показать панель операций» — подпись панели
    const toggle = within(nav).getByRole('button', { name: 'Развернуть меню' })
    await user.click(toggle)
    expect(
      within(nav).getByRole('button', { name: 'Свернуть меню' }),
    ).toBeInTheDocument()
    expect(within(nav).getByText('Настройки')).toBeInTheDocument()
    expect(within(nav).getAllByRole('link').map(linkName)).toEqual([
      'Обзор',
      'Запуски',
      'Песочницы',
      'Библиотека',
      'Образы',
      'Сеть',
      'Переменные',
      'Ключи',
      'Провайдеры',
      'Сертификаты',
      'Навыки',
      'Тома',
      'Импорт таров',
      'История сборок',
      'Хранилища',
      'Доктор',
      'Журнал демона',
      'MCP-серверы',
      'Приложения',
      'sbx',
    ])
  })
})
