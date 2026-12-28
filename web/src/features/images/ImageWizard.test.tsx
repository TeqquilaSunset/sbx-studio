// Тесты мастера создания образа (T-2.2.3, T-3.12.18/19/20/21, FR-IMG-02,
// FR-IMG-08): свой маршрут /images/new, черновик между монтированиями,
// обязательные поля и свёрнутое «Дополнительно», ошибки после ввода и
// перехода к первому полю, создание и «Создать и собрать», правила model.ts.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'

import { ApiError, api } from '@/shared/api'
import {
  mockReadImage,
  mockValidateLibrary,
  resetMockLibrary,
} from '@/shared/api/mock/world'
import { librariesKey } from '@/shared/api/queries'
import { __resetDraftStorageForTests } from '@/shared/lib/draft-store'
import { useDraftExists } from '@/features/shell/use-draft-form'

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

function DraftProbe() {
  const exists = useDraftExists('image-new')
  return <span data-testid="draft-exists">{exists ? 'yes' : 'no'}</span>
}

function renderWizard(initialPath = '/images/new') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => <Outlet />,
  })
  const imagesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/images',
    validateSearch: (
      search: Record<string, unknown>,
    ): { image?: string; build?: string } => {
      const result: { image?: string; build?: string } = {}
      if (typeof search.image === 'string' && search.image !== '') {
        result.image = search.image
      }
      if (typeof search.build === 'string' && search.build !== '') {
        result.build = search.build
      }
      return result
    },
    component: () => null,
  })
  const imageNewRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/images/new',
    component: () => <ImageWizard />,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([imagesRoute, imageNewRoute]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  })
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
      <DraftProbe />
    </QueryClientProvider>,
  )
  return { ...view, router, client }
}

async function waitForLibraries(client: QueryClient) {
  await waitFor(() =>
    expect(client.getQueryState(librariesKey)?.status).toBe('success'),
  )
}

const idInput = () => screen.getByLabelText(/^Имя файла/)
const titleInput = () => screen.getByLabelText(/^Название/)
const versionInput = () => screen.getByLabelText(/^Версия/)
const agentSelect = () => screen.getByLabelText(/^Агент/)
const releaseSelect = () => screen.getByLabelText(/^Выпуск агента$/)
const providerInput = () => screen.getByLabelText(/^Провайдер по умолчанию$/)
const actionBar = () => screen.getByTestId('form-action-bar')
const createButton = () =>
  within(actionBar()).getByRole('button', { name: 'Создать' })
const createAndBuildButton = () =>
  within(actionBar()).getByRole('button', { name: 'Создать и собрать' })
const extraDetails = () =>
  screen.getByTestId('wizard-extra') as HTMLDetailsElement

async function openExtra(user: ReturnType<typeof userEvent.setup>) {
  const details = extraDetails()
  if (!details.open) {
    await user.click(within(details).getByText('Дополнительно — необязательно'))
  }
}

async function fillBasics(
  user: ReturnType<typeof userEvent.setup>,
  values: { id?: string; title?: string; version?: string } = {},
) {
  const id = values.id ?? 'wizard-demo'
  const title = values.title ?? 'Мастер'
  const version = values.version ?? '1.0.0'
  await user.type(idInput(), id)
  await user.type(titleInput(), title)
  await user.clear(versionInput())
  await user.type(versionInput(), version)
}

beforeEach(() => {
  __resetDraftStorageForTests()
  window.sessionStorage.clear()
  resetMockLibrary()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ImageWizard — поля и подсказки', () => {
  it('на открытом мастере ошибок нет; после ввода неверного имени — ошибка, счётчик в полосе и фокус по клику', async () => {
    const user = userEvent.setup()
    const { client } = renderWizard()
    await waitForLibraries(client)
    expect(
      await screen.findByRole('heading', { name: 'Мастер создания образа' }),
    ).toBeInTheDocument()

    expect(screen.queryByText('Имя файла не заполнено')).not.toBeInTheDocument()
    expect(screen.queryByText('Название не заполнено')).not.toBeInTheDocument()
    expect(
      screen.queryByText('Версия — три числа через точку: 1.2.3'),
    ).not.toBeInTheDocument()

    // Название заполнено, чтобы единственная ошибка была у имени
    await user.type(titleInput(), 'Проверочный образ')
    await user.type(idInput(), 'x')
    expect(
      screen.getByText('Имя: 2–41 символ, буквы, цифры и дефисы'),
    ).toBeInTheDocument()
    expect(createButton()).toBeDisabled()

    const errorButton = within(actionBar()).getByRole('button', {
      name: 'Ошибка: 1',
    })
    await user.click(errorButton)
    await waitFor(() => expect(idInput()).toHaveFocus())
  })

  it('на нетронутой форме полоса показывает «Обязательных полей: 2», а не счётчик ошибок', async () => {
    const { client } = renderWizard()
    await waitForLibraries(client)
    await screen.findByRole('heading', { name: 'Мастер создания образа' })

    expect(
      within(actionBar()).getByText('Обязательных полей: 2'),
    ).toBeInTheDocument()
    expect(
      within(actionBar()).queryByRole('button', { name: /Ошиб/ }),
    ).not.toBeInTheDocument()
    expect(createButton()).toBeDisabled()
  })

  it('сбой каталога — карточка ошибки с кнопкой «Повторить»', async () => {
    const user = userEvent.setup()
    const baseCatalog = await api.getCatalog()
    vi.spyOn(api, 'getCatalog')
      .mockRejectedValueOnce(
        new ApiError(503, {
          code: 'api.unavailable',
          params: {},
          technical: 'catalog request failed',
          details: [],
          hints: [],
          output: '',
        }),
      )
      .mockResolvedValueOnce(baseCatalog)
    const { client } = renderWizard()
    await waitForLibraries(client)
    await screen.findByRole('heading', { name: 'Мастер создания образа' })

    const title = await screen.findByText('Каталог инструментов не прочитан')
    const card = title.closest('[role="alert"]') as HTMLElement
    expect(card).not.toBeNull()
    const retries = within(card.parentElement as HTMLElement).getAllByRole(
      'button',
      { name: 'Повторить' },
    )
    expect(retries).toHaveLength(1)
    await user.click(retries[0] as HTMLElement)
    await waitFor(() => expect(agentSelect()).not.toBeDisabled())
  })

  it('показывает подсказки полей и проверяет версию после ввода', async () => {
    const user = userEvent.setup()
    const { client } = renderWizard()
    await waitForLibraries(client)
    await screen.findByRole('heading', { name: 'Мастер создания образа' })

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

    const version = versionInput()
    await user.clear(version)
    await user.type(version, 'beta')
    expect(
      screen.getByText('Версия — три числа через точку: 1.2.3'),
    ).toBeInTheDocument()
    expect(createButton()).toBeDisabled()
  })

  it('«Дополнительно» свёрнут и раскрывается; у обязательных полей «*», у необязательных — пометка', async () => {
    const user = userEvent.setup()
    const { client } = renderWizard()
    await waitForLibraries(client)
    await screen.findByRole('heading', { name: 'Мастер создания образа' })

    expect(extraDetails().open).toBe(false)
    // Обязательные поля: имя файла, название, версия, агент, порт сервера
    expect(screen.getAllByText('*')).toHaveLength(5)
    expect(screen.getAllByText(/^Необязательно\./)).toHaveLength(2)

    await openExtra(user)
    expect(extraDetails().open).toBe(true)
    expect(screen.getByText('Инструменты')).toBeInTheDocument()
    expect(screen.getByText('Сеть')).toBeInTheDocument()
    expect(screen.getByText('Тома')).toBeInTheDocument()
    expect(screen.getByText('Провайдер')).toBeInTheDocument()
    expect(screen.getByText('Сервер')).toBeInTheDocument()
  })
})

describe('ImageWizard — создание образа', () => {
  it('«Создать» в полосе действий создаёт документ и открывает редактор', async () => {
    const user = userEvent.setup()
    const { client, router } = renderWizard()
    await waitForLibraries(client)
    await fillBasics(user, {
      id: 'wizard-demo',
      title: 'Образ мастера',
      version: '1.2.3',
    })

    // Агент opencode: выпуск по умолчанию из каталога
    await waitFor(() => expect(releaseSelect()).toHaveValue('2.5.1'))
    await user.selectOptions(releaseSelect(), '2.5.0')

    await openExtra(user)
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

    await user.type(providerInput(), 'demo-cloud')
    await waitFor(() => expect(createButton()).toBeEnabled())
    await user.click(createButton())

    await waitFor(() => expect(router.state.location.pathname).toBe('/images'))
    expect(router.state.location.href).toContain('image=wizard-demo')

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

  it('«Создать и собрать» открывает редактор с предпроверкой сборки', async () => {
    const user = userEvent.setup()
    const { client, router } = renderWizard()
    await waitForLibraries(client)
    await fillBasics(user, { id: 'wizard-build', title: 'Сборка' })
    await waitFor(() => expect(createButton()).toBeEnabled())
    await user.click(createAndBuildButton())

    await waitFor(() => expect(router.state.location.pathname).toBe('/images'))
    expect(router.state.location.href).toContain('image=wizard-build')
    expect(router.state.location.search).toMatchObject({ build: '1' })
    expect(mockReadImage('wizard-build').document).toMatchObject({
      title: 'Сборка',
    })
  })

  it('shell: выпуск скрыт, документ без release', async () => {
    const user = userEvent.setup()
    const { client, router } = renderWizard()
    await waitForLibraries(client)
    await fillBasics(user, { id: 'wizard-shell', title: 'Только оболочка' })
    await waitFor(() => expect(releaseSelect()).toHaveValue('2.5.1'))
    await user.selectOptions(agentSelect(), 'shell')
    expect(screen.queryByLabelText(/^Выпуск агента$/)).not.toBeInTheDocument()

    await waitFor(() => expect(createButton()).toBeEnabled())
    await user.click(createButton())
    await waitFor(() => expect(router.state.location.pathname).toBe('/images'))
    const document = mockReadImage('wizard-shell')
      .document as unknown as ImageDocument
    expect(document.agent).toEqual({ kind: 'shell', release: null })
  })

  it('имя занято: ошибка у поля, мастер не закрывается', async () => {
    const user = userEvent.setup()
    const { client, router } = renderWizard()
    await waitForLibraries(client)
    await fillBasics(user, { id: 'dotnet10', title: 'Дубль' })
    await waitFor(() => expect(createButton()).toBeEnabled())
    await user.click(createButton())

    expect(
      await screen.findByText('Образ dotnet10 уже есть'),
    ).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/images/new')
    expect(idInput()).toHaveValue('dotnet10')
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

describe('ImageWizard — черновик', () => {
  it('правки переживают перемонтирование, «Дополнительно» раскрывается само, после создания черновика нет', async () => {
    const user = userEvent.setup()
    const first = renderWizard()
    await waitForLibraries(first.client)
    expect(await screen.findByTestId('draft-exists')).toHaveTextContent('no')

    await user.type(titleInput(), 'Черновик мастера')
    await openExtra(user)
    await user.type(providerInput(), 'demo-provider')
    await waitFor(() =>
      expect(screen.getByTestId('draft-exists')).toHaveTextContent('yes'),
    )
    first.unmount()

    const second = renderWizard()
    await waitForLibraries(second.client)
    await waitFor(() => expect(titleInput()).toHaveValue('Черновик мастера'))
    await waitFor(() => expect(extraDetails().open).toBe(true))
    expect(providerInput()).toHaveValue('demo-provider')

    await user.type(idInput(), 'wizard-draft')
    await waitFor(() => expect(createButton()).toBeEnabled())
    await user.click(createButton())
    await waitFor(() =>
      expect(second.router.state.location.pathname).toBe('/images'),
    )
    await waitFor(() =>
      expect(screen.getByTestId('draft-exists')).toHaveTextContent('no'),
    )
    expect(mockReadImage('wizard-draft').document).toMatchObject({
      title: 'Черновик мастера',
      provider: 'demo-provider',
    })
  })
})

describe('ImageWizard — ошибки проверки ядра', () => {
  it('ошибки проверки показываются у полей, мастер остаётся открыт', async () => {
    const user = userEvent.setup()
    const { client, router } = renderWizard()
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
    await waitForLibraries(client)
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
    expect(router.state.location.pathname).toBe('/images/new')
    expect(
      screen.getByRole('heading', { name: 'Мастер создания образа' }),
    ).toBeInTheDocument()
    // Правка снимает ошибку сервера, введённое не теряется
    await user.type(titleInput(), '!')
    expect(
      screen.queryByText('Не заполнено поле title'),
    ).not.toBeInTheDocument()
  })
})
