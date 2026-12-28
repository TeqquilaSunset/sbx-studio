// Тесты редактора образа: форма и исходник показывают один документ,
// список проверок с переходом к строке, предпросмотр рендера (FR-IMG-03/05/06),
// редактор сети образа (FR-NET-02), внешнее изменение файла при несохранённых
// правках (FR-LIB-06).

import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { beforeEach, describe, expect, it } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'

import { editExternalDocument, resetMockLibrary } from '@/shared/api/mock/world'
import { librariesKey } from '@/shared/api/queries'
import { __resetDraftStorageForTests } from '@/shared/lib/draft-store'
import { ImageEditor } from './ImageEditor'

function imagesSearch(search: Record<string, unknown>): {
  image?: string
  build?: string
  tab?: string
} {
  const result: { image?: string; build?: string; tab?: string } = {}
  if (typeof search.image === 'string' && search.image !== '') {
    result.image = search.image
  }
  if (typeof search.build === 'string' && search.build !== '') {
    result.build = search.build
  }
  if (typeof search.tab === 'string' && search.tab !== '') {
    result.tab = search.tab
  }
  return result
}

function renderWithClient(
  ui: React.ReactElement,
  initialPath = '/images?image=dotnet10',
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    ),
  })
  const imagesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/images',
    validateSearch: imagesSearch,
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([imagesRoute]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  })
  const view = render(<RouterProvider router={router} />)
  return { client, router, view }
}

function renderEditor(
  options: { id?: string; initialPath?: string; onBack?: () => void } = {},
) {
  const {
    id = 'dotnet10',
    initialPath = `/images?image=${id}`,
    onBack = () => {},
  } = options
  return renderWithClient(<ImageEditor id={id} onBack={onBack} />, initialPath)
}

beforeEach(() => {
  __resetDraftStorageForTests()
  window.sessionStorage.clear()
  resetMockLibrary()
})

describe('ImageEditor — форма и исходник', () => {
  it('исходник — отдельная вкладка: показывает сохранённый документ и обновляется после записи', async () => {
    const user = userEvent.setup()
    renderEditor()
    const title = await screen.findByLabelText(/^Название/)
    expect(title).toHaveValue('.NET 10 SDK + OpenCode')
    // По умолчанию открыто «Основное», исходник закрыт
    expect(screen.queryByRole('document')).not.toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: 'Исходник' }))
    const source = await screen.findByRole('document')
    expect(
      within(source).getByText(/DOTNET_CLI_TELEMETRY_OPTOUT/),
    ).toBeInTheDocument()

    // Форма и исходник — один документ: правка попадает в исходник после сохранения
    await user.click(screen.getByRole('tab', { name: 'Основное' }))
    const editableTitle = screen.getByLabelText(/^Название/)
    await user.clear(editableTitle)
    await user.type(editableTitle, 'Обновлённый образ')
    await user.click(screen.getByRole('tab', { name: 'Исходник' }))
    expect(
      within(screen.getByRole('document')).getByText(
        /\.NET 10 SDK \+ OpenCode/,
      ),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(
        within(screen.getByRole('document')).getByText(/Обновлённый образ/),
      ).toBeInTheDocument(),
    )
  })

  it('вкладка берётся из адреса и переключение меняет адрес', async () => {
    const user = userEvent.setup()
    const { router } = renderEditor({
      initialPath: '/images?image=dotnet10&tab=network',
    })

    expect(await screen.findByRole('tab', { name: /Сеть/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(await screen.findByText('Сетевые группы')).toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: /Проверки/ }))
    await waitFor(() =>
      expect(router.state.location.search).toEqual({
        image: 'dotnet10',
        tab: 'checks',
      }),
    )
  })

  it('неверная версия показывает ошибку у поля и блокирует сохранение', async () => {
    const user = userEvent.setup()
    renderEditor()
    await screen.findByLabelText(/^Название/)

    const version = screen.getByLabelText(/^Версия/)
    await user.clear(version)
    await user.type(version, 'beta')
    expect(screen.getByText(/Версия — три числа/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
    // Вкладка «Основное» помечена ошибкой
    expect(screen.getByRole('tab', { name: /Основное/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  it('точка у вкладки после правки и её исчезновение после сохранения', async () => {
    const user = userEvent.setup()
    renderEditor()
    const title = await screen.findByLabelText(/^Название/)
    const generalTab = screen.getByRole('tab', { name: /Основное/ })
    expect(
      within(generalTab).queryByText('есть несохранённые изменения'),
    ).not.toBeInTheDocument()

    await user.clear(title)
    await user.type(title, 'Правка в основном')
    expect(
      within(screen.getByRole('tab', { name: /Основное/ })).getByText(
        'есть несохранённые изменения',
      ),
    ).toHaveClass('sr-only')
    expect(
      screen.getByRole('tab', { name: /Основное/ }).querySelector('.sbx-dot'),
    ).not.toBeNull()

    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByText('Сохранено')).toBeInTheDocument()
    expect(
      within(screen.getByRole('tab', { name: /Основное/ })).queryByText(
        'есть несохранённые изменения',
      ),
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('tab', { name: /Основное/ }).querySelector('.sbx-dot'),
    ).toBeNull()
  })

  it('черновик переживает размонтирование редактора', async () => {
    const user = userEvent.setup()
    const { client, view } = renderEditor()
    const title = await screen.findByLabelText(/^Название/)
    await waitFor(() =>
      expect(client.getQueryState(librariesKey)?.status).toBe('success'),
    )
    await user.clear(title)
    await user.type(title, 'Несохранённый черновик')

    view.unmount()

    renderEditor()
    await waitFor(() =>
      expect(screen.getByLabelText(/^Название/)).toHaveValue(
        'Несохранённый черновик',
      ),
    )
    const bar = screen.getByTestId('form-action-bar')
    expect(within(bar).getByRole('button', { name: 'Сохранить' })).toBeEnabled()
  })
})

describe('ImageEditor — проверки', () => {
  it('список проблем с переходом к строке исходника', async () => {
    const user = userEvent.setup()
    renderEditor({ id: 'legacy' })
    await screen.findByLabelText(/^Название/)

    await user.click(screen.getByRole('tab', { name: /Проверки/ }))
    await user.click(screen.getByRole('button', { name: 'Проверить' }))

    expect(
      await screen.findByText(/Схема в записи не нужна/),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Инструмент «python» встречается дважды/),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Имя переменной «2BAD_NAME» не подходит/),
    ).toBeInTheDocument()

    const goToLine = screen.getAllByRole('button', { name: /строка \d+/ })[0]
    expect(goToLine).toBeDefined()
    await user.click(goToLine as HTMLElement)
    expect(screen.getByRole('tab', { name: 'Исходник' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    const highlighted = document.querySelector('.bg-accent-bg')
    expect(highlighted).not.toBeNull()
    expect(highlighted?.id).toMatch(/^src-line-\d+$/)
  })

  it('предпросмотр рендера: файлы кита из документа', async () => {
    const user = userEvent.setup()
    renderEditor()
    await screen.findByLabelText(/^Название/)

    await user.click(screen.getByRole('tab', { name: /Проверки/ }))
    await user.click(
      screen.getByRole('button', { name: 'Предпросмотр рендера' }),
    )

    expect(await screen.findByText('Файлы кита')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /kit\.yaml$/ }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /Dockerfile$/ }),
    ).toBeInTheDocument()
  })
})

describe('ImageEditor — внешнее изменение файла (FR-LIB-06)', () => {
  /** Редактор с доступом к кешу: правка файла снаружи и перечитывание */
  function renderExternal() {
    return renderEditor()
  }

  /** Правит файл мимо формы и сообщает о изменении, как ядро (10.7.5) */
  async function editOutside(client: QueryClient, title: string) {
    editExternalDocument('image', 'dotnet10', (doc) => {
      doc['title'] = title
    })
    await client.invalidateQueries({ queryKey: ['library'] })
  }

  it('чистая форма тихо подгружает изменённый файл, баннера нет', async () => {
    const client = renderExternal().client
    expect(await screen.findByLabelText(/^Название/)).toHaveValue(
      '.NET 10 SDK + OpenCode',
    )

    await editOutside(client, 'Внешняя версия')

    await waitFor(() =>
      expect(screen.getByLabelText(/^Название/)).toHaveValue('Внешняя версия'),
    )
    expect(screen.queryByText(/изменён вне приложения/)).not.toBeInTheDocument()
  })

  it('при несохранённых правках баннер показывается, правки не тронуты', async () => {
    const user = userEvent.setup()
    const client = renderExternal().client
    const title = await screen.findByLabelText(/^Название/)
    await user.clear(title)
    await user.type(title, 'Моя правка')

    await editOutside(client, 'Внешняя версия')

    expect(
      await screen.findByText(/изменён вне приложения/),
    ).toBeInTheDocument()
    expect(screen.getByLabelText(/^Название/)).toHaveValue('Моя правка')
  })

  it('«Показать различия» открывает диалог с удалёнными и добавленными строками', async () => {
    const user = userEvent.setup()
    const client = renderExternal().client
    await user.clear(await screen.findByLabelText(/^Название/))
    await user.type(screen.getByLabelText(/^Название/), 'Моя правка')
    await editOutside(client, 'Внешняя версия')
    await screen.findByText(/изменён вне приложения/)

    await user.click(screen.getByRole('button', { name: 'Показать различия' }))
    const dialog = screen.getByRole('dialog', {
      name: 'Различия: images/dotnet10.yaml',
    })
    expect(
      within(dialog).getByText('title: .NET 10 SDK + OpenCode'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('title: Внешняя версия'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(/добавлено 1, удалено 1/),
    ).toBeInTheDocument()
  })

  it('«Перезагрузить» после подтверждения загружает версию из файла', async () => {
    const user = userEvent.setup()
    const client = renderExternal().client
    await user.clear(await screen.findByLabelText(/^Название/))
    await user.type(screen.getByLabelText(/^Название/), 'Моя правка')
    await editOutside(client, 'Внешняя версия')
    await screen.findByText(/изменён вне приложения/)

    await user.click(screen.getByRole('button', { name: 'Перезагрузить' }))
    const dialog = screen.getByRole('dialog', {
      name: 'Перезагрузить images/dotnet10.yaml?',
    })
    await user.click(
      within(dialog).getByRole('button', { name: 'Перезагрузить' }),
    )

    await waitFor(() =>
      expect(screen.getByLabelText(/^Название/)).toHaveValue('Внешняя версия'),
    )
    expect(screen.queryByText(/изменён вне приложения/)).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('«Оставить мои правки» закрывает баннер; сохранение даёт 409 library.file_changed', async () => {
    const user = userEvent.setup()
    const client = renderExternal().client
    await user.clear(await screen.findByLabelText(/^Название/))
    await user.type(screen.getByLabelText(/^Название/), 'Моя правка')
    await editOutside(client, 'Внешняя версия')
    await screen.findByText(/изменён вне приложения/)

    await user.click(
      screen.getByRole('button', { name: 'Оставить мои правки' }),
    )
    await waitFor(() =>
      expect(
        screen.queryByText(/изменён вне приложения/),
      ).not.toBeInTheDocument(),
    )
    expect(screen.getByLabelText(/^Название/)).toHaveValue('Моя правка')

    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(
      await screen.findByText(
        /Файл images\/dotnet10\.yaml изменён вне приложения/,
      ),
    ).toBeInTheDocument()
    expect(screen.getByLabelText(/^Название/)).toHaveValue('Моя правка')
  })
})

describe('ImageEditor — ошибки после ввода, счётчик и пометки (T-3.12.20/21/33)', () => {
  it('ошибка поля появляется после ввода, счётчик в полосе ведёт к полю на другой вкладке', async () => {
    const user = userEvent.setup()
    renderEditor()
    const title = await screen.findByLabelText(/^Название/)
    expect(screen.queryByText('Название не заполнено')).not.toBeInTheDocument()

    await user.clear(title)
    expect(screen.getByText('Название не заполнено')).toBeInTheDocument()
    const bar = screen.getByTestId('form-action-bar')
    expect(
      within(bar).getByRole('button', { name: 'Сохранить' }),
    ).toBeDisabled()
    expect(
      within(bar).getByRole('button', { name: 'Ошибка: 1' }),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: 'Исходник' }))
    await user.click(within(bar).getByRole('button', { name: 'Ошибка: 1' }))
    expect(
      await screen.findByRole('tab', { name: /Основное/ }),
    ).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByLabelText(/^Название/)).toHaveFocus()
    expect(screen.getByText('Название не заполнено')).toBeInTheDocument()
  })

  it('неверный порт показывает ошибку у поля и блокирует сохранение', async () => {
    const user = userEvent.setup()
    renderEditor()
    await screen.findByLabelText(/^Название/)
    await user.click(screen.getByRole('tab', { name: /Агент/ }))

    const port = screen.getByLabelText(/^Порт сервера агента/)
    await user.clear(port)
    expect(
      screen.getByText('Порт: целое число от 1 до 65535'),
    ).toBeInTheDocument()
    expect(port).toHaveAttribute('aria-invalid', 'true')
    const bar = screen.getByTestId('form-action-bar')
    expect(
      within(bar).getByRole('button', { name: 'Ошибка: 1' }),
    ).toBeInTheDocument()
    expect(
      within(bar).getByRole('button', { name: 'Сохранить' }),
    ).toBeDisabled()
  })

  it('у legacy ошибки скрыты до ввода, но посчитаны в полосе и помечают вкладки', async () => {
    const user = userEvent.setup()
    renderEditor({ id: 'legacy' })
    await screen.findByLabelText(/^Название/)

    expect(
      screen.queryByText(/Схема в записи не нужна/),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText(/Исправьте ошибки: «Сохранить» недоступно/),
    ).not.toBeInTheDocument()
    const bar = screen.getByTestId('form-action-bar')
    expect(
      within(bar).getByRole('button', { name: 'Ошибки: 3' }),
    ).toBeInTheDocument()
    for (const name of [/Инструменты/, /Сеть/, /Переменные/]) {
      expect(
        screen.getByRole('tab', { name }).querySelector('svg'),
      ).not.toBeNull()
    }
    expect(
      screen.getByRole('tab', { name: /Основное/ }).querySelector('svg'),
    ).toBeNull()

    await user.click(screen.getByRole('tab', { name: /Сеть/ }))
    expect(
      screen.queryByText(/Схема в записи не нужна/),
    ).not.toBeInTheDocument()
    const firstHost = within(
      screen.getByRole('group', { name: 'Разрешить' }),
    ).getByLabelText('Хост, строка 1')
    await user.click(firstHost)
    await user.tab()
    expect(
      screen.getAllByText(/Схема в записи не нужна/).length,
    ).toBeGreaterThan(0)
  })

  it('после попытки сохранить ошибки показаны у всех полей', async () => {
    const user = userEvent.setup()
    renderEditor({ id: 'legacy' })
    const title = await screen.findByLabelText(/^Название/)
    const form = title.closest('form') as HTMLFormElement
    fireEvent.submit(form)

    await user.click(screen.getByRole('tab', { name: /Инструменты/ }))
    expect(
      await screen.findByText('Инструмент python уже есть в списке'),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /Переменные/ }))
    expect(
      (await screen.findAllByText(/Имя переменной «2BAD_NAME» не подходит/))
        .length,
    ).toBeGreaterThan(0)
  })

  it('оговорка о сборке — одна над полями вкладки «Сеть»', async () => {
    const user = userEvent.setup()
    renderEditor()
    await screen.findByLabelText(/^Название/)
    await user.click(screen.getByRole('tab', { name: /Сеть/ }))

    expect(
      screen.getAllByText('Применяется после сохранения и сборки образа.'),
    ).toHaveLength(1)
    expect(
      screen.queryByText(
        /Группы из библиотеки; их хосты доступны образу\. Применяется/,
      ),
    ).not.toBeInTheDocument()
    expect(
      screen.getByText('Доступ к службам машины: localhost:порт.'),
    ).toBeInTheDocument()
  })

  it('пометки полей: обязательные и необязательные на «Основном» и «Агенте»', async () => {
    const user = userEvent.setup()
    renderEditor()
    await screen.findByLabelText(/^Название/)

    expect(screen.getAllByText('*')).toHaveLength(2)
    expect(screen.getAllByText(/^Необязательно\./)).toHaveLength(3)

    await user.click(screen.getByRole('tab', { name: /Агент/ }))
    expect(screen.getAllByText('*')).toHaveLength(1)
    expect(screen.getAllByText(/^Необязательно\./)).toHaveLength(2)
  })
})
