// Тесты мастера создания образа (T-2.2.3, FR-IMG-02, FR-GEN-08): проверка
// имени и версии при вводе, обязательные поля, ошибки проверки ядра у полей,
// создание файла и прохождение правил модели и проверки библиотеки.

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'

import { api, ApiError } from '@/shared/api'
import {
  mockReadImage,
  mockValidateLibrary,
  resetMockLibrary,
} from '@/shared/api/mock/world'
import {
  isValidImageId,
  isValidImageVersion,
  networkListsHaveErrors,
  normalizeImageDocument,
  normalizeImageDocumentForSave,
  wizardImageDocument,
  type ImageDocument,
} from './model'
import { ImageWizard } from './ImageWizard'

function renderWithClient(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

async function fillBasics(
  user: ReturnType<typeof userEvent.setup>,
  values: { id?: string; title?: string; version?: string } = {},
) {
  const id = values.id ?? 'wizard-demo'
  const title = values.title ?? 'Мастер'
  const version = values.version ?? '1.0.0'
  const idInput = screen.getByLabelText('Имя файла')
  await user.type(idInput, id)
  const titleInput = screen.getByLabelText('Название')
  await user.type(titleInput, title)
  const versionInput = screen.getByLabelText('Версия')
  await user.clear(versionInput)
  await user.type(versionInput, version)
}

const createButton = () => screen.getByRole('button', { name: /^Создать$/ })

beforeEach(() => {
  resetMockLibrary()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ImageWizard — проверка полей и подсказки', () => {
  it('проверяет имя и версию при вводе, обязательные поля и подсказки', async () => {
    const user = userEvent.setup()
    renderWithClient(<ImageWizard onClose={() => {}} onCreated={() => {}} />)
    expect(
      await screen.findByRole('heading', { name: 'Мастер создания образа' }),
    ).toBeInTheDocument()

    expect(screen.getByText('Имя файла не заполнено')).toBeInTheDocument()
    expect(screen.getByText('Название не заполнено')).toBeInTheDocument()
    expect(createButton()).toBeDisabled()

    // FR-GEN-08: подсказка у каждого поля
    expect(
      screen.getByText(/Буквы, цифры и дефисы, 2–41 символ/),
    ).toBeInTheDocument()
    expect(screen.getByText(/MAJOR\.MINOR\.PATCH/)).toBeInTheDocument()
    expect(
      screen.getByText(/Базовый шаблон и сервер агента/),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Порядок инструментов — порядок слоёв в образе/),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByText(/Группы текущей библиотеки/)).toBeInTheDocument(),
    )
    expect(screen.getByText(/providers\/<имя>\.yaml/)).toBeInTheDocument()
    expect(
      screen.getByText(/Автозапуск сервера агента при старте песочницы/),
    ).toBeInTheDocument()
    expect(screen.getByText(/1–65535/)).toBeInTheDocument()

    const idInput = screen.getByLabelText('Имя файла')
    await user.type(idInput, 'x')
    expect(
      screen.getByText('Имя: 2–41 символ, буквы, цифры и дефисы'),
    ).toBeInTheDocument()

    const versionInput = screen.getByLabelText('Версия')
    await user.clear(versionInput)
    await user.type(versionInput, 'beta')
    expect(
      screen.getByText('Версия — три числа через точку: 1.2.3'),
    ).toBeInTheDocument()
    expect(createButton()).toBeDisabled()

    await user.type(screen.getByLabelText('Название'), 'Проверочный образ')
    await user.clear(idInput)
    await user.type(idInput, 'wizard-validation')
    await user.clear(versionInput)
    await user.type(versionInput, '1.2.3')
    await waitFor(() => expect(createButton()).toBeEnabled())
  })

  it('имя занято: ошибка у поля, мастер не закрывается', async () => {
    const user = userEvent.setup()
    const onCreated = vi.fn()
    renderWithClient(<ImageWizard onClose={() => {}} onCreated={onCreated} />)
    await fillBasics(user, { id: 'dotnet10', title: 'Дубль' })
    await waitFor(() => expect(createButton()).toBeEnabled())
    await user.click(createButton())

    expect(
      await screen.findByText('Образ dotnet10 уже есть'),
    ).toBeInTheDocument()
    expect(onCreated).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Имя файла')).toHaveValue('dotnet10')
  })
})

describe('ImageWizard — создание образа', () => {
  it('создаёт документ, проходящий правила model.ts и проверку библиотеки', async () => {
    const user = userEvent.setup()
    const onCreated = vi.fn()
    renderWithClient(<ImageWizard onClose={() => {}} onCreated={onCreated} />)
    await fillBasics(user, {
      id: 'wizard-demo',
      title: 'Образ мастера',
      version: '1.2.3',
    })

    // Агент opencode: выпуск по умолчанию из каталога
    await waitFor(() =>
      expect(screen.getByLabelText('Выпуск агента')).toHaveValue('2.5.1'),
    )
    await user.selectOptions(screen.getByLabelText('Выпуск агента'), '2.5.0')

    // Инструменты из каталога по порядку
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Добавить/ })).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: /Добавить/ }))
    await user.click(screen.getByRole('button', { name: /^Node\.js/ }))
    await user.click(screen.getByRole('button', { name: /Добавить/ }))
    await user.click(screen.getByRole('button', { name: /^Python/ }))

    // Сетевая группа из библиотеки
    const group = await screen.findByRole('checkbox', { name: /nuget/i })
    await user.click(group)

    await user.type(
      screen.getByLabelText('Провайдер по умолчанию'),
      'demo-cloud',
    )
    await waitFor(() => expect(createButton()).toBeEnabled())
    await user.click(createButton())

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('wizard-demo'))
    const saved = mockReadImage('wizard-demo')
    const document = saved.document as unknown as ImageDocument
    expect(document).toMatchObject({
      schema: 1,
      title: 'Образ мастера',
      version: '1.2.3',
      agent: { kind: 'opencode', release: '2.5.0' },
      tools: ['node', 'python'],
      network: {
        groups: ['nuget'],
        allow: [],
        deny: [],
        hostServices: [],
      },
      provider: 'demo-cloud',
      server: { autostart: true, port: 4096 },
    })

    // Правила model.ts: имя, версия, списки хостов, обратный круг
    expect(isValidImageId('wizard-demo')).toBe(true)
    expect(isValidImageVersion(document.version)).toBe(true)
    expect(
      networkListsHaveErrors(
        normalizeImageDocument(document as unknown as Record<string, unknown>),
      ),
    ).toBe(false)
    expect(
      normalizeImageDocumentForSave(
        normalizeImageDocument(document as unknown as Record<string, unknown>),
      ),
    ).toEqual(document)

    const issues = mockValidateLibrary().issues.filter(
      (issue) => issue.file === 'images/wizard-demo.yaml',
    )
    expect(issues).toEqual([])
  })

  it('shell: выпуск скрыт, документ без release', async () => {
    const user = userEvent.setup()
    const onCreated = vi.fn()
    renderWithClient(<ImageWizard onClose={() => {}} onCreated={onCreated} />)
    await fillBasics(user, { id: 'wizard-shell', title: 'Только оболочка' })
    await waitFor(() =>
      expect(screen.getByLabelText('Выпуск агента')).toHaveValue('2.5.1'),
    )
    await user.selectOptions(screen.getByLabelText('Агент'), 'shell')
    expect(screen.queryByLabelText('Выпуск агента')).not.toBeInTheDocument()

    await waitFor(() => expect(createButton()).toBeEnabled())
    await user.click(createButton())
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('wizard-shell'))
    const document = mockReadImage('wizard-shell')
      .document as unknown as ImageDocument
    expect(document.agent).toEqual({ kind: 'shell', release: null })
  })

  it('wizardImageDocument проходит правила model.ts', () => {
    const raw = wizardImageDocument({
      id: 'document-check',
      title: '  Документ  ',
      version: ' 2.0.0 ',
      agentKind: 'shell',
      agentRelease: '2.5.0',
      tools: ['python', { dotnet: { sdk: '10.0.405' } }],
      groups: ['nuget'],
      provider: '  ',
      autostart: false,
      port: 4097,
    })
    const document = normalizeImageDocumentForSave(
      normalizeImageDocument(raw as unknown as Record<string, unknown>),
    )
    expect(isValidImageId('document-check')).toBe(true)
    expect(isValidImageVersion(document.version)).toBe(true)
    expect(document.title).toBe('Документ')
    expect(document.version).toBe('2.0.0')
    expect(document.agent).toEqual({ kind: 'shell', release: null })
    expect(document.provider).toBeNull()
    expect(document.tools).toEqual(['python', { dotnet: { sdk: '10.0.405' } }])
    expect(networkListsHaveErrors(document)).toBe(false)
  })
})

describe('ImageWizard — ошибки проверки ядра', () => {
  it('ошибки проверки показываются у полей, мастер остаётся открыт', async () => {
    const user = userEvent.setup()
    const onCreated = vi.fn()
    vi.spyOn(api, 'saveImage').mockRejectedValueOnce(
      new ApiError(400, {
        code: 'library.validation_failed',
        params: { file: 'images/wizard-error.yaml' },
        technical: 'validation failed',
        details: [
          {
            key: 'title',
            code: 'schema.field_required',
            params: { key: 'title' },
          },
          {
            key: 'version',
            code: 'schema.field_invalid',
            params: {
              key: 'version',
              reason: 'string_pattern',
              message: 'version must be MAJOR.MINOR.PATCH',
            },
          },
        ],
        hints: [],
        output: '',
      }),
    )
    renderWithClient(<ImageWizard onClose={() => {}} onCreated={onCreated} />)
    await fillBasics(user, {
      id: 'wizard-error',
      title: 'Проверка ошибок',
      version: '1.0.0',
    })
    await waitFor(() => expect(createButton()).toBeEnabled())
    await user.click(createButton())

    expect(
      await screen.findByText('Не заполнено поле title'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Значение поля version не подходит: version must be MAJOR.MINOR.PATCH',
      ),
    ).toBeInTheDocument()
    expect(onCreated).not.toHaveBeenCalled()
    expect(
      screen.getByRole('heading', { name: 'Мастер создания образа' }),
    ).toBeInTheDocument()
    // Правка снимает ошибку сервера, введённое не теряется
    await user.type(screen.getByLabelText('Название'), '!')
    expect(
      screen.queryByText('Не заполнено поле title'),
    ).not.toBeInTheDocument()
  })
})
