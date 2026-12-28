// Тесты диалогов действий образа (T-3.9.2…4, FR-IMG-16): дублирование с
// проверкой имени и заголовком, переименование с пояснением о пересборке,
// удаление с вводом идентификатора, ссылками из состояния и карточкой
// image.in_use; после действия — инвалидация списка, состояний и профилей.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { ApiError, api } from '@/shared/api'
import type {
  DocumentEnvelope,
  ImageState,
  SandboxSummary,
} from '@/shared/api/contracts'

import {
  DeleteImageDialog,
  DuplicateImageDialog,
  RenameImageDialog,
} from './ImageActions'

function envelope(id: string): DocumentEnvelope {
  return {
    document: { schema: 1, title: id, version: '1.0.0' },
    hash: 'hash-1',
    modifiedAt: '2026-12-16T10:00:00.000Z',
  }
}

function imageState(patch: Partial<ImageState> = {}): ImageState {
  return {
    id: 'dotnet10',
    version: '1.0.0',
    built: false,
    outdated: false,
    changedInputs: [],
    lastBuiltAt: null,
    report: null,
    references: {
      profiles: [],
      sandboxes: [],
      tars: [],
      templates: [],
    },
    ...patch,
  }
}

function setup(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
  return { client, invalidate }
}

function errorBody(code: string, params: Record<string, unknown>) {
  return {
    code,
    params,
    technical: code,
    details: [],
    hints: [] as string[],
    output: '',
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('DuplicateImageDialog (T-3.9.2)', () => {
  it('проверяет идентификатор, передаёт заголовок и инвалидирует запросы', async () => {
    const user = userEvent.setup()
    const duplicate = vi
      .spyOn(api, 'duplicateImage')
      .mockResolvedValue(envelope('copy'))
    const onClose = vi.fn()
    const onDuplicated = vi.fn()
    const { invalidate } = setup(
      <DuplicateImageDialog
        open
        onClose={onClose}
        imageId="dotnet10"
        initialTitle=".NET 10"
        onDuplicated={onDuplicated}
      />,
    )

    expect(
      screen.getByRole('dialog', { name: 'Дублировать образ dotnet10?' }),
    ).toBeInTheDocument()
    const confirm = screen.getByRole('button', { name: 'Дублировать' })
    expect(confirm).toBeDisabled()

    const idInput = screen.getByLabelText('Идентификатор')
    await user.type(idInput, 'x')
    expect(
      screen.getByText('Идентификатор: 2–41 символ, буквы, цифры и дефисы'),
    ).toBeInTheDocument()
    expect(confirm).toBeDisabled()

    await user.clear(idInput)
    await user.type(idInput, 'copy')
    const titleInput = screen.getByLabelText('Заголовок')
    expect(titleInput).toHaveValue('.NET 10')
    await user.clear(titleInput)
    await user.type(titleInput, 'Копия образа')
    expect(confirm).toBeEnabled()
    await user.click(confirm)

    await waitFor(() =>
      expect(duplicate).toHaveBeenCalledWith('dotnet10', {
        id: 'copy',
        title: 'Копия образа',
      }),
    )
    expect(onClose).toHaveBeenCalledOnce()
    expect(onDuplicated).toHaveBeenCalledWith('copy')
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['library', 'images', 'list'],
    })
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['library', 'images', 'states'],
    })
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['profiles', 'list'],
    })
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['profiles', 'detail'],
    })
  })

  it('ошибка image.already_exists показывается карточкой', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'duplicateImage').mockRejectedValue(
      new ApiError(409, errorBody('image.already_exists', { name: 'copy' })),
    )
    setup(<DuplicateImageDialog open onClose={() => {}} imageId="dotnet10" />)

    await user.type(screen.getByLabelText('Идентификатор'), 'copy')
    await user.click(screen.getByRole('button', { name: 'Дублировать' }))

    expect(
      await screen.findByText('Образ «copy» уже есть в библиотеке'),
    ).toBeInTheDocument()
    expect(screen.getByText('Дублировать не удалось')).toBeInTheDocument()
  })
})

describe('RenameImageDialog (T-3.9.3)', () => {
  it('предупреждает о пересборке, проверяет совпадение имени и переименовывает', async () => {
    const user = userEvent.setup()
    const rename = vi
      .spyOn(api, 'renameImage')
      .mockResolvedValue(envelope('dotnet11'))
    const onClose = vi.fn()
    const onRenamed = vi.fn()
    const { invalidate } = setup(
      <RenameImageDialog
        open
        onClose={onClose}
        imageId="dotnet10"
        onRenamed={onRenamed}
      />,
    )

    expect(
      screen.getByRole('dialog', { name: 'Переименовать образ dotnet10?' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'После переименования каталог сборки и отчёт переезжают к новому имени, тары переименовываются, ссылки профилей обновляются; шаблон остаётся у старого имени, поэтому образ нужно собрать заново.',
      ),
    ).toBeInTheDocument()

    const input = screen.getByLabelText('Новое имя файла')
    expect(
      screen.getByText(
        'Имя файла образа в библиотеке: 2–41 символ, латиница, цифры и дефис.',
      ),
    ).toBeInTheDocument()
    const confirm = screen.getByRole('button', { name: 'Переименовать' })
    await user.type(input, 'dotnet10')
    expect(
      screen.getByText('Новый идентификатор совпадает с текущим'),
    ).toBeInTheDocument()
    expect(confirm).toBeDisabled()

    await user.clear(input)
    await user.type(input, 'dotnet11')
    await user.click(confirm)

    await waitFor(() =>
      expect(rename).toHaveBeenCalledWith('dotnet10', { id: 'dotnet11' }),
    )
    expect(onClose).toHaveBeenCalledOnce()
    expect(onRenamed).toHaveBeenCalledWith('dotnet11')
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['library', 'images', 'states'],
    })
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['profiles', 'list'],
    })
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['profiles', 'detail'],
    })
  })

  it('ошибка image.rename_failed показывается карточкой', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'renameImage').mockRejectedValue(
      new ApiError(409, errorBody('image.rename_failed', {})),
    )
    setup(<RenameImageDialog open onClose={() => {}} imageId="dotnet10" />)

    await user.type(screen.getByLabelText('Новое имя файла'), 'dotnet11')
    await user.click(screen.getByRole('button', { name: 'Переименовать' }))

    expect(
      await screen.findByText('Переименовать образ не удалось'),
    ).toBeInTheDocument()
  })
})

describe('DeleteImageDialog (T-3.9.4)', () => {
  it('показывает ссылки из состояния, требует ввод идентификатора и удаляет', async () => {
    const user = userEvent.setup()
    const readState = vi.spyOn(api, 'readImageState').mockResolvedValue(
      imageState({
        references: {
          profiles: ['p1'],
          sandboxes: ['s1'],
          tars: ['dotnet10-1.0.0.tar'],
          templates: ['docker.io/library/dotnet10:1.0.0'],
        },
      }),
    )
    const remove = vi.spyOn(api, 'deleteImage').mockResolvedValue(undefined)
    const onClose = vi.fn()
    const onDeleted = vi.fn()
    const { invalidate } = setup(
      <DeleteImageDialog
        open
        onClose={onClose}
        imageId="dotnet10"
        onDeleted={onDeleted}
      />,
    )

    expect(
      screen.getByRole('dialog', { name: 'Удалить образ dotnet10?' }),
    ).toBeInTheDocument()
    await waitFor(() => expect(readState).toHaveBeenCalledWith('dotnet10'))
    expect(await screen.findByText('Профили: p1')).toBeInTheDocument()
    expect(screen.getByText('Песочницы: s1')).toBeInTheDocument()
    expect(screen.getByText('Тары: dotnet10-1.0.0.tar')).toBeInTheDocument()
    expect(
      screen.getByText('Шаблоны: docker.io/library/dotnet10:1.0.0'),
    ).toBeInTheDocument()

    const confirm = screen.getByRole('button', { name: 'Удалить' })
    expect(confirm).toBeDisabled()
    const nameInput = screen.getByLabelText(
      'Введите идентификатор образа dotnet10 для подтверждения',
    )
    await user.type(nameInput, 'other')
    expect(confirm).toBeDisabled()
    await user.clear(nameInput)
    await user.type(nameInput, 'dotnet10')
    expect(confirm).toBeEnabled()
    await user.click(confirm)

    await waitFor(() => expect(remove).toHaveBeenCalledWith('dotnet10'))
    expect(onClose).toHaveBeenCalledOnce()
    expect(onDeleted).toHaveBeenCalledWith('dotnet10')
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['library', 'images', 'list'],
    })
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['library', 'images', 'states'],
    })
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['profiles', 'list'],
    })
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['profiles', 'detail'],
    })
  })

  it('при image.in_use — подтверждение второго класса со ссылками и повтором с confirmReferences', async () => {
    const user = userEvent.setup()
    const sandbox: SandboxSummary = {
      name: 's1',
      id: 'sb-1',
      agent: 'opencode',
      status: 'running',
      lastUsedAt: '2026-12-16T10:00:00.000Z',
      mounts: [],
      workspaces: [],
      createdAt: '2026-12-16T09:00:00.000Z',
      detached: false,
      cpus: null,
      memory: null,
      memoryMib: null,
    }
    vi.spyOn(api, 'readImageState').mockResolvedValue(
      imageState({
        references: {
          profiles: ['p1'],
          sandboxes: ['s1'],
          tars: [],
          templates: [],
        },
      }),
    )
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([sandbox])
    const remove = vi
      .spyOn(api, 'deleteImage')
      .mockRejectedValueOnce(
        new ApiError(409, {
          code: 'image.in_use',
          params: { name: 'dotnet10', profiles: 1, sandboxes: 1 },
          technical: 'in use',
          details: [
            { code: 'image.in_use.profile', params: { name: 'p1' } },
            { code: 'image.in_use.sandbox', params: { name: 's1' } },
          ],
          hints: ['image.hint.in_use'],
          output: '',
        }),
      )
      .mockResolvedValueOnce(undefined)
    const onDeleted = vi.fn()
    setup(
      <DeleteImageDialog
        open
        onClose={() => {}}
        imageId="dotnet10"
        onDeleted={onDeleted}
      />,
    )

    const dialog = screen.getByRole('dialog', {
      name: 'Удалить образ dotnet10?',
    })
    await user.type(
      within(dialog).getByLabelText(
        'Введите идентификатор образа dotnet10 для подтверждения',
      ),
      'dotnet10',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))

    expect(
      await within(dialog).findByText(
        'Профили перестанут запускаться, пока не выберут другой образ.',
      ),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('Профили: p1')).toBeInTheDocument()
    expect(within(dialog).getByText('Песочницы:')).toBeInTheDocument()
    expect(await within(dialog).findByText('s1 — работает')).toBeInTheDocument()
    expect(remove).toHaveBeenCalledWith('dotnet10')

    const confirm = within(dialog).getByRole('button', { name: 'Удалить' })
    expect(confirm).toBeEnabled()
    await user.click(confirm)

    await waitFor(() =>
      expect(remove).toHaveBeenLastCalledWith('dotnet10', {
        confirmReferences: true,
      }),
    )
    expect(onDeleted).toHaveBeenCalledWith('dotnet10')
  })

  it('ошибка image.in_use без ссылок показывается карточкой', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'readImageState').mockResolvedValue(imageState())
    vi.spyOn(api, 'deleteImage').mockRejectedValue(
      new ApiError(409, {
        ...errorBody('image.in_use', {
          name: 'dotnet10',
          profiles: 1,
          sandboxes: 0,
        }),
        hints: ['image.hint.in_use'],
      }),
    )
    setup(<DeleteImageDialog open onClose={() => {}} imageId="dotnet10" />)

    const dialog = screen.getByRole('dialog', {
      name: 'Удалить образ dotnet10?',
    })
    await user.type(
      within(dialog).getByLabelText(
        'Введите идентификатор образа dotnet10 для подтверждения',
      ),
      'dotnet10',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))

    expect(
      await within(dialog).findByText('Удалить не удалось'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Образ «dotnet10» используется и не может быть удалён: профили — 1, песочницы — 0',
      ),
    ).toBeInTheDocument()
    expect(within(dialog).queryByText('Песочницы:')).not.toBeInTheDocument()
  })
})
