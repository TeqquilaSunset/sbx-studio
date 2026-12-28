// Тесты панели исходника (T-3.9.1, T-3.13.65, FR-LIB-07): просмотр, начало
// правки по «Изменить», текст и номера строк из черновика, действий панели,
// read-only для прочих файлов, library.file_changed с перечитыванием и ошибки
// с переходом к строке.

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { api } from '@/shared/api'
import type { ErrorBody, SourceFile } from '@/shared/api/contracts'

import { SourcePanel, type SourcePanelProps } from './SourcePanel'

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

function renderPanel(props: Partial<SourcePanelProps> = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const defaults: SourcePanelProps = {
    path: 'images/demo.yaml',
    highlightLine: null,
    title: 'Исходник',
    editable: true,
    value: '',
    editing: false,
    onStartEdit: vi.fn(),
    onChangeText: vi.fn(),
    onCancelEdit: vi.fn(),
    onSave: vi.fn(),
    saving: false,
    saveError: null,
  }
  render(
    <QueryClientProvider client={client}>
      <SourcePanel {...defaults} {...props} />
    </QueryClientProvider>,
  )
  return client
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('SourcePanel — исходник и правка (T-3.9.1, T-3.13.65)', () => {
  it('показывает исходник, «Изменить» передаёт содержимое файла родителю', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'libraryFileSource').mockResolvedValue(sourceFile())
    const onStartEdit = vi.fn()
    renderPanel({ onStartEdit })

    expect(await screen.findByText(/title: Old/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Изменить' }))

    expect(onStartEdit).toHaveBeenCalledWith('schema: 1\ntitle: Old\n')
  })

  it('в правке показывает текст черновика и номера строк, отдаёт изменения и действия', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'libraryFileSource').mockResolvedValue(sourceFile())
    const onChangeText = vi.fn()
    const onCancelEdit = vi.fn()
    const onSave = vi.fn()
    renderPanel({
      editing: true,
      value: 'schema: 1\ntitle: New\n',
      onChangeText,
      onCancelEdit,
      onSave,
    })

    const textarea = await screen.findByLabelText('Текст исходника')
    expect(textarea).toHaveValue('schema: 1\ntitle: New\n')
    expect(document.getElementById('src-edit-line-1')).toHaveTextContent('1')
    expect(document.getElementById('src-edit-line-2')).toHaveTextContent('2')
    expect(document.getElementById('src-edit-line-3')).toHaveTextContent('3')

    await user.type(textarea, 'x')
    expect(onChangeText).toHaveBeenCalled()
    expect(onChangeText).toHaveBeenLastCalledWith('schema: 1\ntitle: New\nx')

    await user.click(screen.getByRole('button', { name: 'Отмена' }))
    expect(onCancelEdit).toHaveBeenCalledOnce()
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(onSave).toHaveBeenCalledOnce()
  })

  it('панель файла группы только для чтения — кнопки «Изменить» нет', async () => {
    vi.spyOn(api, 'libraryFileSource').mockResolvedValue(
      sourceFile('schema: 1\ntitle: Old\n', 'hash-1', 'groups/demo.yaml'),
    )
    renderPanel({ path: 'groups/demo.yaml', editable: undefined })

    expect(await screen.findByText(/title: Old/)).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Изменить' }),
    ).not.toBeInTheDocument()
    expect(screen.getByText(/только чтение/)).toBeInTheDocument()
  })

  it('файл образа редактируем и без явного признака editable', async () => {
    vi.spyOn(api, 'libraryFileSource').mockResolvedValue(sourceFile())
    renderPanel({ editable: undefined })

    expect(await screen.findByText(/title: Old/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Изменить' })).toBeInTheDocument()
  })

  it('library.file_changed предлагает перечитать файл и передаёт новый исходник', async () => {
    const user = userEvent.setup()
    const read = vi
      .spyOn(api, 'libraryFileSource')
      .mockResolvedValueOnce(sourceFile())
      .mockResolvedValue(sourceFile('schema: 1\ntitle: External\n', 'hash-ext'))
    const onReload = vi.fn()
    const saveError: ErrorBody = {
      code: 'library.file_changed',
      params: { file: 'images/demo.yaml' },
      technical: 'changed',
      details: [],
      hints: [],
      output: '',
    }
    renderPanel({
      editing: true,
      value: 'schema: 1\ntitle: Old\n',
      saveError,
      onReload,
    })

    expect(
      await screen.findByText(/Файл images\/demo\.yaml изменён вне приложения/),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Перечитать' }))

    expect(onReload).toHaveBeenCalledWith(
      sourceFile('schema: 1\ntitle: External\n', 'hash-ext'),
    )
    expect(read.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('ошибка проверки показывает карточку и подсвечивает строку из details', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'libraryFileSource').mockResolvedValue(
      sourceFile('schema: 1\nversion: bad\ntitle: x\nmode: bad\n'),
    )
    const saveError: ErrorBody = {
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
    }
    renderPanel({
      editing: true,
      value: 'schema: 1\nversion: bad\ntitle: x\nmode: bad\n',
      saveError,
    })

    expect(
      await screen.findByText('Сохранить исходник не удалось'),
    ).toBeInTheDocument()
    expect(await screen.findByLabelText('Текст исходника')).toBeInTheDocument()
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

  it('подсказка yaml.source_roundtrip показывается в карточке ошибки исходника', async () => {
    vi.spyOn(api, 'libraryFileSource').mockResolvedValue(sourceFile())
    const saveError: ErrorBody = {
      code: 'yaml.unsupported',
      params: { file: 'images/demo.yaml', reason: 'multi_document' },
      technical: 'source has more than one YAML document',
      details: [],
      hints: ['yaml.source_roundtrip'],
      output: '',
    }
    renderPanel({
      editing: true,
      value: 'schema: 1\ntitle: Old\n---\nschema: 1\n',
      saveError,
    })

    expect(
      await screen.findByText('Сохранить исходник не удалось'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        /Исходник содержит то, что приложение не сохранит без потерь/,
      ),
    ).toBeInTheDocument()
  })
})
