// Тесты панели исходника (T-3.9.1, FR-LIB-07): правка текста с номерами
// строк, сохранение с baseHash, отмена, read-only для прочих файлов,
// library.file_changed с перечитыванием и ошибки с переходом к строке.

import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { ApiError, api } from '@/shared/api'
import type { SourceFile } from '@/shared/api/contracts'

import { SourcePanel } from './SourcePanel'

function sourceFile(
  content = 'schema: 1\ntitle: Old\n',
  hash = 'hash-1',
  path = 'images/demo.yaml',
): SourceFile {
  return {
    path,
    content,
    hash,
    modifiedAt: '2026-12-16T10:00:00.000Z',
  }
}

function renderPanel(props: {
  editable?: boolean
  onSaved?: (source: SourceFile) => void
  path?: string
}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <SourcePanel
        path={props.path ?? 'images/demo.yaml'}
        highlightLine={null}
        title="Исходник"
        editable={props.editable}
        onSaved={props.onSaved}
      />
    </QueryClientProvider>,
  )
  return client
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('SourcePanel — правка исходника (T-3.9.1)', () => {
  it('«Изменить» открывает поле с номерами строк, «Сохранить» пишет с baseHash', async () => {
    const user = userEvent.setup()
    const read = vi
      .spyOn(api, 'libraryFileSource')
      .mockResolvedValueOnce(sourceFile())
      .mockResolvedValue(sourceFile('schema: 1\ntitle: New\n', 'hash-2'))
    const save = vi
      .spyOn(api, 'saveFileSource')
      .mockResolvedValue(sourceFile('schema: 1\ntitle: New\n', 'hash-2'))
    const onSaved = vi.fn()
    renderPanel({ editable: true, onSaved })

    expect(await screen.findByText(/title: Old/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Изменить' }))

    const textarea = screen.getByLabelText('Текст исходника')
    expect(textarea).toHaveValue('schema: 1\ntitle: Old\n')
    expect(document.getElementById('src-edit-line-1')).toHaveTextContent('1')
    expect(document.getElementById('src-edit-line-2')).toHaveTextContent('2')

    fireEvent.change(textarea, {
      target: { value: 'schema: 1\ntitle: New\n' },
    })
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        path: 'images/demo.yaml',
        content: 'schema: 1\ntitle: New\n',
        baseHash: 'hash-1',
      }),
    )
    expect(onSaved).toHaveBeenCalledWith(
      sourceFile('schema: 1\ntitle: New\n', 'hash-2'),
    )
    // После сохранения форма возвращается к просмотру, исходник перечитан
    await waitFor(() =>
      expect(
        screen.queryByLabelText('Текст исходника'),
      ).not.toBeInTheDocument(),
    )
    expect(await screen.findByText(/title: New/)).toBeInTheDocument()
    await waitFor(() =>
      expect(read.mock.calls.length).toBeGreaterThanOrEqual(2),
    )
  })

  it('«Отмена» закрывает правку без сохранения', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'libraryFileSource').mockResolvedValue(sourceFile())
    const save = vi.spyOn(api, 'saveFileSource')
    renderPanel({ editable: true })

    await screen.findByText(/title: Old/)
    await user.click(screen.getByRole('button', { name: 'Изменить' }))
    fireEvent.change(screen.getByLabelText('Текст исходника'), {
      target: { value: 'title: Changed' },
    })
    await user.click(screen.getByRole('button', { name: 'Отмена' }))

    expect(screen.queryByLabelText('Текст исходника')).not.toBeInTheDocument()
    expect(screen.getByText(/title: Old/)).toBeInTheDocument()
    expect(save).not.toHaveBeenCalled()
  })

  it('панель файла группы только для чтения — кнопки «Изменить» нет', async () => {
    vi.spyOn(api, 'libraryFileSource').mockResolvedValue(
      sourceFile('schema: 1\ntitle: Old\n', 'hash-1', 'groups/demo.yaml'),
    )
    renderPanel({ path: 'groups/demo.yaml' })

    expect(await screen.findByText(/title: Old/)).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Изменить' }),
    ).not.toBeInTheDocument()
    expect(screen.getByText(/только чтение/)).toBeInTheDocument()
  })

  it('файл образа редактируем и без явного признака editable', async () => {
    vi.spyOn(api, 'libraryFileSource').mockResolvedValue(sourceFile())
    renderPanel({})

    expect(await screen.findByText(/title: Old/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Изменить' })).toBeInTheDocument()
  })

  it('library.file_changed предлагает перечитать файл', async () => {
    const user = userEvent.setup()
    const read = vi
      .spyOn(api, 'libraryFileSource')
      .mockResolvedValueOnce(sourceFile())
      .mockResolvedValue(sourceFile('schema: 1\ntitle: External\n', 'hash-ext'))
    vi.spyOn(api, 'saveFileSource').mockRejectedValue(
      new ApiError(409, {
        code: 'library.file_changed',
        params: { file: 'images/demo.yaml' },
        technical: 'changed',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderPanel({ editable: true })

    await screen.findByText(/title: Old/)
    await user.click(screen.getByRole('button', { name: 'Изменить' }))
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect(
      await screen.findByText(/Файл images\/demo\.yaml изменён вне приложения/),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Перечитать' }))

    await waitFor(() =>
      expect(screen.getByLabelText('Текст исходника')).toHaveValue(
        'schema: 1\ntitle: External\n',
      ),
    )
    expect(screen.queryByText(/изменён вне приложения/)).not.toBeInTheDocument()
    expect(read.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('ошибка проверки показывает карточку и подсвечивает строку из details', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'libraryFileSource').mockResolvedValue(
      sourceFile('schema: 1\nversion: bad\ntitle: x\nmode: bad\n'),
    )
    vi.spyOn(api, 'saveFileSource').mockRejectedValue(
      new ApiError(400, {
        code: 'library.validation_failed',
        params: { file: 'images/demo.yaml' },
        technical: 'validation failed',
        details: [
          {
            file: 'images/demo.yaml',
            key: 'version',
            line: 2,
            code: 'schema.field_invalid',
            params: {
              key: 'version',
              reason: 'string_pattern',
              message: 'bad',
            },
          },
          {
            file: 'images/demo.yaml',
            key: 'mode',
            line: 4,
            code: 'schema.field_invalid',
            params: { key: 'mode', reason: 'string_pattern', message: 'bad' },
          },
        ],
        hints: [],
        output: '',
      }),
    )
    renderPanel({ editable: true })

    await screen.findByText(/version: bad/)
    await user.click(screen.getByRole('button', { name: 'Изменить' }))
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect(
      await screen.findByText('Сохранить исходник не удалось'),
    ).toBeInTheDocument()
    expect(screen.getAllByText(/Значение поля .* не подходит/)).toHaveLength(2)
    expect(document.getElementById('src-edit-line-2')).toHaveClass(
      'bg-accent-bg',
    )
    // Переход к другой строке ошибки подсвечивает её в нумерации
    await user.click(screen.getByRole('button', { name: 'строка 4' }))
    expect(document.getElementById('src-edit-line-4')).toHaveClass(
      'bg-accent-bg',
    )
    expect(
      within(
        document.getElementById('src-edit-line-2') as HTMLElement,
      ).getByText('2'),
    ).toBeInTheDocument()
  })
})
