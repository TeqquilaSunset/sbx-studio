// Тесты экрана настроек (T-1.8.1, T-3.12.40): части «Применяются сразу» и
// «Сохраняются кнопкой «Сохранить»», одна общая кнопка «Сохранить»,
// мгновенное применение оформления, библиотеки (добавить, сделать текущей,
// переименовать, убрать), ошибка сохранения — карточка и введённое не теряется.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import { i18n } from '@/app/i18n'
import { api, ApiError } from '@/shared/api'
import { resetMockSettings } from '@/shared/api/mock/mock-api'
import { ThemeProvider } from '@/shared/lib/theme-context'
import { SettingsPage } from '@/pages/settings'

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <SettingsPage />
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.accent
  vi.restoreAllMocks()
})

describe('SettingsPage (T-1.8.1, T-3.12.40)', () => {
  it('показывает группы и обе части экрана', async () => {
    renderPage()
    expect(
      screen.getByRole('heading', { name: 'Настройки приложения' }),
    ).toBeInTheDocument()
    expect(
      await screen.findByRole('heading', { name: 'Оформление' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Применяются сразу' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Сохраняются кнопкой «Сохранить»' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Библиотеки образов' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Сервер' })).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Рабочие папки' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Журнал' })).toBeInTheDocument()
    // Библиотека из настроек заглушки в таблице
    expect(await screen.findByText('Демо-библиотека')).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Режим интерфейса' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Опасные действия' }),
    ).toBeInTheDocument()
  })

  it('одна кнопка «Сохранить» в полосе действий: без правок выключена, сохранение показывает «Сохранено»', async () => {
    const user = userEvent.setup()
    renderPage()

    const bar = await screen.findByRole('region', { name: 'Действия формы' })
    const buttons = screen.getAllByRole('button', { name: 'Сохранить' })
    expect(buttons).toHaveLength(1)
    const save = within(bar).getByRole('button', { name: 'Сохранить' })
    expect(save).toBeDisabled()

    const section = screen.getByRole('region', { name: 'Рабочие папки' })
    const field = within(section).getByLabelText(
      'Корневая папка новых рабочих папок',
    )
    expect(field).toHaveValue('')

    await user.type(field, 'C:/sbx/workspaces')
    await waitFor(() => expect(save).toBeEnabled())
    expect(
      within(section).queryByRole('button', { name: 'Сохранить' }),
    ).not.toBeInTheDocument()

    await user.click(save)
    await waitFor(async () => {
      expect((await api.getSettings()).workspacesRoot).toBe('C:/sbx/workspaces')
    })
    await waitFor(() => expect(save).toBeDisabled())
    expect(await screen.findByText('Сохранено')).toBeInTheDocument()

    // Новая правка снимает отметку «Сохранено» и снова включает кнопку
    await user.clear(field)
    await waitFor(() => expect(save).toBeEnabled())
    await waitFor(() =>
      expect(screen.queryByText('Сохранено')).not.toBeInTheDocument(),
    )

    // Пустое поле — «по умолчанию»: в настройках null
    await user.click(save)
    await waitFor(async () => {
      expect((await api.getSettings()).workspacesRoot).toBeNull()
    })
    await waitFor(() => expect(save).toBeDisabled())
  })

  it('упрощённый режим включается и выключается переключателем без подтверждения (FR-APP-08)', async () => {
    const user = userEvent.setup()
    const patch = vi.spyOn(api, 'patchSettings')
    renderPage()
    const toggle = await screen.findByRole('switch', {
      name: 'Упрощённый режим',
    })
    expect(toggle).not.toBeChecked()
    expect(
      screen.getByText(
        'Полный интерфейс: сборка образов, шаблоны и тары, интеграции и библиотека — все разделы.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Применяется сразу\./)).not.toBeInTheDocument()
    const details = screen
      .getByText('Что меняется в упрощённом режиме')
      .closest('details')
    expect(details).not.toBeNull()
    expect(details).not.toHaveAttribute('open')

    await user.click(toggle)
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith({ simpleInterface: true }),
    )
    await waitFor(() => expect(details).toHaveAttribute('open'))
    // Опасный переключатель «Опасные действия» — другой, его не трогали
    expect(patch).toHaveBeenCalledTimes(1)
    expect(api.patchSettings).not.toHaveBeenCalledWith({ advancedMode: true })
  })

  it('тема и акцент применяются сразу и сохраняются в настройках', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByRole('radio', { name: 'Тёмная' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    await waitFor(async () => {
      expect((await api.getSettings()).theme).toBe('dark')
    })

    await user.click(screen.getByRole('radio', { name: 'Слива' }))
    expect(document.documentElement.dataset.accent).toBe('plum')
    await waitFor(async () => {
      expect((await api.getSettings()).accent).toBe('plum')
    })
  })

  it('язык меняется без перезагрузки и сохраняется', async () => {
    const user = userEvent.setup()
    renderPage()

    await screen.findByRole('heading', { name: 'Оформление' })
    await user.selectOptions(screen.getByLabelText('Язык'), 'en')
    expect(document.documentElement.lang).toBe('en')
    // Словарь переключился: заголовок раздела на английском
    expect(
      await screen.findByRole('heading', { name: 'Appearance' }),
    ).toBeInTheDocument()
    await waitFor(async () => {
      expect((await api.getSettings()).language).toBe('en')
    })
  })

  it('сбой сохранения оформления виден в разделе «Оформление»', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'patchSettings').mockRejectedValue(new Error('network down'))
    renderPage()

    await user.click(await screen.findByRole('radio', { name: 'Тёмная' }))

    expect(
      await screen.findByText('Не удалось сохранить оформление'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
  })

  it('корневая папка рабочих папок сохраняется общей кнопкой; пустое значение — по умолчанию (FR-APP-02)', async () => {
    const user = userEvent.setup()
    renderPage()

    const section = await screen.findByRole('region', {
      name: 'Рабочие папки',
    })
    const field = within(section).getByLabelText(
      'Корневая папка новых рабочих папок',
    )
    // По умолчанию поле пустое
    expect(field).toHaveValue('')
    const save = screen.getByRole('button', { name: 'Сохранить' })
    expect(save).toBeDisabled()

    await user.type(field, 'C:/sbx/workspaces')
    await waitFor(() => expect(save).toBeEnabled())
    await user.click(save)
    await waitFor(async () => {
      expect((await api.getSettings()).workspacesRoot).toBe('C:/sbx/workspaces')
    })
    // После сохранения черновик совпадает со значением: кнопка неактивна
    await waitFor(() => expect(save).toBeDisabled())

    // Очистка поля — «по умолчанию»: в настройках null
    await user.clear(field)
    await waitFor(() => expect(save).toBeEnabled())
    await user.click(save)
    await waitFor(async () => {
      expect((await api.getSettings()).workspacesRoot).toBeNull()
    })
  })

  it('форма «Новая библиотека» не видна до нажатия «Добавить библиотеку…» и закрывается кнопкой «Закрыть»', async () => {
    const user = userEvent.setup()
    renderPage()

    await screen.findByText('Демо-библиотека')
    expect(screen.queryByLabelText('Папка')).not.toBeInTheDocument()

    await user.click(
      screen.getByRole('button', { name: 'Добавить библиотеку…' }),
    )
    const dialog = screen.getByRole('dialog', { name: 'Новая библиотека' })
    expect(within(dialog).getByLabelText('Папка')).toBeInTheDocument()

    await user.click(within(dialog).getByText('Закрыть'))
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    )
  })

  it('папку библиотеки можно выбрать общим выбором папки', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'browseDirectories').mockResolvedValue({
      path: 'C:/',
      parent: null,
      entries: [],
    })
    renderPage()

    await screen.findByText('Демо-библиотека')
    await user.click(
      screen.getByRole('button', { name: 'Добавить библиотеку…' }),
    )
    const dialog = screen.getByRole('dialog', { name: 'Новая библиотека' })
    await user.click(
      within(dialog).getByRole('button', { name: 'Выбрать папку' }),
    )
    const picker = await screen.findByRole('dialog', { name: 'Выбор папки' })
    const choose = await within(picker).findByRole('button', {
      name: 'Выбрать эту папку',
    })
    await waitFor(() => expect(choose).toBeEnabled())
    await user.click(choose)
    await waitFor(() =>
      expect(within(dialog).getByLabelText('Папка')).toHaveValue('C:/'),
    )
  })

  it('библиотека добавляется из диалога и делается текущей', async () => {
    const user = userEvent.setup()
    renderPage()

    await screen.findByText('Демо-библиотека')
    await user.click(
      screen.getByRole('button', { name: 'Добавить библиотеку…' }),
    )
    const dialog = screen.getByRole('dialog', { name: 'Новая библиотека' })
    await user.type(within(dialog).getByLabelText('Папка'), 'C:/new/library')
    await user.click(
      within(dialog).getByRole('button', { name: 'Создать новую' }),
    )
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    )
    // Новая строка появилась в списке GET /libraries
    expect(await screen.findByText('library')).toBeInTheDocument()
    await waitFor(async () => {
      const settings = await api.getSettings()
      expect(settings.libraries).toHaveLength(2)
      expect(settings.libraries?.at(-1)?.path).toBe('C:/new/library')
      // Имя по умолчанию — имя папки
      expect(settings.libraries?.at(-1)?.name).toBe('library')
    })

    // Сделать текущей
    await user.click(
      screen.getByRole('button', {
        name: 'Сделать текущей библиотеку library',
      }),
    )
    await waitFor(async () => {
      expect((await api.getSettings()).currentLibrary).toMatch(/^lib-/)
    })
    const libraries = await api.listLibraries()
    expect(
      libraries.find((item) => item.path === 'C:/new/library')?.isCurrent,
    ).toBe(true)
    expect(
      libraries.find((item) => item.name === 'Демо-библиотека')?.isCurrent,
    ).toBe(false)
  })

  it('«Сделать текущей»: индикатор только у строки запроса, остальные кнопки выключены', async () => {
    const user = userEvent.setup()
    await api.createOrAttachLibrary({
      path: 'C:/one',
      name: 'one',
      create: true,
    })
    await api.createOrAttachLibrary({
      path: 'C:/two',
      name: 'two',
      create: true,
    })
    const original = api.patchSettings.bind(api)
    const pending: { release: (() => void) | null } = { release: null }
    vi.spyOn(api, 'patchSettings').mockImplementation(async (body) => {
      await new Promise<void>((resolve) => {
        pending.release = resolve
      })
      return original(body)
    })
    renderPage()
    await screen.findByText('one')

    const oneButton = screen.getByRole('button', {
      name: 'Сделать текущей библиотеку one',
    })
    const twoButton = screen.getByRole('button', {
      name: 'Сделать текущей библиотеку two',
    })
    await user.click(oneButton)
    await waitFor(() => expect(oneButton).toHaveAttribute('aria-busy', 'true'))
    expect(twoButton).not.toHaveAttribute('aria-busy')
    expect(twoButton).toBeDisabled()
    expect(
      screen.getByRole('button', { name: 'Переименовать библиотеку one' }),
    ).toBeDisabled()
    expect(
      screen.getByRole('button', { name: 'Убрать библиотеку two из списка' }),
    ).toBeDisabled()

    pending.release?.()
    await waitFor(() =>
      expect(
        screen.queryByRole('button', {
          name: 'Сделать текущей библиотеку one',
        }),
      ).toBeNull(),
    )
    expect(
      screen.getByRole('button', { name: 'Сделать текущей библиотеку two' }),
    ).toBeEnabled()
  })

  it('переименование, удаление; последнюю из списка убрать нельзя', async () => {
    const user = userEvent.setup()
    renderPage()

    await screen.findByText('Демо-библиотека')

    // Переименование: диалог с полем, значением по умолчанию
    await user.click(
      screen.getByRole('button', {
        name: 'Переименовать библиотеку Демо-библиотека',
      }),
    )
    const dialog = screen.getByRole('dialog')
    const input = within(dialog).getByLabelText('Имя библиотеки')
    expect(input).toHaveValue('Демо-библиотека')
    await user.clear(input)
    await user.type(input, 'Основная')
    await user.click(
      within(dialog).getByRole('button', { name: 'Переименовать' }),
    )
    expect(await screen.findByText('Основная')).toBeInTheDocument()
    await waitFor(async () => {
      expect((await api.listLibraries()).at(0)?.name).toBe('Основная')
    })

    // Вторая библиотека: файлы на диске не трогаются
    await user.click(
      screen.getByRole('button', { name: 'Добавить библиотеку…' }),
    )
    const addDialog = screen.getByRole('dialog', { name: 'Новая библиотека' })
    await user.type(
      within(addDialog).getByLabelText('Папка'),
      'C:/extra/library',
    )
    await user.click(
      within(addDialog).getByRole('button', { name: 'Создать новую' }),
    )
    expect(await screen.findByText('library')).toBeInTheDocument()

    // Удаление из списка: подтверждение с перечнем
    await user.click(
      screen.getByRole('button', {
        name: 'Убрать библиотеку library из списка',
      }),
    )
    const confirm = screen.getByRole('dialog')
    expect(
      within(confirm).getByText('файлы библиотеки на диске не трогаются'),
    ).toBeInTheDocument()
    await user.click(within(confirm).getByRole('button', { name: 'Убрать' }))
    await waitFor(() => {
      expect(screen.queryByText('C:/extra/library')).not.toBeInTheDocument()
    })

    // Попытка убрать последнюю: понятная ошибка, диалог открыт, запись на месте
    await user.click(
      screen.getByRole('button', {
        name: 'Убрать библиотеку Основная из списка',
      }),
    )
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Убрать',
      }),
    )
    expect(
      await screen.findByText(
        'Последнюю библиотеку убрать нельзя — сначала подключите другую',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText('Основная')).toBeInTheDocument()
  })

  it('ошибка добавления: карточка в диалоге, введённое не теряется', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'createOrAttachLibrary').mockRejectedValueOnce(
      new ApiError(400, {
        code: 'library.manifest_missing',
        params: { path: 'C:/broken/library' },
        technical: 'no library.yaml at path',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderPage()

    await screen.findByText('Демо-библиотека')
    await user.click(
      screen.getByRole('button', { name: 'Добавить библиотеку…' }),
    )
    const dialog = screen.getByRole('dialog', { name: 'Новая библиотека' })
    await user.type(within(dialog).getByLabelText('Папка'), 'C:/broken/library')
    await user.click(
      within(dialog).getByRole('button', { name: 'Подключить существующую' }),
    )

    // Карточка ошибки в диалоге: код переведён словарём, путь подставлен
    expect(
      await within(dialog).findByText('Библиотека не добавлена'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'В папке C:/broken/library нет library.yaml — подключать нечего',
      ),
    ).toBeInTheDocument()
    // Диалог остаётся открытым, введённое не потеряно
    expect(screen.getByRole('dialog', { name: 'Новая библиотека' })).toBe(
      dialog,
    )
    expect(within(dialog).getByLabelText('Папка')).toHaveValue(
      'C:/broken/library',
    )

    // Поля не очищаются при неуспехе: после закрытия и повторного
    // открытия введённое на месте
    await user.click(within(dialog).getByText('Закрыть'))
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    )
    await user.click(
      screen.getByRole('button', { name: 'Добавить библиотеку…' }),
    )
    const reopened = screen.getByRole('dialog', { name: 'Новая библиотека' })
    expect(within(reopened).getByLabelText('Папка')).toHaveValue(
      'C:/broken/library',
    )
  })

  it('не-API сбои действий с библиотеками показываются карточкой с причиной', async () => {
    const user = userEvent.setup()
    const second = await api.createOrAttachLibrary({
      path: 'C:/second/library',
      create: true,
    })
    renderPage()
    await screen.findByText('Демо-библиотека')

    // «Сделать текущей»: карточка под таблицей
    vi.spyOn(api, 'patchSettings').mockRejectedValue(new Error('network down'))
    await user.click(
      await screen.findByRole('button', {
        name: `Сделать текущей библиотеку ${second.name}`,
      }),
    )
    expect(await screen.findByText('Действие не выполнено')).toBeInTheDocument()
    expect(
      screen.getAllByText('Неизвестная ошибка — подробности в журнале операций')
        .length,
    ).toBeGreaterThan(0)

    // Переименование: карточка в диалоге
    vi.spyOn(api, 'renameLibrary').mockRejectedValue(new Error('network down'))
    await user.click(
      screen.getByRole('button', {
        name: 'Переименовать библиотеку Демо-библиотека',
      }),
    )
    const renameDialog = screen.getByRole('dialog')
    await user.click(
      within(renameDialog).getByRole('button', { name: 'Переименовать' }),
    )
    expect(
      await within(renameDialog).findByText('Действие не выполнено'),
    ).toBeInTheDocument()
    expect(
      within(renameDialog).getByText(
        'Неизвестная ошибка — подробности в журнале операций',
      ),
    ).toBeInTheDocument()
    await user.click(
      within(renameDialog).getByRole('button', { name: 'Отменить' }),
    )

    // Удаление из списка: карточка в подтверждении
    vi.spyOn(api, 'removeLibrary').mockRejectedValue(new Error('network down'))
    await user.click(
      screen.getByRole('button', {
        name: `Убрать библиотеку ${second.name} из списка`,
      }),
    )
    const removeDialog = screen.getByRole('dialog')
    await user.click(
      within(removeDialog).getByRole('button', { name: 'Убрать' }),
    )
    expect(
      await within(removeDialog).findByText('Действие не выполнено'),
    ).toBeInTheDocument()
    expect(
      within(removeDialog).getByText(
        'Неизвестная ошибка — подробности в журнале операций',
      ),
    ).toBeInTheDocument()
    await user.click(
      within(removeDialog).getByRole('button', { name: 'Отменить' }),
    )

    // Добавление: карточка в диалоге
    vi.spyOn(api, 'createOrAttachLibrary').mockRejectedValue(
      new Error('network down'),
    )
    await user.click(
      screen.getByRole('button', { name: 'Добавить библиотеку…' }),
    )
    const addDialog = screen.getByRole('dialog', { name: 'Новая библиотека' })
    await user.type(
      within(addDialog).getByLabelText('Папка'),
      'C:/another/library',
    )
    await user.click(
      within(addDialog).getByRole('button', { name: 'Создать новую' }),
    )
    expect(
      await within(addDialog).findByText('Библиотека не добавлена'),
    ).toBeInTheDocument()
    expect(
      within(addDialog).getByText(
        'Неизвестная ошибка — подробности в журнале операций',
      ),
    ).toBeInTheDocument()
  })
})
