// Тесты каркаса: роли, клавиатура, панель операций, палитра команд

import {
  act,
  cleanup,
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
import { api } from '@/shared/api'
import type { Operation, Settings } from '@/shared/api/contracts'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

import { clearFormState, getFormStates, setFormState } from './form-state'

function renderShell(path = '/') {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = createAppRouter(history)
  render(<RouterProvider router={router} />)
  return router
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  vi.restoreAllMocks()
  window.localStorage.clear()
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.accent
  delete window.sbxDesktop
})

describe('AppShell (каркас)', () => {
  it('на обзоре есть боковое меню и верхняя строка', async () => {
    renderShell('/')
    expect(
      await screen.findByRole('navigation', { name: 'sbx-studio' }),
    ).toBeInTheDocument()
    expect(document.querySelector('header')).not.toBeNull()
  })

  it('мастер первого запуска — отдельный экран без меню, шапки и палитры', async () => {
    const user = userEvent.setup()
    renderShell('/onboarding')
    expect(
      await screen.findByRole('heading', { name: 'Мастер первого запуска' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'sbx-studio' })).toBeNull()
    expect(document.querySelector('header')).toBeNull()
    expect(screen.queryByTestId('operations-toggle')).toBeNull()
    await user.keyboard('{Control>}k')
    expect(
      screen.queryByRole('dialog', { name: 'Открыть палитру команд' }),
    ).toBeNull()
  })

  it('вход в Docker — отдельный экран без меню и шапки', async () => {
    renderShell('/login')
    expect(
      await screen.findByRole('heading', { name: 'Вход в Docker' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'sbx-studio' })).toBeNull()
    expect(document.querySelector('header')).toBeNull()
  })

  it('показывает навигацию, метку демо и кнопку операций', async () => {
    renderShell('/')
    const nav = await screen.findByRole('navigation', { name: 'sbx-studio' })
    expect(within(nav).getByRole('link', { name: 'Обзор' })).toBeInTheDocument()
    // Группы по умолчанию свёрнуты: «Ключи» открываются кнопкой группы
    fireEvent.click(
      within(nav).getByRole('button', { name: 'Ключи и провайдеры' }),
    )
    expect(within(nav).getByRole('link', { name: 'Ключи' })).toBeInTheDocument()

    // Демо-режим из SystemStatus демо-заглушки: в верхней строке и на обзоре
    const demoMarks = await screen.findAllByText('Демо: без настоящего sbx')
    expect(demoMarks.length).toBeGreaterThan(0)

    // Кнопка операций со счётчиком выполняющихся
    expect(
      screen.getByRole('button', { name: /Выполняется \d+ операция/ }),
    ).toBeInTheDocument()
  })

  it('первая Tab ведёт на ссылку «Пропустить навигацию»', async () => {
    const user = userEvent.setup()
    renderShell('/')
    await screen.findByRole('navigation', { name: 'sbx-studio' })
    await user.tab()
    expect(
      screen.getByRole('link', { name: 'Пропустить навигацию' }),
    ).toHaveFocus()
  })

  it('панель операций: открытие, отмена, «прерывается», Esc с возвратом фокуса', async () => {
    const user = userEvent.setup()
    renderShell('/')
    await screen.findByRole('navigation', { name: 'sbx-studio' })
    const toggle = screen.getByTestId('operations-toggle')

    await user.click(toggle)
    const dialog = await screen.findByRole('dialog', { name: 'Операции' })
    // Название операции и текущего шага проверки библиотеки совпадают
    expect(
      (await within(dialog).findAllByText('Проверка библиотеки')).length,
    ).toBeGreaterThan(0)

    await user.click(
      within(dialog).getByRole('button', {
        name: 'Отменить операцию Проверка библиотеки',
      }),
    )
    // Пока идёт отмена — статус «прерывается»
    expect(await within(dialog).findByText('прерывается')).toBeInTheDocument()

    // Esc закрывает панель и возвращает фокус на кнопку «Операции»
    await user.keyboard('{Escape}')
    expect(dialog).toHaveAttribute('data-open', 'false')
    expect(toggle).toHaveFocus()
  })

  it('палитра команд: Ctrl+K открывает, Esc закрывает, переход выполняется', async () => {
    const user = userEvent.setup()
    const router = renderShell('/')

    await screen.findByRole('navigation', { name: 'sbx-studio' })
    await user.keyboard('{Control>}k')
    const palette = await screen.findByRole('dialog', {
      name: 'Открыть палитру команд',
    })
    expect(within(palette).getByRole('combobox')).toHaveFocus()

    // Esc закрывает палитру
    await user.keyboard('{Escape}')
    expect(
      screen.queryByRole('dialog', { name: 'Открыть палитру команд' }),
    ).not.toBeInTheDocument()

    // Снова открыть, отфильтровать и перейти по разделу через Enter
    await user.keyboard('{Control>}k')
    // Палитра монтируется заново при каждом открытии — запрашиваем узел заново
    const reopened = screen.getByRole('dialog', {
      name: 'Открыть палитру команд',
    })
    fireEvent.change(within(reopened).getByRole('combobox'), {
      target: { value: 'Профили запуска' },
    })
    await user.keyboard('{Enter}')
    await screen.findByRole(
      'heading',
      { name: 'Профили запуска' },
      { timeout: 10_000 },
    )
    expect(router.state.location.pathname).toBe('/runs')
  }, 20_000)

  it('палитра команд: команда темы включает тёмную тему без второго механизма', async () => {
    const user = userEvent.setup()
    renderShell('/')
    await screen.findByRole('navigation', { name: 'sbx-studio' })

    await user.keyboard('{Control>}k')
    const palette = await screen.findByRole('dialog', {
      name: 'Открыть палитру команд',
    })
    fireEvent.change(within(palette).getByRole('combobox'), {
      target: { value: 'Тема' },
    })
    await user.keyboard('{Enter}')
    // Атрибут дизайн-системы; класса «dark» больше нет
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })

  it('палитра команд: команда языка переключает язык и атрибут lang', async () => {
    const user = userEvent.setup()
    renderShell('/')
    await screen.findByRole('navigation', { name: 'sbx-studio' })

    await user.keyboard('{Control>}k')
    const palette = await screen.findByRole('dialog', {
      name: 'Открыть палитру команд',
    })
    fireEvent.change(within(palette).getByRole('combobox'), {
      target: { value: 'Язык' },
    })
    await user.keyboard('{Enter}')
    expect(document.documentElement.lang).toBe('en')
    expect(
      await screen.findByRole('link', { name: 'Overview' }),
    ).toBeInTheDocument()
  })

  it('палитра команд: сбой сохранения оформления показывается уведомлением', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'patchSettings').mockRejectedValue(new Error('network down'))
    renderShell('/')
    await screen.findByRole('navigation', { name: 'sbx-studio' })

    await user.keyboard('{Control>}k')
    const palette = await screen.findByRole('dialog', {
      name: 'Открыть палитру команд',
    })
    fireEvent.change(within(palette).getByRole('combobox'), {
      target: { value: 'Тема' },
    })
    await user.keyboard('{Enter}')

    expect(
      await screen.findByText('Не удалось сохранить оформление'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
  })

  it('палитра команд: сбой отмены операции показывается уведомлением', async () => {
    const user = userEvent.setup()
    const running: Operation = {
      id: 'op-palette-cancel',
      type: 'library.check',
      status: 'running',
      title: { code: 'op.library.check' },
      object: null,
      queueClass: 'library',
      createdAt: '2026-12-28T10:00:00.000Z',
      startedAt: '2026-12-28T10:00:01.000Z',
      finishedAt: null,
      steps: [],
      progress: null,
      cancellable: true,
      logSize: 0,
      logLines: 0,
      error: null,
    }
    vi.spyOn(api, 'listOperations').mockResolvedValue([running])
    vi.spyOn(api, 'cancelOperation').mockRejectedValue(
      new Error('network down'),
    )
    renderShell('/')
    await screen.findByRole('navigation', { name: 'sbx-studio' })
    await screen.findByRole('button', { name: /Выполняется \d+ операция/ })

    await user.keyboard('{Control>}k')
    const palette = await screen.findByRole('dialog', {
      name: 'Открыть палитру команд',
    })
    fireEvent.change(within(palette).getByRole('combobox'), {
      target: { value: 'Отменить' },
    })
    const option = await within(palette).findByRole('option', {
      name: 'Отменить операцию: Проверка библиотеки',
    })
    await user.click(option)

    expect(
      await screen.findByText('Не удалось отменить операцию'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
  })

  it('палитра команд: «Журнал операций» ведёт на /operations', async () => {
    const user = userEvent.setup()
    const router = renderShell('/')
    await screen.findByRole('navigation', { name: 'sbx-studio' })

    await user.keyboard('{Control>}k')
    const palette = await screen.findByRole('dialog', {
      name: 'Открыть палитру команд',
    })
    fireEvent.change(within(palette).getByRole('combobox'), {
      target: { value: 'Журнал операций' },
    })
    expect(
      within(palette).getByRole('option', { name: 'Журнал операций' }),
    ).toBeInTheDocument()
    await user.keyboard('{Enter}')
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/operations'),
    )
  })

  it('палитра команд: «Создать образ» ведёт в мастер, «Собрать образ» — в список образов', async () => {
    const user = userEvent.setup()
    const router = renderShell('/')
    await screen.findByRole('navigation', { name: 'sbx-studio' })

    await user.keyboard('{Control>}k')
    const first = await screen.findByRole('dialog', {
      name: 'Открыть палитру команд',
    })
    fireEvent.change(within(first).getByRole('combobox'), {
      target: { value: 'Создать образ' },
    })
    await user.keyboard('{Enter}')
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/images/new'),
    )

    await user.keyboard('{Control>}k')
    const second = await screen.findByRole('dialog', {
      name: 'Открыть палитру команд',
    })
    fireEvent.change(within(second).getByRole('combobox'), {
      target: { value: 'Собрать образ' },
    })
    await user.keyboard('{Enter}')
    await waitFor(() => expect(router.state.location.pathname).toBe('/images'))
  }, 20_000)

  it('Ctrl+K не перехватывается на безкаркасном экране и во встроенном терминале', async () => {
    renderShell('/onboarding')
    await screen.findByRole('heading', { name: 'Мастер первого запуска' })
    const framelessEvent = new KeyboardEvent('keydown', {
      key: 'k',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    window.dispatchEvent(framelessEvent)
    expect(framelessEvent.defaultPrevented).toBe(false)
    expect(
      screen.queryByRole('dialog', { name: 'Открыть палитру команд' }),
    ).toBeNull()

    cleanup()
    renderShell('/')
    await screen.findByRole('navigation', { name: 'sbx-studio' })
    const terminal = document.createElement('div')
    terminal.dataset.testid = 'sandbox-terminal'
    const textarea = document.createElement('textarea')
    terminal.appendChild(textarea)
    document.body.appendChild(terminal)
    textarea.focus()
    const terminalEvent = new KeyboardEvent('keydown', {
      key: 'k',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    textarea.dispatchEvent(terminalEvent)
    expect(terminalEvent.defaultPrevented).toBe(false)
    expect(
      screen.queryByRole('dialog', { name: 'Открыть палитру команд' }),
    ).toBeNull()
    terminal.remove()
  })

  it('F5 в браузере не перехватывается, в окне приложения обновляет данные', async () => {
    const statusSpy = vi.spyOn(api, 'systemStatus')
    renderShell('/')
    await screen.findByRole('navigation', { name: 'sbx-studio' })
    await waitFor(() => expect(statusSpy).toHaveBeenCalled())
    const before = statusSpy.mock.calls.length

    const browserEvent = new KeyboardEvent('keydown', {
      key: 'F5',
      bubbles: true,
      cancelable: true,
    })
    window.dispatchEvent(browserEvent)
    expect(browserEvent.defaultPrevented).toBe(false)
    expect(statusSpy.mock.calls.length).toBe(before)

    Object.defineProperty(window, 'sbxDesktop', {
      value: {
        version: '0.2.0',
        platform: 'win32',
        electronVersion: '45.7.0',
      },
      configurable: true,
    })
    const appEvent = new KeyboardEvent('keydown', {
      key: 'F5',
      bubbles: true,
      cancelable: true,
    })
    window.dispatchEvent(appEvent)
    expect(appEvent.defaultPrevented).toBe(true)
    await waitFor(() =>
      expect(statusSpy.mock.calls.length).toBeGreaterThan(before),
    )
  })

  it('палитра возвращает фокус при закрытии кликом мимо', async () => {
    const user = userEvent.setup()
    renderShell('/')
    await screen.findByRole('navigation', { name: 'sbx-studio' })
    const trigger = screen.getByTestId('palette-toggle')

    await user.click(trigger)
    await screen.findByRole('dialog', { name: 'Открыть палитру команд' })
    const backdrop = document.querySelector('.sbx-palette-backdrop')
    expect(backdrop).not.toBeNull()
    fireEvent.click(backdrop as Element)

    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Открыть палитру команд' }),
      ).toBeNull(),
    )
    expect(trigger).toHaveFocus()
  })

  it('старый адрес «Томов» перенаправляет на /integrations/volumes', async () => {
    const router = renderShell('/environment/volumes')
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/integrations/volumes'),
    )
    expect(
      await screen.findByRole('heading', { name: 'Тома', level: 1 }),
    ).toBeInTheDocument()
  })

  it('раздел «Хранилища» показывает готовый экран вместо заглушки', async () => {
    renderShell('/distribution/stores')
    expect(
      await screen.findByRole('heading', { name: 'Хранилища', level: 1 }),
    ).toBeInTheDocument()
    expect(screen.queryByText('Экран в разработке')).not.toBeInTheDocument()
    const nav = await screen.findByRole('navigation', { name: 'sbx-studio' })
    expect(
      within(nav).getByRole('link', { name: 'Хранилища' }),
    ).toBeInTheDocument()
  })

  it('маршрут каталога хранилища открывает экран SC-32', async () => {
    renderShell('/distribution/stores/corp-nexus')
    expect(
      await screen.findByRole('heading', {
        name: 'Каталог: Корпоративный Nexus',
        level: 1,
      }),
    ).toBeInTheDocument()
    expect(
      await screen.findByText('.NET 10 SDK + OpenCode'),
    ).toBeInTheDocument()
  })

  it('без sbx: полоса ограниченного режима видна на любом экране, навигация на месте', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue({
      version: '0.1.0',
      demo: false,
      pid: 1,
      port: 52341,
      startedAt: '2026-12-16T10:00:00.000Z',
      sbx: null,
      warning: { code: 'sbx.not_found', params: {} },
      devOrigin: null,
    })
    const router = renderShell('/runs')

    const nav = await screen.findByRole('navigation', { name: 'sbx-studio' })
    expect(within(nav).getByRole('link', { name: 'Обзор' })).toBeInTheDocument()
    expect(
      await screen.findByText('Ограниченный режим: sbx не найден'),
    ).toBeInTheDocument()
    const link = screen.getByRole('link', { name: 'Что делать' })
    expect(link).toHaveAttribute('href', '/onboarding')
    await user.click(link)
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/onboarding')
    })
    // Мастер — без каркаса: полосы ограниченного режима и меню нет
    expect(
      await screen.findByRole('heading', { name: 'Мастер первого запуска' }),
    ).toBeInTheDocument()
    expect(screen.queryByTestId('limited-mode-strip')).toBeNull()
    expect(screen.queryByRole('navigation', { name: 'sbx-studio' })).toBeNull()
  })

  it('упрощённый режим: скрытый раздел заменён пояснением, полный интерфейс возвращается настройкой', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      ...(await api.getSettings()),
      simpleInterface: true,
    })
    const patch = vi.spyOn(api, 'patchSettings')
    renderShell('/images')

    const notice = await screen.findByTestId('simple-mode-notice')
    expect(
      within(notice).getByRole('heading', {
        name: 'Раздел скрыт в упрощённом режиме',
      }),
    ).toBeInTheDocument()
    // Сам раздел не открыт
    expect(
      screen.queryByRole('heading', { name: 'Образы', level: 1 }),
    ).toBeNull()

    await user.click(
      within(notice).getByRole('button', {
        name: 'Перейти в полный интерфейс',
      }),
    )
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith({ simpleInterface: false }),
    )
  })

  it('упрощённый режим: пока настройки читаются, скрытый экран не мелькает', async () => {
    const base = await api.getSettings()
    let resolveSettings: ((value: Settings) => void) | undefined
    vi.spyOn(api, 'getSettings').mockImplementation(
      () =>
        new Promise<Settings>((resolve) => {
          resolveSettings = resolve
        }),
    )
    renderShell('/images')
    await screen.findByRole('navigation', { name: 'sbx-studio' })

    // Ни сам раздел, ни пояснение — экран по скрытому адресу не монтируется
    expect(
      screen.queryByRole('heading', { name: 'Образы', level: 1 }),
    ).toBeNull()
    expect(screen.queryByTestId('simple-mode-notice')).toBeNull()

    resolveSettings?.({ ...base, simpleInterface: true })
    expect(await screen.findByTestId('simple-mode-notice')).toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { name: 'Образы', level: 1 }),
    ).toBeNull()
  })

  it('упрощённый режим: в палитре команд нет скрытых разделов и их действий', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      ...(await api.getSettings()),
      simpleInterface: true,
    })
    renderShell('/runs')
    await screen.findByRole('navigation', { name: 'sbx-studio' })

    await user.keyboard('{Control>}k')
    const palette = await screen.findByRole('dialog', {
      name: 'Открыть палитру команд',
    })
    fireEvent.change(within(palette).getByRole('combobox'), {
      target: { value: 'образ' },
    })
    // Полный режим показал бы «Перейти: Образы», «Создать образ», «Собрать образ»
    expect(
      within(palette).queryAllByRole('option', { name: /образ/i }),
    ).toHaveLength(0)

    // Видимые разделы и действия на месте
    fireEvent.change(within(palette).getByRole('combobox'), {
      target: { value: 'Песочниц' },
    })
    expect(
      within(palette).getByRole('option', { name: 'Удалить песочницу' }),
    ).toBeInTheDocument()
  })
})

describe('AppShell: несохранённые изменения формы (T-3.12.20)', () => {
  afterEach(() => {
    act(() => {
      for (const key of [...getFormStates().keys()]) clearFormState(key)
    })
  })

  it('без правок в шапке нет пометки, заголовок — путь и имя приложения', async () => {
    renderShell('/environment/keys')
    await screen.findByRole('navigation', { name: 'sbx-studio' })
    const banner = await screen.findByRole('banner')
    expect(
      within(banner).queryByText('есть несохранённые изменения'),
    ).toBeNull()
    expect(document.title).toBe('Ключи и провайдеры › Ключи — sbx-studio')
  })

  it('при несохранённой форме в шапке «●» и подпись, заголовок — с пометкой', async () => {
    renderShell('/environment/keys')
    await screen.findByRole('navigation', { name: 'sbx-studio' })
    const banner = await screen.findByRole('banner')

    act(() => {
      setFormState('provider', { dirty: true, saving: false })
    })
    expect(within(banner).getByText('●')).toBeInTheDocument()
    expect(
      within(banner).getByText('есть несохранённые изменения'),
    ).toBeInTheDocument()
    expect(document.title).toBe('● Ключи и провайдеры › Ключи — sbx-studio')

    act(() => {
      setFormState('provider', { dirty: false, saving: false })
    })
    expect(within(banner).queryByText('●')).toBeNull()
    expect(document.title).toBe('Ключи и провайдеры › Ключи — sbx-studio')
  })

  it('на обзоре без пути заголовок — раздел и имя приложения, с правками — с «●»', async () => {
    renderShell('/')
    await screen.findByRole('navigation', { name: 'sbx-studio' })
    const banner = await screen.findByRole('banner')
    expect(document.title).toBe('Обзор — sbx-studio')

    act(() => {
      setFormState('profile', { dirty: true, saving: false })
    })
    expect(within(banner).getByText('●')).toBeInTheDocument()
    expect(document.title).toBe('● Обзор — sbx-studio')
  })
})
