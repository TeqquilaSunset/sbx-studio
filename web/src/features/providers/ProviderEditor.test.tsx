// Тесты редактора провайдера: правило уровня один раз и свёрнутые уровни
// применения, ошибки после ввода и попытки сохранить, полоса действий с
// черновиком; все поля 5.2.3, проверка обязательных полей и лимитов,
// таблица моделей (добавление, перестановка, удаление), сохранение нового
// и существующего документа с baseHash, предупреждения проверки библиотеки
// и карточка ошибки валидации.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { createAppRouter } from '@/app/router'
import { ApiError, api } from '@/shared/api'
import type { CertificateView, DocumentEnvelope } from '@/shared/api/contracts'
import { __resetDraftStorageForTests } from '@/shared/lib/draft-store'

const RULE =
  'Поля провайдера относятся к образу: изменения действуют после сохранения и пересборки образа, в котором провайдер указан.'

// Доступные имена обязательных полей: пометка * скрыта от диктора, слово
// «обязательно» добавлено в подпись для диктора
const NAME_LABEL = /^Имя провайдера(?:обязательно)?$/
const TITLE_LABEL = /^Название(?:обязательно)?$/
const ENDPOINT_LABEL = /^Адрес(?:обязательно)?$/

const CERT: CertificateView = {
  name: 'demo-ca',
  chain: [],
  firstNotBefore: '2026-12-15T00:00:00.000Z',
  lastNotAfter: '2126-12-15T00:00:00.000Z',
  daysLeft: 36500,
  expiresSoon: false,
  expired: false,
  usedBy: { images: [], providers: [] },
  problem: null,
}

const GROUPS = [
  {
    id: 'demo-cloud',
    title: 'Демо-облако',
    hash: 'g1',
    modifiedAt: '2026-12-16T10:00:00.000Z',
  },
  {
    id: 'opencode',
    title: 'OpenCode',
    hash: 'g2',
    modifiedAt: '2026-12-16T10:00:00.000Z',
  },
]

function providerDocument(): Record<string, unknown> {
  return {
    schema: 1,
    title: 'Corp Cloud',
    endpoint: 'https://ai.corp.example/v1',
    local: false,
    auth: {
      secret: { host: 'ai.corp.example', env: 'CORP_API_KEY' },
      header: 'X-Api-Key',
    },
    network: { groups: ['opencode'], hostServices: ['localhost:1234'] },
    certificates: ['demo-ca'],
    models: [
      { id: 'corp-model', title: 'Corp Model', context: 8192, output: 2048 },
      { id: 'corp-fast', title: null, context: null, output: null },
    ],
    defaultModel: 'corp-model',
    agent: { opencode: { name: 'Corp', npm: '@corp/sdk' } },
  }
}

function renderEditor(path: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: [path] }),
  )
  render(<RouterProvider router={router} />)
  return { client, router }
}

function mockLookups() {
  vi.spyOn(api, 'listLibraries').mockResolvedValue([
    {
      id: 'lib-main',
      name: 'Основная',
      path: 'C:/Users/demo/library',
      isCurrent: true,
    },
  ])
  vi.spyOn(api, 'listNetworkGroups').mockResolvedValue(GROUPS)
  vi.spyOn(api, 'listCertificates').mockResolvedValue([CERT])
  vi.spyOn(api, 'listProviders').mockResolvedValue([])
}

function nameInput(): HTMLElement {
  return screen.getByRole('textbox', { name: NAME_LABEL })
}

function titleInput(): HTMLElement {
  return screen.getByRole('textbox', { name: TITLE_LABEL })
}

function endpointInput(): HTMLElement {
  return screen.getByRole('textbox', { name: ENDPOINT_LABEL })
}

function actionBar(): HTMLElement {
  return screen.getByRole('region', { name: 'Действия формы' })
}

function saveButton(): HTMLElement {
  return within(actionBar()).getByRole('button', { name: 'Сохранить' })
}

beforeEach(() => {
  __resetDraftStorageForTests()
  window.sessionStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ProviderEditor — создание', () => {
  it('печатает правило уровня один раз, без оговорки в подсказках; уровни применения свёрнуты и раскрываются', async () => {
    const user = userEvent.setup()
    mockLookups()
    renderEditor('/environment/providers/new')
    expect(
      await screen.findByRole('heading', { name: 'Новый провайдер' }),
    ).toBeInTheDocument()
    expect(screen.getByText('providers/<имя>.yaml')).toBeInTheDocument()

    const rule = screen.getByText(RULE)
    expect(screen.getAllByText(RULE)).toHaveLength(1)
    // Правило стоит над формой
    const form = screen
      .getByRole('button', { name: 'Добавить модель' })
      .closest('form')
    expect(form).not.toBeNull()
    expect(
      rule.compareDocumentPosition(form as HTMLElement) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    // Оговорки уровня в подсказках полей больше нет
    expect(screen.queryByText(/Уровень: образ/)).not.toBeInTheDocument()

    const levels = screen.getByTestId('provider-levels')
    expect(levels.tagName).toBe('DETAILS')
    expect(levels).not.toHaveAttribute('open')
    const summary = screen.getByText(
      'Уровни применения: образ → песочница → сеанс',
    )
    expect(levels).toContainElement(summary)
    await user.click(summary)
    expect(levels).toHaveAttribute('open')
    expect(
      screen.getByText('Где действует изменение описания провайдера.'),
    ).toBeInTheDocument()
    expect(screen.getByText('Образ')).toBeInTheDocument()
    expect(screen.getByText('Песочница')).toBeInTheDocument()
    expect(screen.getByText('Сеанс')).toBeInTheDocument()
  })

  it('службы хоста: пустое состояние содержит суть описания и не дублирует подсказку', async () => {
    mockLookups()
    renderEditor('/environment/providers/new')
    await screen.findByRole('heading', { name: 'Новый провайдер' })

    const empty = screen.getByText(/Службы хоста не заданы/)
    expect(empty).toHaveTextContent(
      'Укажите порты служб на этой машине, к которым подключается песочница.',
    )
    expect(
      screen.queryByText(
        'Порты служб на этой машине, к которым подключается песочница.',
      ),
    ).not.toBeInTheDocument()
  })

  it('на только что открытой форме нет ошибок; «Сохранить» выключена без изменений и включается после ввода', async () => {
    const user = userEvent.setup()
    mockLookups()
    renderEditor('/environment/providers/new')
    await screen.findByRole('heading', { name: 'Новый провайдер' })

    expect(
      screen.getByRole('link', { name: 'К списку провайдеров' }),
    ).toHaveAttribute('href', '/environment/providers')
    expect(saveButton()).toBeDisabled()
    expect(screen.queryByText('Укажите имя провайдера')).toBeNull()
    expect(screen.queryByText('Укажите название')).toBeNull()
    expect(screen.queryByText('Укажите адрес API')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()

    await user.type(nameInput(), 'e2e-provider')
    expect(saveButton()).toBeEnabled()
  })

  it('после попытки сохранить с пустыми обязательными полями показывает ошибки и не отправляет', async () => {
    const user = userEvent.setup()
    mockLookups()
    const save = vi.spyOn(api, 'saveProvider').mockResolvedValue({
      document: providerDocument(),
      hash: 'h-new',
      modifiedAt: '2026-12-16T10:00:00.000Z',
    })
    renderEditor('/environment/providers/new')
    await screen.findByRole('heading', { name: 'Новый провайдер' })

    await user.type(nameInput(), 'e2e-provider')
    expect(saveButton()).toBeEnabled()
    await user.click(saveButton())

    expect(save).not.toHaveBeenCalled()
    expect(await screen.findByText('Укажите название')).toBeInTheDocument()
    expect(screen.getByText('Укажите адрес API')).toBeInTheDocument()
    expect(
      within(actionBar()).getByRole('button', { name: 'Ошибки: 2' }),
    ).toBeInTheDocument()
    expect(saveButton()).toBeDisabled()
  })

  it('ошибка после ввода: пустой идентификатор модели — у поля и «Ошибка: 1» в полосе, клик ведёт к полю', async () => {
    const user = userEvent.setup()
    mockLookups()
    renderEditor('/environment/providers/new')
    await screen.findByRole('heading', { name: 'Новый провайдер' })

    await user.type(nameInput(), 'e2e-provider')
    await user.type(titleInput(), 'E2E')
    await user.type(endpointInput(), 'https://api.e2e.test/v1')
    await user.click(screen.getByRole('button', { name: 'Добавить модель' }))
    const idInput = screen.getByLabelText('Идентификатор модели, строка 1')
    // Касание поля без ввода — ошибка появляется после ухода из поля
    expect(screen.queryByText('Укажите идентификатор модели')).toBeNull()
    await user.click(idInput)
    await user.tab()

    expect(
      await screen.findByText('Укажите идентификатор модели'),
    ).toBeInTheDocument()
    const errorButton = within(actionBar()).getByRole('button', {
      name: 'Ошибка: 1',
    })
    expect(saveButton()).toBeDisabled()
    await user.click(errorButton)
    expect(idInput).toHaveFocus()
  })

  it('собирает все поля в документ 5.2.3 и сохраняет нового провайдера', async () => {
    const user = userEvent.setup()
    mockLookups()
    const save = vi.spyOn(api, 'saveProvider').mockResolvedValue({
      document: {
        ...providerDocument(),
        title: 'E2E Provider',
        endpoint: 'https://api.e2e.test/v1',
      },
      hash: 'h-new',
      modifiedAt: '2026-12-16T10:00:00.000Z',
    })
    const { router } = renderEditor('/environment/providers/new')

    expect(
      await screen.findByRole('heading', { name: 'Новый провайдер' }),
    ).toBeInTheDocument()
    expect(saveButton()).toBeDisabled()

    await user.type(nameInput(), 'Bad_Name')
    expect(
      screen.getByText(/Имя не подходит: нужно 2–41 символ/),
    ).toBeInTheDocument()
    expect(saveButton()).toBeDisabled()
    await user.clear(nameInput())
    await user.type(nameInput(), 'e2e-provider')

    await user.type(titleInput(), 'E2E Provider')
    await user.type(endpointInput(), 'https://api.e2e.test/v1')
    await user.click(
      screen.getByRole('switch', { name: 'Служба на этой машине' }),
    )
    await user.type(screen.getByLabelText('Домен ключа'), 'api.e2e.test')
    await user.type(screen.getByLabelText('Имя переменной'), 'E2E_API_KEY')
    await user.type(screen.getByLabelText('Заголовок'), 'X-Api-Key')

    await user.click(screen.getByRole('checkbox', { name: /demo-cloud/ }))
    await user.click(
      screen.getByRole('button', { name: 'Добавить службу хоста' }),
    )
    await user.type(
      screen.getByLabelText('Служба хоста, строка 1'),
      'localhost:11434',
    )
    await user.click(screen.getByRole('checkbox', { name: 'demo-ca' }))

    await user.click(screen.getByRole('button', { name: 'Добавить модель' }))
    await user.type(
      screen.getByLabelText('Идентификатор модели, строка 1'),
      'model-a',
    )
    await user.type(
      screen.getByLabelText('Название модели, строка 1'),
      'Model A',
    )
    await user.type(screen.getByLabelText('Контекст модели, строка 1'), '8192')
    await user.type(screen.getByLabelText('Выход модели, строка 1'), '2048')
    await user.selectOptions(
      screen.getByLabelText('Модель по умолчанию'),
      'model-a',
    )
    await user.type(screen.getByLabelText('Название для агента'), 'E2E')
    await user.type(screen.getByLabelText('Пакет SDK (npm)'), '@e2e/provider')

    expect(saveButton()).toBeEnabled()
    await user.click(saveButton())

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    expect(save.mock.calls[0]).toEqual([
      'e2e-provider',
      {
        schema: 1,
        title: 'E2E Provider',
        endpoint: 'https://api.e2e.test/v1',
        local: true,
        auth: {
          secret: { host: 'api.e2e.test', env: 'E2E_API_KEY' },
          header: 'X-Api-Key',
        },
        network: {
          groups: ['demo-cloud'],
          hostServices: ['localhost:11434'],
        },
        certificates: ['demo-ca'],
        models: [
          {
            id: 'model-a',
            title: 'Model A',
            context: 8192,
            output: 2048,
          },
        ],
        defaultModel: 'model-a',
        agent: {
          opencode: { name: 'E2E', npm: '@e2e/provider' },
        },
      },
      undefined,
    ])
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/environment/providers'),
    )
  })

  it('проверяет дубликаты моделей, лимиты и перестановку, удаление', async () => {
    const user = userEvent.setup()
    mockLookups()
    renderEditor('/environment/providers/new')
    await screen.findByRole('heading', { name: 'Новый провайдер' })

    await user.type(nameInput(), 'models-test')
    await user.type(titleInput(), 'Models')
    await user.type(endpointInput(), 'http://localhost:8000/v1')

    await user.click(screen.getByRole('button', { name: 'Добавить модель' }))
    await user.click(screen.getByRole('button', { name: 'Добавить модель' }))
    await user.type(
      screen.getByLabelText('Идентификатор модели, строка 1'),
      'dup',
    )
    await user.type(
      screen.getByLabelText('Идентификатор модели, строка 2'),
      'dup',
    )
    await user.type(screen.getByLabelText('Контекст модели, строка 1'), '-5')
    await user.type(screen.getByLabelText('Выход модели, строка 2'), 'abc')

    expect(
      screen.getAllByText(/Модель «dup» уже есть в списке/).length,
    ).toBeGreaterThan(0)
    expect(
      screen.getByText(/Контекст — целое число больше нуля/),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Выход — целое число больше нуля/),
    ).toBeInTheDocument()
    expect(saveButton()).toBeDisabled()

    await user.type(
      screen.getByLabelText('Идентификатор модели, строка 2'),
      '-two',
    )
    expect(
      screen.queryByText(/Модель «dup» уже есть в списке/),
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Поднять модель 2' }))
    expect(screen.getByLabelText('Идентификатор модели, строка 1')).toHaveValue(
      'dup-two',
    )
    await user.click(screen.getByRole('button', { name: 'Удалить модель 1' }))
    expect(screen.getByLabelText('Идентификатор модели, строка 1')).toHaveValue(
      'dup',
    )
    expect(
      screen.queryByLabelText('Идентификатор модели, строка 2'),
    ).not.toBeInTheDocument()
  })
})

describe('ProviderEditor — правка', () => {
  it('загружает документ, сохраняет с baseHash и показывает «Сохранено» в полосе и предупреждения', async () => {
    const user = userEvent.setup()
    mockLookups()
    const envelope: DocumentEnvelope = {
      document: providerDocument(),
      hash: 'h1',
      modifiedAt: '2026-12-16T10:00:00.000Z',
    }
    vi.spyOn(api, 'readProvider').mockResolvedValue(envelope)
    const savedDoc = { ...providerDocument(), title: 'Corp Cloud 2' }
    const save = vi.spyOn(api, 'saveProvider').mockResolvedValue({
      document: savedDoc,
      hash: 'h2',
      modifiedAt: '2026-12-16T10:05:00.000Z',
      warnings: [
        {
          code: 'provider.default_model_unknown',
          params: { value: 'ghost' },
        },
      ],
    })
    renderEditor('/environment/providers/corp')

    expect(
      await screen.findByRole('heading', {
        name: 'Провайдер: Corp Cloud',
      }),
    ).toBeInTheDocument()
    expect(screen.getByText('providers/corp.yaml')).toBeInTheDocument()
    expect(nameInput()).toHaveValue('corp')
    expect(nameInput()).toBeDisabled()
    expect(titleInput()).toHaveValue('Corp Cloud')
    expect(endpointInput()).toHaveValue('https://ai.corp.example/v1')
    expect(screen.getByLabelText('Домен ключа')).toHaveValue('ai.corp.example')
    expect(screen.getByLabelText('Имя переменной')).toHaveValue('CORP_API_KEY')
    expect(screen.getByLabelText('Служба хоста, строка 1')).toHaveValue(
      'localhost:1234',
    )
    expect(
      await screen.findByRole('checkbox', { name: /demo-cloud/ }),
    ).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: /opencode/ })).toBeChecked()
    expect(
      await screen.findByRole('checkbox', { name: 'demo-ca' }),
    ).toBeChecked()
    expect(screen.getByLabelText('Идентификатор модели, строка 1')).toHaveValue(
      'corp-model',
    )
    expect(screen.getByLabelText('Идентификатор модели, строка 2')).toHaveValue(
      'corp-fast',
    )
    expect(screen.getByLabelText('Модель по умолчанию')).toHaveValue(
      'corp-model',
    )
    expect(screen.getByLabelText('Название для агента')).toHaveValue('Corp')
    expect(screen.getByLabelText('Пакет SDK (npm)')).toHaveValue('@corp/sdk')
    expect(saveButton()).toBeDisabled()

    await user.clear(titleInput())
    await user.type(titleInput(), 'Corp Cloud 2')
    expect(saveButton()).toBeEnabled()
    await user.click(saveButton())

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    const [name, document, baseHash] = save.mock.calls[0] ?? []
    expect(name).toBe('corp')
    expect(baseHash).toBe('h1')
    expect((document as { title: string }).title).toBe('Corp Cloud 2')
    expect(await screen.findByText('Провайдер сохранён')).toBeInTheDocument()
    expect(within(actionBar()).getByText('Сохранено')).toBeInTheDocument()
    expect(saveButton()).toBeDisabled()
    expect(
      await screen.findByText(/Модель по умолчанию «ghost» отсутствует/),
    ).toBeInTheDocument()
  })

  it('ошибка валидации ядра показывается карточкой и у поля', async () => {
    const user = userEvent.setup()
    mockLookups()
    vi.spyOn(api, 'readProvider').mockResolvedValue({
      document: providerDocument(),
      hash: 'h1',
      modifiedAt: '2026-12-16T10:00:00.000Z',
    })
    vi.spyOn(api, 'saveProvider').mockRejectedValue(
      new ApiError(400, {
        code: 'library.validation_failed',
        params: { file: 'providers/corp.yaml' },
        technical: 'validation failed',
        details: [
          {
            file: 'providers/corp.yaml',
            key: 'title',
            code: 'schema.field_required',
            params: { key: 'title' },
          },
        ],
        hints: [],
        output: '',
      }),
    )
    renderEditor('/environment/providers/corp')
    await screen.findByRole('heading', { name: 'Провайдер: Corp Cloud' })

    await user.clear(titleInput())
    await user.type(titleInput(), 'Corp Cloud 2')
    await user.click(saveButton())

    expect(
      await screen.findByText('Не удалось сохранить провайдера'),
    ).toBeInTheDocument()
    expect(
      screen.getAllByText('Не заполнено поле title').length,
    ).toBeGreaterThan(0)
    const card = screen
      .getByText('Не удалось сохранить провайдера')
      .closest('section')
    expect(card).not.toBeNull()
    expect(within(card as HTMLElement).getByText(/title/)).toBeInTheDocument()
    expect(
      within(actionBar()).getByRole('button', { name: 'Ошибка: 1' }),
    ).toBeInTheDocument()
  })

  it('library.file_changed для провайдера советует перечитать провайдера', async () => {
    const user = userEvent.setup()
    mockLookups()
    vi.spyOn(api, 'readProvider').mockResolvedValue({
      document: providerDocument(),
      hash: 'h1',
      modifiedAt: '2026-12-16T10:00:00.000Z',
    })
    vi.spyOn(api, 'saveProvider').mockRejectedValue(
      new ApiError(409, {
        code: 'library.file_changed',
        params: { file: 'providers/corp.yaml' },
        technical: 'file changed outside the app',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderEditor('/environment/providers/corp')
    await screen.findByRole('heading', { name: 'Провайдер: Corp Cloud' })

    await user.clear(titleInput())
    await user.type(titleInput(), 'Corp Cloud 2')
    await user.click(saveButton())

    expect(
      await screen.findByText(
        'Файл providers/corp.yaml изменён вне приложения — перечитайте провайдера и повторите',
      ),
    ).toBeInTheDocument()
  })

  it('неизвестный провайдер — пустое состояние с возвратом к списку', async () => {
    mockLookups()
    vi.spyOn(api, 'readProvider').mockRejectedValue(
      new ApiError(404, {
        code: 'provider.not_found',
        params: { value: 'ghost' },
        technical: 'not found',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderEditor('/environment/providers/ghost')
    expect(
      await screen.findByText('Провайдер не найден', undefined, {
        timeout: 4000,
      }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'К списку провайдеров' }),
    ).toHaveAttribute('href', '/environment/providers')
  })

  it('загрузка моделей с сервера добавляет выбранные, записи не затираются', async () => {
    const user = userEvent.setup()
    mockLookups()
    vi.spyOn(api, 'readProvider').mockResolvedValue({
      document: providerDocument(),
      hash: 'h1',
      modifiedAt: '2026-12-16T10:00:00.000Z',
    })
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([
      {
        name: 'probe',
        id: 'sbx-probe',
        agent: 'opencode',
        status: 'running',
        lastUsedAt: '2026-12-16T10:00:00.000Z',
        mounts: [],
        workspaces: [],
        createdAt: '2026-12-16T10:00:00.000Z',
        detached: true,
        cpus: null,
        memory: null,
        memoryMib: null,
      },
    ])
    const fetchModels = vi.spyOn(api, 'fetchModels').mockResolvedValue({
      models: [
        { id: 'corp-model', ownedBy: null },
        { id: 'corp-new', ownedBy: 'corp' },
      ],
      existing: ['corp-model'],
      format: 'openai',
      endpoint: 'https://ai.corp.example/v1',
    })
    renderEditor('/environment/providers/corp')
    await screen.findByRole('heading', { name: 'Провайдер: Corp Cloud' })

    await user.click(
      screen.getByRole('button', { name: 'Загрузить модели с сервера' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Загрузка моделей: corp',
    })
    await user.click(within(dialog).getByRole('button', { name: 'Загрузить' }))
    await waitFor(() =>
      expect(fetchModels).toHaveBeenCalledWith('corp', 'probe'),
    )

    // Записанная у провайдера модель помечена и не выбирается
    const recorded = await within(dialog).findByRole('checkbox', {
      name: 'corp-model — уже записан',
    })
    expect(recorded).toBeDisabled()
    expect(recorded).toBeChecked()
    // Новая выбирается и попадает в таблицу третьей строкой
    const offered = within(dialog).getByRole('checkbox', { name: 'corp-new' })
    expect(offered).toBeEnabled()
    expect(offered).not.toBeChecked()
    await user.click(offered)
    await user.click(
      within(dialog).getByRole('button', { name: 'Добавить выбранные' }),
    )

    expect(
      screen.queryByRole('dialog', { name: 'Загрузка моделей: corp' }),
    ).not.toBeInTheDocument()
    expect(screen.getByLabelText('Идентификатор модели, строка 1')).toHaveValue(
      'corp-model',
    )
    expect(screen.getByLabelText('Идентификатор модели, строка 2')).toHaveValue(
      'corp-fast',
    )
    expect(screen.getByLabelText('Идентификатор модели, строка 3')).toHaveValue(
      'corp-new',
    )
    expect(screen.queryByLabelText('Идентификатор модели, строка 4')).toBeNull()
  })

  it('ошибка загрузки моделей показывается карточкой в диалоге', async () => {
    const user = userEvent.setup()
    mockLookups()
    vi.spyOn(api, 'readProvider').mockResolvedValue({
      document: providerDocument(),
      hash: 'h1',
      modifiedAt: '2026-12-16T10:00:00.000Z',
    })
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([
      {
        name: 'probe',
        id: 'sbx-probe',
        agent: 'opencode',
        status: 'running',
        lastUsedAt: '2026-12-16T10:00:00.000Z',
        mounts: [],
        workspaces: [],
        createdAt: '2026-12-16T10:00:00.000Z',
        detached: true,
        cpus: null,
        memory: null,
        memoryMib: null,
      },
    ])
    vi.spyOn(api, 'fetchModels').mockRejectedValue(
      new ApiError(409, {
        code: 'models.no_curl',
        params: { sandbox: 'probe' },
        technical: 'no curl',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderEditor('/environment/providers/corp')
    await screen.findByRole('heading', { name: 'Провайдер: Corp Cloud' })

    await user.click(
      screen.getByRole('button', { name: 'Загрузить модели с сервера' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Загрузка моделей: corp',
    })
    await user.click(within(dialog).getByRole('button', { name: 'Загрузить' }))
    expect(
      await within(dialog).findByText('Не удалось загрузить список моделей'),
    ).toBeInTheDocument()
    expect(
      await within(dialog).findByText(
        'В песочнице «probe» нет curl — список моделей прочитать не удалось.',
      ),
    ).toBeInTheDocument()
    // Таблица моделей не изменилась
    expect(screen.getByLabelText('Идентификатор модели, строка 1')).toHaveValue(
      'corp-model',
    )
    expect(screen.queryByLabelText('Идентификатор модели, строка 3')).toBeNull()
  })

  it('черновик: введённое название остаётся при возврате к созданию', async () => {
    const user = userEvent.setup()
    mockLookups()
    const { router } = renderEditor('/environment/providers/new')
    await screen.findByRole('heading', { name: 'Новый провайдер' })

    await user.type(titleInput(), 'Черновик')
    await user.click(screen.getByRole('link', { name: 'К списку провайдеров' }))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/environment/providers'),
    )
    await user.click(
      await screen.findByRole('link', { name: 'Создать провайдера' }),
    )
    await screen.findByRole('heading', { name: 'Новый провайдер' })
    expect(titleInput()).toHaveValue('Черновик')
  })
})
