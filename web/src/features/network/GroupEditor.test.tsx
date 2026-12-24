// Тесты редактора сетевой группы: проверка хоста при вводе и показ ошибок
// строк после ввода, ошибки сохранения по строкам, черновик, полоса действий,
// отказ в удалении используемой группы (FR-LIB-03/04), внешнее изменение
// файла при несохранённых правках (FR-LIB-06).

import { useState } from 'react'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'

import type { LibraryOut } from '@/shared/api/contracts'
import {
  editExternalDocument,
  mockListGroups,
  resetMockLibrary,
} from '@/shared/api/mock/world'
import { librariesKey } from '@/shared/api/queries'
import {
  __resetDraftStorageForTests,
  hasDraft,
  readDraft,
} from '@/shared/lib/draft-store'
import { GroupEditor } from './GroupEditor'
import { HostLines } from './HostLines'

// Текущая библиотека заглушки: черновик формы привязан к её идентификатору
const LIBRARIES: LibraryOut[] = [
  {
    id: 'lib-1a2b3c4d',
    name: 'Демо-библиотека',
    path: 'C:/sbx-demo/library',
    isCurrent: true,
  },
]

function makeClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  client.setQueryData(librariesKey, LIBRARIES)
  return client
}

function renderWithClient(ui: React.ReactElement) {
  return render(
    <QueryClientProvider client={makeClient()}>{ui}</QueryClientProvider>,
  )
}

beforeEach(() => {
  resetMockLibrary()
  __resetDraftStorageForTests()
  window.sessionStorage.clear()
})

describe('HostLines — ошибки сохранения по строкам', () => {
  it('показывает код ошибки из details[] рядом с нужной строкой', () => {
    const serverErrors = new Map<number, string>([[1, 'host.scheme']])
    render(
      <HostLines
        entries={['example.com', 'https://example.com']}
        onChange={() => {}}
        label="Хосты"
        serverErrors={serverErrors}
      />,
    )
    expect(screen.getByText(/Схема в записи не нужна/)).toBeInTheDocument()
    expect(
      screen.getByText(/Лишние пробелы|Не похоже на домен|Схема в записи/),
    ).toBeInTheDocument()
  })

  it('ошибка при вводе: схема, затем исправление снимает ошибку', async () => {
    const user = userEvent.setup()
    function Wrapper() {
      const [entries, setEntries] = useState<string[]>([''])
      return <HostLines entries={entries} onChange={setEntries} label="Хосты" />
    }
    render(<Wrapper />)
    const input = screen.getByLabelText('Хост, строка 1')
    await user.type(input, 'https://example.com')
    expect(screen.getByText(/Схема в записи не нужна/)).toBeInTheDocument()
    expect(input).toHaveAttribute('aria-invalid')

    await user.clear(input)
    await user.type(input, 'example.com')
    expect(
      screen.queryByText(/Схема в записи не нужна/),
    ).not.toBeInTheDocument()
  })
})

describe('GroupEditor — новая группа', () => {
  it('ошибочная запись блокирует сохранение, после исправления группа создаётся', async () => {
    const user = userEvent.setup()
    renderWithClient(<GroupEditor id="e2e-group" isNew onBack={() => {}} />)

    const title = screen.getByLabelText(/Название/)
    await user.type(title, 'Тестовая группа')

    const host = screen.getByLabelText('Хост, строка 1')
    await user.type(host, 'https://bad.example')
    expect(screen.getByText(/Схема в записи не нужна/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()

    await user.clear(host)
    await user.type(host, 'bad.example')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Сохранить' })).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))

    await waitFor(() => {
      const groups = mockListGroups().map((summary) => summary.id)
      expect(groups).toContain('e2e-group')
    })
    const saved = mockListGroups().find((summary) => summary.id === 'e2e-group')
    expect(saved?.title).toBe('Тестовая группа')
  })
})

describe('GroupEditor — ошибки строк хостов (T-3.12.35)', () => {
  it('новая пустая строка не показывает ошибку до ввода; неверная запись показывает, сохранение выключено', async () => {
    const user = userEvent.setup()
    renderWithClient(<GroupEditor id="opencode" onBack={() => {}} />)
    await screen.findByLabelText(/Название/)

    await user.click(screen.getByRole('button', { name: 'Добавить хост' }))
    const newHost = screen.getByLabelText('Хост, строка 4')
    expect(newHost).toHaveValue('')
    expect(screen.queryByText(/Запись пустая/)).not.toBeInTheDocument()
    expect(newHost).not.toHaveAttribute('aria-invalid')

    const bar = screen.getByTestId('form-action-bar')
    const save = within(bar).getByRole('button', { name: 'Сохранить' })
    expect(save).toBeDisabled()
    expect(
      within(bar).getByRole('button', { name: 'Ошибка: 1' }),
    ).toBeInTheDocument()

    await user.type(newHost, 'https://bad.example')
    expect(screen.getByText(/Схема в записи не нужна/)).toBeInTheDocument()
    expect(newHost).toHaveAttribute('aria-invalid')
    expect(save).toBeDisabled()
    expect(
      within(bar).getByRole('button', { name: 'Ошибка: 1' }),
    ).toBeInTheDocument()
  })

  it('уход из пустой строки без ввода показывает ошибку', async () => {
    const user = userEvent.setup()
    renderWithClient(<GroupEditor id="opencode" onBack={() => {}} />)
    await screen.findByLabelText(/Название/)

    await user.click(screen.getByRole('button', { name: 'Добавить хост' }))
    const newHost = screen.getByLabelText('Хост, строка 4')
    expect(screen.queryByText(/Запись пустая/)).not.toBeInTheDocument()

    await user.click(newHost)
    await user.tab()
    expect(screen.getByText(/Запись пустая/)).toBeInTheDocument()
    expect(newHost).toHaveAttribute('aria-invalid')
  })

  it('переход к ошибке из полосы действий фокусирует первую ошибочную строку', async () => {
    const user = userEvent.setup()
    renderWithClient(<GroupEditor id="opencode" onBack={() => {}} />)
    await screen.findByLabelText(/Название/)

    await user.click(screen.getByRole('button', { name: 'Добавить хост' }))
    const newHost = screen.getByLabelText('Хост, строка 4')
    const bar = screen.getByTestId('form-action-bar')
    await user.click(within(bar).getByRole('button', { name: 'Ошибка: 1' }))

    expect(newHost).toHaveFocus()
    expect(screen.getByText(/Запись пустая/)).toBeInTheDocument()
  })

  it('после попытки сохранить с пустой строкой ошибки показаны у всех ошибочных строк', async () => {
    const user = userEvent.setup()
    renderWithClient(<GroupEditor id="opencode" onBack={() => {}} />)
    const title = await screen.findByLabelText(/Название/)

    await user.click(screen.getByRole('button', { name: 'Добавить хост' }))
    await user.click(screen.getByRole('button', { name: 'Добавить хост' }))
    expect(screen.queryAllByText(/Запись пустая/)).toHaveLength(0)
    const bar = screen.getByTestId('form-action-bar')
    expect(
      within(bar).getByRole('button', { name: 'Ошибки: 2' }),
    ).toBeInTheDocument()

    fireEvent.submit(title.closest('form') as HTMLFormElement)
    expect(screen.getAllByText(/Запись пустая/)).toHaveLength(2)
    expect(screen.getByLabelText('Хост, строка 4')).toHaveAttribute(
      'aria-invalid',
    )
    expect(screen.getByLabelText('Хост, строка 5')).toHaveAttribute(
      'aria-invalid',
    )
    expect(
      within(bar).getByRole('button', { name: 'Сохранить' }),
    ).toBeDisabled()
  })
})

describe('GroupEditor — существующая группа', () => {
  it('показывает документ из библиотеки', async () => {
    renderWithClient(<GroupEditor id="opencode" onBack={() => {}} />)
    expect(await screen.findByLabelText(/Название/)).toHaveValue('OpenCode')
    expect(screen.getByLabelText('Хост, строка 1')).toHaveValue('opencode.ai')
    expect(screen.getByText('groups/opencode.yaml')).toBeInTheDocument()
    // Пометки полей: название обязательно, остальные — необязательны
    expect(screen.getByText('обязательно')).toBeInTheDocument()
    expect(screen.getAllByText(/^Необязательно\./)).toHaveLength(2)
  })

  it('действия — в полосе внизу: «Сохранить» одна, в шапке её нет, без изменений она выключена', async () => {
    const user = userEvent.setup()
    renderWithClient(<GroupEditor id="opencode" onBack={() => {}} />)
    const title = await screen.findByLabelText(/Название/)

    const bar = screen.getByTestId('form-action-bar')
    expect(
      within(bar).getByRole('button', { name: 'Назад к списку групп' }),
    ).toBeInTheDocument()
    const save = within(bar).getByRole('button', { name: 'Сохранить' })
    expect(save).toBeDisabled()
    expect(screen.getAllByRole('button', { name: 'Сохранить' })).toEqual([save])

    const heading = screen.getByRole('heading', { level: 1, name: 'OpenCode' })
    const header = heading.parentElement as HTMLElement
    expect(
      within(header).queryByRole('button', { name: 'Сохранить' }),
    ).not.toBeInTheDocument()
    expect(
      within(header).getByRole('button', { name: 'Удалить' }),
    ).toBeInTheDocument()

    await user.type(title, ' — правка')
    expect(within(bar).getByRole('button', { name: 'Сохранить' })).toBeEnabled()
  })

  it('используемую группу удалить нельзя: показывается, кто ссылается', async () => {
    const user = userEvent.setup()
    const onBack = vi.fn()
    renderWithClient(<GroupEditor id="opencode" onBack={onBack} />)
    await screen.findByLabelText(/Название/)

    await user.click(screen.getByRole('button', { name: 'Удалить' }))
    const dialog = screen.getByRole('dialog', {
      name: 'Удаление группы opencode',
    })
    await user.type(
      within(dialog).getByLabelText(
        'Введите имя группы opencode для подтверждения',
      ),
      'opencode',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))
    expect(
      await screen.findByText(/Группа opencode используется/),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Ссылка в images\/opencode\.yaml/),
    ).toBeInTheDocument()
    // Группа осталась в библиотеке, назад редактор не ушёл
    expect(mockListGroups().map((summary) => summary.id)).toContain('opencode')
    expect(onBack).not.toHaveBeenCalled()
  })

  it('неиспользуемая группа удаляется', async () => {
    const user = userEvent.setup()
    const onBack = vi.fn()
    renderWithClient(<GroupEditor id="local-tools" onBack={onBack} />)
    await screen.findByLabelText(/Название/)

    await user.click(screen.getByRole('button', { name: 'Удалить' }))
    const dialog = screen.getByRole('dialog', {
      name: 'Удаление группы local-tools',
    })
    await user.type(
      within(dialog).getByLabelText(
        'Введите имя группы local-tools для подтверждения',
      ),
      'local-tools',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(onBack).toHaveBeenCalled())
    expect(mockListGroups().map((summary) => summary.id)).not.toContain(
      'local-tools',
    )
  })
})

describe('GroupEditor — черновик (T-3.12.18)', () => {
  it('правка названия переживает размонтирование, после сохранения черновика нет', async () => {
    const user = userEvent.setup()
    const first = renderWithClient(
      <GroupEditor id="opencode" onBack={() => {}} />,
    )
    const title = await screen.findByLabelText(/Название/)
    expect(title).toHaveValue('OpenCode')

    await user.clear(title)
    await user.type(title, 'Черновая группа')
    await waitFor(() =>
      expect(hasDraft('lib-1a2b3c4d', 'network-group:opencode')).toBe(true),
    )
    expect(readDraft('lib-1a2b3c4d', 'network-group:opencode')).toMatchObject({
      title: 'Черновая группа',
    })
    first.unmount()

    renderWithClient(<GroupEditor id="opencode" onBack={() => {}} />)
    await waitFor(() =>
      expect(screen.getByLabelText(/Название/)).toHaveValue('Черновая группа'),
    )
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(hasDraft('lib-1a2b3c4d', 'network-group:opencode')).toBe(false),
    )
    expect(
      mockListGroups().find((summary) => summary.id === 'opencode')?.title,
    ).toBe('Черновая группа')
  })
})

describe('GroupEditor — внешнее изменение файла (FR-LIB-06)', () => {
  /** Редактор с доступом к кешу: правка файла снаружи и перечитывание */
  function renderEditor() {
    const client = makeClient()
    render(
      <QueryClientProvider client={client}>
        <GroupEditor id="opencode" onBack={() => {}} />
      </QueryClientProvider>,
    )
    return client
  }

  /** Правит файл мимо формы и сообщает о изменении, как ядро (10.7.5) */
  async function editOutside(client: QueryClient, title: string) {
    editExternalDocument('group', 'opencode', (doc) => {
      doc['title'] = title
    })
    await client.invalidateQueries({ queryKey: ['library'] })
  }

  it('чистая форма тихо подгружает изменённый файл, баннера нет', async () => {
    const client = renderEditor()
    expect(await screen.findByLabelText(/Название/)).toHaveValue('OpenCode')

    await editOutside(client, 'Внешняя версия')

    await waitFor(() =>
      expect(screen.getByLabelText(/Название/)).toHaveValue('Внешняя версия'),
    )
    expect(screen.queryByText(/изменён вне приложения/)).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('при несохранённых правках баннер показывается, правки не тронуты', async () => {
    const user = userEvent.setup()
    const client = renderEditor()
    const title = await screen.findByLabelText(/Название/)
    await user.type(title, 'Моя правка')

    await editOutside(client, 'Внешняя версия')

    expect(
      await screen.findByText(/изменён вне приложения/),
    ).toBeInTheDocument()
    // Правки остались в форме, версия из файла не подставлена
    expect(screen.getByLabelText(/Название/)).toHaveValue('OpenCodeМоя правка')
  })

  it('«Показать различия» открывает диалог с удалёнными и добавленными строками', async () => {
    const user = userEvent.setup()
    const client = renderEditor()
    await user.type(await screen.findByLabelText(/Название/), 'Моя правка')
    await editOutside(client, 'Внешняя версия')
    await screen.findByText(/изменён вне приложения/)

    await user.click(screen.getByRole('button', { name: 'Показать различия' }))
    const dialog = screen.getByRole('dialog', {
      name: 'Различия: groups/opencode.yaml',
    })
    // Версия формы удалена, версия из файла добавлена; порядок строк сохранён
    expect(within(dialog).getByText('title: OpenCode')).toBeInTheDocument()
    expect(
      within(dialog).getByText('title: Внешняя версия'),
    ).toBeInTheDocument()
    // Итог различий для экранного диктора
    expect(
      within(dialog).getByText(/добавлено 1, удалено 1/),
    ).toBeInTheDocument()
  })

  it('«Перезагрузить» после подтверждения загружает версию из файла', async () => {
    const user = userEvent.setup()
    const client = renderEditor()
    await user.type(await screen.findByLabelText(/Название/), 'Моя правка')
    await editOutside(client, 'Внешняя версия')
    await screen.findByText(/изменён вне приложения/)

    await user.click(screen.getByRole('button', { name: 'Перезагрузить' }))
    const dialog = screen.getByRole('dialog', {
      name: 'Перезагрузить groups/opencode.yaml?',
    })
    expect(
      within(dialog).getByText('несохранённые правки формы'),
    ).toBeInTheDocument()
    await user.click(
      within(dialog).getByRole('button', { name: 'Перезагрузить' }),
    )

    await waitFor(() =>
      expect(screen.getByLabelText(/Название/)).toHaveValue('Внешняя версия'),
    )
    expect(screen.queryByText(/изменён вне приложения/)).not.toBeInTheDocument()
    // Диалог подтверждения закрыт, баннер скрыт
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('«Оставить мои правки» закрывает баннер; сохранение даёт 409 library.file_changed', async () => {
    const user = userEvent.setup()
    const client = renderEditor()
    await user.type(await screen.findByLabelText(/Название/), 'Моя правка')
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
    expect(screen.getByLabelText(/Название/)).toHaveValue('OpenCodeМоя правка')

    // Сохранение поверх внешней версии: ядро отвечает 409, карточка ошибки
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(
      await screen.findByText(
        /Файл groups\/opencode\.yaml изменён вне приложения/,
      ),
    ).toBeInTheDocument()
    // Правки по-прежнему в форме
    expect(screen.getByLabelText(/Название/)).toHaveValue('OpenCodeМоя правка')
  })
})
