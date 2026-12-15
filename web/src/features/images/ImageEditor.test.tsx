// Тесты редактора образа: форма и исходник показывают один документ,
// список проверок с переходом к строке, предпросмотр рендера (FR-IMG-03/05/06),
// внешнее изменение файла при несохранённых правках (FR-LIB-06).

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'

import {
  editExternalDocument,
  resetMockLibrary,
} from '@/shared/api/mock/world'
import { ImageEditor } from './ImageEditor'

function renderWithClient(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

beforeEach(() => {
  resetMockLibrary()
})

describe('ImageEditor — форма и исходник', () => {
  it('исходник показывает сохранённый документ и обновляется после записи', async () => {
    const user = userEvent.setup()
    renderWithClient(<ImageEditor id="dotnet10" onBack={() => {}} />)

    const title = await screen.findByLabelText('Название')
    expect(title).toHaveValue('.NET 10 SDK + OpenCode')

    const source = await screen.findByRole('document')
    expect(
      within(source).getByText(/DOTNET_CLI_TELEMETRY_OPTOUT/),
    ).toBeInTheDocument()

    // Форма и исходник — один документ: правка попадает в исходник после сохранения
    await user.clear(title)
    await user.type(title, 'Обновлённый образ')
    expect(
      within(source).getByText(/\.NET 10 SDK \+ OpenCode/),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(within(source).getByText(/Обновлённый образ/)).toBeInTheDocument(),
    )
  })

  it('неверная версия показывает ошибку у поля и блокирует сохранение', async () => {
    const user = userEvent.setup()
    renderWithClient(<ImageEditor id="dotnet10" onBack={() => {}} />)
    await screen.findByLabelText('Название')

    const version = screen.getByLabelText('Версия')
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
})

describe('ImageEditor — проверки', () => {
  it('список проблем с переходом к строке исходника', async () => {
    const user = userEvent.setup()
    renderWithClient(<ImageEditor id="legacy" onBack={() => {}} />)
    await screen.findByLabelText('Название')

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
    const highlighted = document.querySelector('.bg-accent-bg')
    expect(highlighted).not.toBeNull()
    expect(highlighted?.id).toMatch(/^src-line-\d+$/)
  })

  it('предпросмотр рендера: файлы кита из документа', async () => {
    const user = userEvent.setup()
    renderWithClient(<ImageEditor id="dotnet10" onBack={() => {}} />)
    await screen.findByLabelText('Название')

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
  function renderEditor() {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    render(
      <QueryClientProvider client={client}>
        <ImageEditor id="dotnet10" onBack={() => {}} />
      </QueryClientProvider>,
    )
    return client
  }

  /** Правит файл мимо формы и сообщает о изменении, как ядро (10.7.5) */
  async function editOutside(client: QueryClient, title: string) {
    editExternalDocument('image', 'dotnet10', (doc) => {
      doc['title'] = title
    })
    await client.invalidateQueries({ queryKey: ['library'] })
  }

  it('чистая форма тихо подгружает изменённый файл, баннера нет', async () => {
    const client = renderEditor()
    expect(await screen.findByLabelText('Название')).toHaveValue(
      '.NET 10 SDK + OpenCode',
    )

    await editOutside(client, 'Внешняя версия')

    await waitFor(() =>
      expect(screen.getByLabelText('Название')).toHaveValue('Внешняя версия'),
    )
    expect(
      screen.queryByText(/изменён вне приложения/),
    ).not.toBeInTheDocument()
  })

  it('при несохранённых правках баннер показывается, правки не тронуты', async () => {
    const user = userEvent.setup()
    const client = renderEditor()
    const title = await screen.findByLabelText('Название')
    await user.clear(title)
    await user.type(title, 'Моя правка')

    await editOutside(client, 'Внешняя версия')

    expect(
      await screen.findByText(/изменён вне приложения/),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Название')).toHaveValue('Моя правка')
  })

  it('«Показать различия» открывает диалог с удалёнными и добавленными строками', async () => {
    const user = userEvent.setup()
    const client = renderEditor()
    await user.clear(await screen.findByLabelText('Название'))
    await user.type(screen.getByLabelText('Название'), 'Моя правка')
    await editOutside(client, 'Внешняя версия')
    await screen.findByText(/изменён вне приложения/)

    await user.click(
      screen.getByRole('button', { name: 'Показать различия' }),
    )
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
    const client = renderEditor()
    await user.clear(await screen.findByLabelText('Название'))
    await user.type(screen.getByLabelText('Название'), 'Моя правка')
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
      expect(screen.getByLabelText('Название')).toHaveValue('Внешняя версия'),
    )
    expect(
      screen.queryByText(/изменён вне приложения/),
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('«Оставить мои правки» закрывает баннер; сохранение даёт 409 library.file_changed', async () => {
    const user = userEvent.setup()
    const client = renderEditor()
    await user.clear(await screen.findByLabelText('Название'))
    await user.type(screen.getByLabelText('Название'), 'Моя правка')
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
    expect(screen.getByLabelText('Название')).toHaveValue('Моя правка')

    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(
      await screen.findByText(
        /Файл images\/dotnet10\.yaml изменён вне приложения/,
      ),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Название')).toHaveValue('Моя правка')
  })
})
