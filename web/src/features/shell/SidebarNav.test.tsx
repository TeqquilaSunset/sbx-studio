// Тесты боковой навигации. Выделение: подсвечен ровно один пункт — с самым
// длинным путём-префиксом адреса; дефект «двойное выделение»: на /settings/sbx
// подсвечивались и «Настройки приложения», и «Настройки sbx». Свёрнутое меню (T-3.11.13): значок
// группы — кнопка, открывающая рядом список пунктов группы. Состав menu —
// целевая структура 01.01.2027 (T-3.14.2, T-3.14.27).

import {
  act,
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
import {
  clearFormState,
  getFormStates,
  setFormState,
} from '@/features/shell/form-state'
import { activeNavId, navItems, type NavItem } from '@/features/shell/nav'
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
    expect(await highlighted('/sandboxes')).toEqual(['Созданные'])
    expect(await highlighted('/sandboxes/demo')).toEqual(['Созданные'])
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

  it('журнал операций — отдельный пункт меню, подсвечен на своём экране', () => {
    expect(activeNavId('/operations')).toBe('diagnostics-operations')
    expect(activeNavId('/operations/abc')).toBe('diagnostics-operations')
  })
})

describe('SidebarNav: режим сотрудника (FR-APP-11)', () => {
  it('видны готовые образы, песочницы, ключи и провайдеры, сеть, диагностика и настройки', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      ...(await api.getSettings()),
      simpleInterface: true,
    })
    const history = createMemoryHistory({
      initialEntries: ['/catalog'],
    })
    render(<RouterProvider router={createAppRouter(history)} />)
    const nav = await screen.findByRole('navigation', { name: 'sbx-studio' })
    const labels = () =>
      within(nav)
        .getAllByRole('link')
        .map((link) => (link.textContent ?? '').trim())
    const group = (name: string) => within(nav).getByRole('button', { name })

    // Группы по умолчанию свёрнуты; группа открытого каталога открыта сама
    await waitFor(() => {
      expect(labels()).toEqual(['Каталог', 'Хранилища', 'Сеть'])
    })
    // Скрытых разделов нет в меню
    expect(within(nav).queryByRole('button', { name: 'Образы' })).toBeNull()
    expect(within(nav).queryByRole('button', { name: 'Интеграции' })).toBeNull()
    expect(within(nav).queryByText('Раздача')).toBeNull()
    expect(within(nav).queryByText('Библиотека')).toBeNull()
    expect(within(nav).queryByText('Обзор')).toBeNull()
    expect(within(nav).queryByText('Журнал демона')).toBeNull()

    // «Ключи и провайдеры» и «Сеть» видны сотруднику
    await user.click(group('Ключи и провайдеры'))
    expect(labels()).toEqual([
      'Каталог',
      'Хранилища',
      'Ключи',
      'Провайдеры',
      'Переменные окружения',
      'Сертификаты',
      'Сеть',
    ])
    expect(within(nav).getByRole('link', { name: 'Ключи' })).toHaveAttribute(
      'href',
      '/environment/keys',
    )
    // «Настройки» сокращены до «Приложение» и «sbx»
    await user.click(group('Настройки'))
    expect(labels()).toEqual([
      'Каталог',
      'Хранилища',
      'Сеть',
      'Приложение',
      'sbx',
    ])
    // «Диагностика» без журнала демона
    await user.click(group('Диагностика'))
    expect(labels()).toEqual([
      'Каталог',
      'Хранилища',
      'Сеть',
      'Доктор',
      'Операции',
    ])
    // «Песочницы» — профили запуска и созданные
    await user.click(group('Песочницы'))
    expect(labels()).toEqual([
      'Каталог',
      'Хранилища',
      'Профили запуска',
      'Созданные',
      'Сеть',
    ])
  })
})

describe('SidebarNav: группы развёрнутого меню (T-3.12.23)', () => {
  async function renderAt(path: string) {
    const history = createMemoryHistory({ initialEntries: [path] })
    const router = createAppRouter(history)
    const view = render(<RouterProvider router={router} />)
    const nav = await screen.findByRole('navigation', { name: 'sbx-studio' })
    return { nav, router, view }
  }

  it('по умолчанию все группы свёрнуты: ссылки «Ключи» нет, кнопка «Ключи и провайдеры» закрыта', async () => {
    const { nav } = await renderAt('/')
    expect(within(nav).queryByRole('link', { name: 'Ключи' })).toBeNull()
    const group = within(nav).getByRole('button', {
      name: 'Ключи и провайдеры',
    })
    expect(group).toHaveAttribute('aria-expanded', 'false')
  })

  it('клик по названию группы открывает её пункты; состояние переживает перемонтирование', async () => {
    const user = userEvent.setup()
    const { nav, view } = await renderAt('/')
    const group = within(nav).getByRole('button', {
      name: 'Ключи и провайдеры',
    })
    await user.click(group)
    expect(group).toHaveAttribute('aria-expanded', 'true')
    expect(within(nav).getByRole('link', { name: 'Ключи' })).toHaveAttribute(
      'href',
      '/environment/keys',
    )
    expect(
      JSON.parse(window.localStorage.getItem('sbx.nav.closedGroups') ?? '[]'),
    ).not.toContain('environment')

    view.unmount()
    const again = await renderAt('/')
    expect(
      within(again.nav).getByRole('button', { name: 'Ключи и провайдеры' }),
    ).toHaveAttribute('aria-expanded', 'true')
    expect(
      within(again.nav).getByRole('link', { name: 'Ключи' }),
    ).toBeInTheDocument()
  })

  it('на адресе /settings/sbx группа «Настройки» открыта сама', async () => {
    const { nav } = await renderAt('/settings/sbx')
    const group = within(nav).getByRole('button', { name: 'Настройки' })
    await waitFor(() => expect(group).toHaveAttribute('aria-expanded', 'true'))
    expect(within(nav).getByRole('link', { name: 'sbx' })).toBeInTheDocument()
    // Остальные группы остались свёрнутыми
    expect(
      within(nav).getByRole('button', { name: 'Ключи и провайдеры' }),
    ).toHaveAttribute('aria-expanded', 'false')
  })

  it('«Операции» — пункт «Диагностики» между «Доктором» и «Журналом демона»', async () => {
    const user = userEvent.setup()
    const { nav } = await renderAt('/')
    await user.click(within(nav).getByRole('button', { name: 'Диагностика' }))
    const links = within(nav)
      .getAllByRole('link')
      .filter((link) =>
        ['Доктор', 'Операции', 'Журнал демона'].includes(
          (link.textContent ?? '').trim(),
        ),
      )
    expect(links.map((link) => (link.textContent ?? '').trim())).toEqual([
      'Доктор',
      'Операции',
      'Журнал демона',
    ])
    expect(links[1]).toHaveAttribute('href', '/operations')
  })

  it('«Тома» и «Навыки агентов» лежат в «Интеграциях»: в «Ключах и провайдерах» их нет', async () => {
    const user = userEvent.setup()
    const { nav } = await renderAt('/')
    await user.click(
      within(nav).getByRole('button', { name: 'Ключи и провайдеры' }),
    )
    expect(within(nav).queryByRole('link', { name: 'Тома' })).toBeNull()
    expect(
      within(nav).queryByRole('link', { name: 'Навыки агентов' }),
    ).toBeNull()

    await user.click(within(nav).getByRole('button', { name: 'Интеграции' }))
    expect(
      within(nav).getByRole('link', { name: 'MCP-серверы' }),
    ).toHaveAttribute('href', '/integrations/mcp')
    expect(within(nav).getByRole('link', { name: 'Тома' })).toHaveAttribute(
      'href',
      '/integrations/volumes',
    )
    expect(
      within(nav).getByRole('link', { name: 'Навыки агентов' }),
    ).toHaveAttribute('href', '/environment/skills')
  })

  it('вручную свёрнутая группа открытого раздела остаётся свёрнутой до смены адреса', async () => {
    const user = userEvent.setup()
    const { nav, router } = await renderAt('/settings/sbx')
    const group = within(nav).getByRole('button', { name: 'Настройки' })
    await waitFor(() => expect(group).toHaveAttribute('aria-expanded', 'true'))
    await user.click(group)
    expect(group).toHaveAttribute('aria-expanded', 'false')
    expect(within(nav).queryByRole('link', { name: 'sbx' })).toBeNull()

    // Смена адреса на пункт той же группы разворачивает её снова
    await router.navigate({ to: '/settings' })
    await waitFor(() =>
      expect(
        within(nav).getByRole('button', { name: 'Настройки' }),
      ).toHaveAttribute('aria-expanded', 'true'),
    )
  })

  it('аккордеон: ручное открытие группы сворачивает прежнюю, группа раздела остаётся', async () => {
    const user = userEvent.setup()
    const { nav } = await renderAt('/settings/sbx')
    const button = (name: string) => within(nav).getByRole('button', { name })
    await waitFor(() =>
      expect(button('Настройки')).toHaveAttribute('aria-expanded', 'true'),
    )

    // Группа открытого раздела остаётся раскрытой рядом с ручной
    await user.click(button('Ключи и провайдеры'))
    expect(button('Ключи и провайдеры')).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(button('Настройки')).toHaveAttribute('aria-expanded', 'true')

    // Следующая ручная группа сворачивает прежнюю ручную, не трогая раздел
    await user.click(button('Интеграции'))
    expect(button('Интеграции')).toHaveAttribute('aria-expanded', 'true')
    expect(button('Ключи и провайдеры')).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    expect(button('Настройки')).toHaveAttribute('aria-expanded', 'true')

    const open = within(nav)
      .getAllByRole('button')
      .filter((item) => item.getAttribute('aria-expanded') === 'true')
      .map((item) => (item.textContent ?? '').trim())
    expect(open.sort()).toEqual(['Интеграции', 'Настройки'])
  })

  it('аккордеон: без группы раздела открыта только последняя ручная группа', async () => {
    const user = userEvent.setup()
    const { nav, view } = await renderAt('/')
    const button = (name: string) => within(nav).getByRole('button', { name })

    await user.click(button('Ключи и провайдеры'))
    expect(button('Ключи и провайдеры')).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    await user.click(button('Образы'))
    expect(button('Образы')).toHaveAttribute('aria-expanded', 'true')
    expect(button('Ключи и провайдеры')).toHaveAttribute(
      'aria-expanded',
      'false',
    )

    // Состояние по-прежнему запоминается: после перемонтирования открыты «Образы»
    view.unmount()
    const again = await renderAt('/')
    expect(
      within(again.nav).getByRole('button', { name: 'Образы' }),
    ).toHaveAttribute('aria-expanded', 'true')
    expect(
      within(again.nav).getByRole('button', { name: 'Ключи и провайдеры' }),
    ).toHaveAttribute('aria-expanded', 'false')
  })

  it('аккордеон: при переходе в другой раздел прежняя группа сворачивается, ручная остаётся', async () => {
    const user = userEvent.setup()
    const { nav, router } = await renderAt('/settings/sbx')
    const button = (name: string) => within(nav).getByRole('button', { name })
    await waitFor(() =>
      expect(button('Настройки')).toHaveAttribute('aria-expanded', 'true'),
    )
    // Ручная группа «Интеграции» рядом с группой раздела
    await user.click(button('Интеграции'))
    expect(button('Настройки')).toHaveAttribute('aria-expanded', 'true')
    expect(button('Интеграции')).toHaveAttribute('aria-expanded', 'true')

    // Уход из «Настроек» сворачивает их, ручная группа остаётся
    await router.navigate({ to: '/runs' })
    await waitFor(() =>
      expect(button('Настройки')).toHaveAttribute('aria-expanded', 'false'),
    )
    expect(button('Интеграции')).toHaveAttribute('aria-expanded', 'true')
    // Группа нового раздела открывается рядом с ручной
    await waitFor(() =>
      expect(button('Песочницы')).toHaveAttribute('aria-expanded', 'true'),
    )

    await router.navigate({ to: '/environment/keys' })
    await waitFor(() =>
      expect(button('Ключи и провайдеры')).toHaveAttribute(
        'aria-expanded',
        'true',
      ),
    )
    expect(button('Интеграции')).toHaveAttribute('aria-expanded', 'true')
  })

  it('при запрете локального хранения меню рисуется по умолчанию', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage denied')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage denied')
    })
    const { nav } = await renderAt('/')
    const group = within(nav).getByRole('button', {
      name: 'Ключи и провайдеры',
    })
    expect(group).toHaveAttribute('aria-expanded', 'false')
  })

  it('значки всех пунктов меню различны', () => {
    const icons = new Set<string>()
    let count = 0
    const walk = (items: readonly NavItem[]) => {
      for (const item of items) {
        count += 1
        icons.add(item.icon.displayName ?? '')
        if (item.children !== undefined) walk(item.children)
      }
    }
    walk(navItems)
    expect(count).toBeGreaterThan(0)
    expect(icons.size).toBe(count)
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

    const groups = within(nav).getAllByRole('button', { expanded: false })
    expect(groups.map((group) => group.getAttribute('aria-label'))).toEqual([
      'Готовые образы',
      'Песочницы',
      'Образы',
      'Ключи и провайдеры',
      'Интеграции',
      'Диагностика',
      'Настройки',
    ])
    // Листья остаются ссылками, подписанными для диктора
    expect(within(nav).getAllByRole('link').map(linkName)).toEqual([
      'Обзор',
      'Сеть',
      'Библиотека',
    ])
    await user.click(groups[6] as HTMLElement)
    expect(groups[6]).toHaveAttribute('aria-expanded', 'true')
    const list = await screen.findByRole('list', { name: 'Настройки' })
    expect(
      within(list)
        .getAllByRole('link')
        .map((link) => link.textContent?.trim()),
    ).toEqual(['Приложение', 'sbx'])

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
      name: 'Ключи и провайдеры',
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
    const list = await screen.findByRole('list', {
      name: 'Ключи и провайдеры',
    })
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
    // Группы списком — кнопки-названия, свёрнутые по умолчанию
    expect(
      within(nav).getByRole('button', { name: 'Настройки' }),
    ).toHaveAttribute('aria-expanded', 'false')
    expect(within(nav).getAllByRole('link').map(linkName)).toEqual([
      'Обзор',
      'Сеть',
      'Библиотека',
    ])
    expect(
      within(nav)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-expanded'))
        .filter((value) => value !== null),
    ).toEqual(['false', 'false', 'false', 'false', 'false', 'false', 'false'])
  })
})

describe('SidebarNav: несохранённые изменения формы (T-3.12.20)', () => {
  async function renderSidebar(path: string) {
    const history = createMemoryHistory({ initialEntries: [path] })
    const router = createAppRouter(history)
    render(<RouterProvider router={router} />)
    const nav = await screen.findByRole('navigation', { name: 'sbx-studio' })
    return { nav }
  }

  afterEach(() => {
    act(() => {
      for (const key of [...getFormStates().keys()]) clearFormState(key)
    })
  })

  it('у пункта «Профили запуска» точка и подпись для диктора, пока форма изменена', async () => {
    const user = userEvent.setup()
    const { nav } = await renderSidebar('/')
    await user.click(within(nav).getByRole('button', { name: 'Песочницы' }))
    const findLink = () =>
      within(nav).getByRole('link', { name: /^Профили запуска/ })
    expect(findLink().querySelector('.sbx-nav-dirty')).toBeNull()
    expect(
      within(findLink()).queryByText('есть несохранённые изменения'),
    ).toBeNull()

    act(() => {
      setFormState('profile', { dirty: true, saving: false })
    })
    const link = findLink()
    expect(link.querySelector('.sbx-nav-dirty')).not.toBeNull()
    expect(
      within(link).getByText('есть несохранённые изменения'),
    ).toBeInTheDocument()

    act(() => {
      setFormState('profile', { dirty: false, saving: false })
    })
    expect(findLink().querySelector('.sbx-nav-dirty')).toBeNull()
    expect(
      within(findLink()).queryByText('есть несохранённые изменения'),
    ).toBeNull()
  })

  it('вложенный пункт «Провайдеры» тоже получает точку', async () => {
    const user = userEvent.setup()
    const { nav } = await renderSidebar('/')
    act(() => {
      setFormState('provider', { dirty: true, saving: false })
    })
    await user.click(
      within(nav).getByRole('button', { name: 'Ключи и провайдеры' }),
    )
    const link = within(nav).getByRole('link', { name: /^Провайдеры/ })
    expect(link.querySelector('.sbx-nav-dirty')).not.toBeNull()
    expect(
      within(link).getByText('есть несохранённые изменения'),
    ).toBeInTheDocument()
  })

  it('в свёрнутом меню подпись пункта содержит признак несохранённых изменений', async () => {
    const user = userEvent.setup()
    act(() => {
      setFormState('profile', { dirty: true, saving: false })
    })
    const { nav } = await renderCollapsed('/')
    await user.click(within(nav).getByRole('button', { name: 'Песочницы' }))
    const list = await screen.findByRole('list', { name: 'Песочницы' })
    const link = within(list).getByRole('link', {
      name: 'Профили запуска: есть несохранённые изменения',
    })
    expect(link).toHaveAttribute(
      'title',
      'Профили запуска: есть несохранённые изменения',
    )
    expect(link.querySelector('.sbx-nav-dirty')).not.toBeNull()
  })

  it('в свёрнутом меню вложенный пункт списка группы тоже подписан', async () => {
    const user = userEvent.setup()
    act(() => {
      setFormState('provider', { dirty: true, saving: false })
    })
    const { nav } = await renderCollapsed('/')
    await user.click(
      within(nav).getByRole('button', { name: 'Ключи и провайдеры' }),
    )
    const list = await screen.findByRole('list', { name: 'Ключи и провайдеры' })
    const link = within(list).getByRole('link', {
      name: 'Провайдеры: есть несохранённые изменения',
    })
    expect(link).toHaveAttribute(
      'title',
      'Провайдеры: есть несохранённые изменения',
    )
    expect(link.querySelector('.sbx-nav-dirty')).not.toBeNull()
  })
})
