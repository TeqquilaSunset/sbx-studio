// Интеграционные тесты навигации с роутером в памяти (FR-NAV-01…05,
// T-3.14.21/22/24/25): история переходов, подсказки и список последних
// страниц, правила истории (вкладки и редактор по query-параметру — замена),
// закрытие модальных окон кнопкой «Назад», возврат прокрутки, ссылки возврата
// и события из оболочки приложения.

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { resetMockSettings } from '@/shared/api/mock/mock-api'
import { resetMockLibrary } from '@/shared/api/mock/world'
import { resetDialogStack } from '@/shared/ui/dialog-stack'

function renderApp(path: string) {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = createAppRouter(history)
  const view = render(<RouterProvider router={router} />)
  return { router, history, view }
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  resetMockLibrary()
  resetDialogStack()
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('Назад и Вперёд (T-3.14.22)', () => {
  it('при прямом входе кнопки выключены; после переходов работают и называют страницу', async () => {
    const user = userEvent.setup()
    const { router } = renderApp('/diagnostics')
    await screen.findByRole('banner')

    const back = screen.getByTestId('nav-back')
    const forward = screen.getByTestId('nav-forward')
    expect(back).toBeDisabled()
    expect(forward).toBeDisabled()

    await act(async () => {
      await router.navigate({ to: '/operations' })
    })
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/operations'),
    )
    expect(back).toBeEnabled()
    expect(forward).toBeDisabled()
    expect(back).toHaveAccessibleName('Назад: Доктор')
    expect(back).toHaveAttribute('title', 'Назад: Доктор')

    await user.click(back)
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/diagnostics'),
    )
    expect(forward).toBeEnabled()
    expect(forward).toHaveAccessibleName('Вперёд: Операции')

    await user.click(forward)
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/operations'),
    )
    expect(back).toHaveAccessibleName('Назад: Доктор')
  })

  it('повторный переход на ту же страницу записи не создаёт', async () => {
    const { router, history } = renderApp('/diagnostics')
    await screen.findByRole('banner')
    await act(async () => {
      await router.navigate({ to: '/operations' })
    })
    const length = history.length
    expect(length).toBe(2)
    await act(async () => {
      await router.navigate({ to: '/operations' })
    })
    expect(history.length).toBe(length)
  })

  it('список последних страниц: название и адрес, выбор, Escape, клик мимо', async () => {
    const user = userEvent.setup()
    const { router } = renderApp('/diagnostics')
    await screen.findByRole('banner')
    await act(async () => {
      await router.navigate({ to: '/operations' })
    })
    await act(async () => {
      await router.navigate({ to: '/runs' })
    })
    await waitFor(() => expect(router.state.location.pathname).toBe('/runs'))

    const toggle = screen.getByRole('button', { name: 'Последние страницы' })
    expect(toggle).toBeEnabled()
    await user.click(toggle)
    const menu = await screen.findByRole('menu', {
      name: 'Последние страницы',
    })
    const items = within(menu).getAllByRole('menuitem')
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent('Операции')
    expect(items[0]).toHaveTextContent('/operations')
    expect(items[1]).toHaveTextContent('Доктор')
    expect(items[1]).toHaveTextContent('/diagnostics')
    // Текущая страница в список не входит
    expect(menu).not.toHaveTextContent('Профили запуска')
    // Фокус — на первом пункте; стрелки двигают
    expect(items[0]).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(items[1]).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(toggle).toHaveFocus()

    // Клик мимо закрывает список
    await user.click(toggle)
    await screen.findByRole('menu')
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()

    // Выбор пункта переводит на страницу
    await user.click(toggle)
    await user.click(
      within(await screen.findByRole('menu')).getByRole('menuitem', {
        name: /Доктор/,
      }),
    )
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/diagnostics'),
    )
  })
})

describe('Правила истории (T-3.14.24)', () => {
  it('вкладки не пишутся в историю: переключение заменяет запись', async () => {
    const user = userEvent.setup()
    const { router, history } = renderApp('/diagnostics')
    await screen.findByRole('banner')
    await act(async () => {
      await router.navigate({ to: '/network' })
    })
    await screen.findByRole('heading', { name: 'Сеть', level: 1 })
    const length = history.length
    await user.click(screen.getByRole('tab', { name: 'Доступ' }))
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ tab: 'access' }),
    )
    expect(history.length).toBe(length)
  })

  it('редактор образа по query-параметру не растёт в истории и не открывается «Назад»', async () => {
    const user = userEvent.setup()
    const { router, history } = renderApp('/diagnostics')
    await screen.findByRole('banner')
    await act(async () => {
      await router.navigate({ to: '/images' })
    })
    await screen.findByRole('heading', { name: 'Образы', level: 1 })
    const beforeOpen = history.length
    const row = await waitFor(() => {
      const element = document.querySelector<HTMLElement>(
        '[data-image-id="dotnet10"]',
      )
      if (element === null) throw new Error('строка dotnet10 не найдена')
      return element
    })
    await user.click(within(row).getByRole('button', { name: 'Открыть' }))
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ image: 'dotnet10' }),
    )
    expect(history.length).toBe(beforeOpen)

    // Закрытие редактора — замена записи, а не новая запись
    await user.click(screen.getByRole('button', { name: 'Назад' }))
    await waitFor(() => expect(router.state.location.search).toEqual({}))
    expect(history.length).toBe(beforeOpen)

    // «Назад» ведёт на предыдущий экран, а не снова в редактор
    await user.click(screen.getByTestId('nav-back'))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/diagnostics'),
    )
    await user.click(screen.getByTestId('nav-forward'))
    await waitFor(() => expect(router.state.location.pathname).toBe('/images'))
    expect(router.state.location.search).toEqual({})
  })

  it('диалог импорта по ?import=1 очищает адрес заменой и не растит историю', async () => {
    const user = userEvent.setup()
    const { router, history } = renderApp('/diagnostics')
    await screen.findByRole('banner')
    await act(async () => {
      await router.navigate({
        to: '/distribution/tars',
        search: { import: '1' },
      })
    })
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/distribution/tars'),
    )
    await waitFor(() => expect(router.state.location.search).toEqual({}))
    expect(history.length).toBe(2)

    // «Назад» возвращает на прежний экран, а не открывает диалог снова
    await user.click(screen.getByTestId('nav-back'))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/diagnostics'),
    )
  })

  it('вкладка карточки песочницы пишется заменой и восстанавливается возвратом', async () => {
    const user = userEvent.setup()
    const { router, history } = renderApp('/diagnostics')
    await screen.findByRole('banner')
    await act(async () => {
      await router.navigate({
        to: '/sandboxes/$name',
        params: { name: 'dotnet10' },
      })
    })
    await screen.findByRole('heading', { name: 'Песочница: dotnet10' })
    const length = history.length
    await user.click(screen.getByRole('tab', { name: 'Порты' }))
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ tab: 'ports' }),
    )
    expect(history.length).toBe(length)

    // Уходим на другой экран и возвращаемся — вкладка та же
    await act(async () => {
      await router.navigate({ to: '/operations' })
    })
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/operations'),
    )
    await user.click(screen.getByTestId('nav-back'))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/sandboxes/dotnet10'),
    )
    expect(router.state.location.search).toMatchObject({ tab: 'ports' })
    expect(
      await screen.findByRole('tab', { name: 'Порты', selected: true }),
    ).toBeInTheDocument()
  })

  it('«Назад» при открытом диалоге закрывает верхнее окно и остаётся на экране', async () => {
    const user = userEvent.setup()
    const { router, history } = renderApp('/diagnostics')
    await screen.findByRole('banner')
    await act(async () => {
      await router.navigate({ to: '/operations' })
    })
    await screen.findByRole('heading', { name: 'Операции', level: 1 })
    const length = history.length

    // Панель операций — модальное окно со своим стеком
    await user.click(screen.getByTestId('operations-toggle'))
    const panel = await screen.findByRole('dialog', { name: 'Операции' })
    expect(panel).toHaveAttribute('data-open', 'true')

    await user.click(screen.getByTestId('nav-back'))
    await waitFor(() => expect(panel).toHaveAttribute('data-open', 'false'))
    expect(router.state.location.pathname).toBe('/operations')
    expect(history.length).toBe(length)

    // Второе «Назад» уже уходит по истории
    await user.click(screen.getByTestId('nav-back'))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/diagnostics'),
    )
  })

  it('палитра команд закрывается «Назад»', async () => {
    const user = userEvent.setup()
    const { router } = renderApp('/diagnostics')
    await screen.findByRole('banner')
    await act(async () => {
      await router.navigate({ to: '/operations' })
    })

    await user.keyboard('{Control>}k')
    const palette = await screen.findByRole('dialog', {
      name: 'Открыть палитру команд',
    })
    await user.click(screen.getByTestId('nav-back'))
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Открыть палитру команд' }),
      ).not.toBeInTheDocument(),
    )
    expect(router.state.location.pathname).toBe('/operations')
    expect(palette).toBeDefined()
  })
})

describe('Возврат прокрутки (T-3.14.24)', () => {
  it('новый переход сбрасывает прокрутку, «Назад»/«Вперёд» восстанавливают', async () => {
    const user = userEvent.setup()
    const { router } = renderApp('/diagnostics')
    await screen.findByRole('banner')
    const main = document.getElementById('sbx-main')
    expect(main).not.toBeNull()
    if (main === null) return
    main.scrollTop = 420

    await act(async () => {
      await router.navigate({ to: '/operations' })
    })
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/operations'),
    )
    await waitFor(() => expect(main.scrollTop).toBe(0))
    main.scrollTop = 120

    await user.click(screen.getByTestId('nav-back'))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/diagnostics'),
    )
    await waitFor(() => expect(main.scrollTop).toBe(420))

    await user.click(screen.getByTestId('nav-forward'))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/operations'),
    )
    await waitFor(() => expect(main.scrollTop).toBe(120))
  })
})

describe('События оболочки приложения (T-3.14.22/23)', () => {
  it('sbx:navigate-back и sbx:navigate-forward выполняют то же, что кнопки', async () => {
    const { router } = renderApp('/diagnostics')
    await screen.findByRole('banner')
    await act(async () => {
      await router.navigate({ to: '/operations' })
    })
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/operations'),
    )

    act(() => {
      window.dispatchEvent(new Event('sbx:navigate-back'))
    })
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/diagnostics'),
    )
    act(() => {
      window.dispatchEvent(new Event('sbx:navigate-forward'))
    })
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/operations'),
    )
  })

  it('событие «назад» при открытом модальном окне закрывает окно', async () => {
    const user = userEvent.setup()
    const { router } = renderApp('/diagnostics')
    await screen.findByRole('banner')
    await act(async () => {
      await router.navigate({ to: '/operations' })
    })
    await user.click(screen.getByTestId('operations-toggle'))
    const panel = await screen.findByRole('dialog', { name: 'Операции' })
    expect(panel).toHaveAttribute('data-open', 'true')

    act(() => {
      window.dispatchEvent(new Event('sbx:navigate-back'))
    })
    await waitFor(() => expect(panel).toHaveAttribute('data-open', 'false'))
    expect(router.state.location.pathname).toBe('/operations')
  })
})

describe('Ссылки возврата (T-3.14.25)', () => {
  it('при известной истории называют место, откуда пришли, и ведут назад', async () => {
    const user = userEvent.setup()
    const { router } = renderApp('/diagnostics')
    await screen.findByRole('banner')
    await act(async () => {
      await router.navigate({
        to: '/sandboxes/$name',
        params: { name: 'dotnet10' },
      })
    })
    const link = await screen.findByRole('link', { name: 'Назад: Доктор' })
    expect(link).toHaveAttribute('href', '/diagnostics')
    await user.click(link)
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/diagnostics'),
    )
  })

  it('при прямом входе ведёт к родителю прежней подписью', async () => {
    renderApp('/sandboxes/dotnet10')
    const link = await screen.findByRole('link', {
      name: 'К списку песочниц',
    })
    expect(link).toHaveAttribute('href', '/sandboxes')
  })

  it('крошки ведут на уровни раздела', async () => {
    const user = userEvent.setup()
    const { router } = renderApp('/sandboxes/dotnet10?tab=network')
    const banner = await screen.findByRole('banner')
    const crumbs = within(banner).getByRole('navigation', {
      name: 'Хлебные крошки',
    })
    await user.click(within(crumbs).getByRole('link', { name: 'Песочницы' }))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/sandboxes'),
    )
  })
})
