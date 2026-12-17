// Тесты мастера создания песочницы (SC-07, T-2.5.3, T-2.5.4, FR-SBX-02…04,
// FR-GEN-08): проверка имени по всем причинам и занятость, подсказки,
// предупреждения о сетевой и облачной папках с продолжением, браузер
// каталогов на текущей папке, сборка тела запроса (NO_PROXY не добавляется),
// переход в карточку по завершении операции и карточка ошибки операции.

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { api } from '@/shared/api'
import type {
  BrowseResult,
  ErrorBody,
  Operation,
  SandboxSummary,
  SystemStatus,
  TemplateView,
} from '@/shared/api/contracts'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

import { SandboxWizard } from './SandboxWizard'

const REF_DOTNET = 'docker.io/library/dotnet10:1.0.0'

function status(overrides: Partial<SystemStatus> = {}): SystemStatus {
  return {
    version: '0.1.0',
    demo: false,
    pid: 1,
    port: 52341,
    startedAt: '2026-12-16T10:00:00.000Z',
    sbx: {
      clientVersion: 'v0.56.0',
      serverVersion: 'v0.56.0',
      daemonState: 'running',
    },
    warning: null,
    devOrigin: null,
    ...overrides,
  }
}

function summary(overrides: Partial<SandboxSummary> = {}): SandboxSummary {
  return {
    name: 'taken',
    id: 'sbx-1',
    agent: 'shell',
    status: 'stopped',
    lastUsedAt: '2026-12-13T20:29:06Z',
    mounts: [],
    workspaces: [],
    createdAt: '2026-12-13T14:57:23Z',
    detached: true,
    cpus: null,
    memory: null,
    memoryMib: null,
    ...overrides,
  }
}

const TEMPLATE: TemplateView = {
  reference: REF_DOTNET,
  repository: 'docker.io/library/dotnet10',
  tag: '1.0.0',
  digest: 'sha256:0b8e',
  size: 100,
  flavor: null,
  createdAt: '2026-12-16T09:00:00Z',
  images: ['dotnet10'],
  sandboxes: ['dotnet10'],
}

function operation(id: string, overrides: Partial<Operation> = {}): Operation {
  return {
    id,
    type: 'sandbox.create',
    status: 'succeeded',
    title: { code: 'op.sandbox.create', params: { name: 'demo' } },
    object: 'demo',
    queueClass: null,
    createdAt: '2026-12-16T10:00:00.000Z',
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt: '2026-12-16T10:00:01.000Z',
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
    ...overrides,
  }
}

function errorBody(overrides: Partial<ErrorBody>): ErrorBody {
  return {
    code: 'sandbox.folder_not_found',
    params: {},
    technical: 'failed',
    details: [],
    hints: [],
    output: '',
    ...overrides,
  }
}

function renderWizard() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <SandboxWizard />
      </QueryClientProvider>
    ),
  })
  const routes = [
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/sandboxes',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/sandboxes/$name',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/operations/$id',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/settings',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/images',
      validateSearch: (search: Record<string, unknown>): { image?: string } =>
        typeof search['image'] === 'string' ? { image: search['image'] } : {},
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/onboarding',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/login',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/diagnostics',
      component: () => null,
    }),
  ]
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return { client, router }
}

function mockBase(
  options: { demo?: boolean; sandboxes?: SandboxSummary[] } = {},
) {
  vi.spyOn(api, 'systemStatus').mockResolvedValue(
    status({ demo: options.demo ?? false }),
  )
  vi.spyOn(api, 'listSandboxes').mockResolvedValue(options.sandboxes ?? [])
  vi.spyOn(api, 'listTemplates').mockResolvedValue([TEMPLATE])
  return {
    create: vi
      .spyOn(api, 'createSandbox')
      .mockResolvedValue(operation('op-create')),
  }
}

const createButton = () => screen.getByRole('button', { name: /^Создать$/ })

beforeEach(() => {
  resetMockSettings()
})

afterEach(async () => {
  vi.restoreAllMocks()
  resetMockSettings()
  await i18n.changeLanguage('ru')
})

describe('SandboxWizard — поля, подсказки и проверка имени', () => {
  it('проверяет все причины имени и занятость по списку', async () => {
    const user = userEvent.setup()
    mockBase({ sandboxes: [summary({ name: 'taken' })] })
    renderWizard()

    const input = await screen.findByLabelText('Имя песочницы')
    await user.type(input, 'x')
    expect(
      await screen.findByText('Имя должно быть от 2 до 63 символов'),
    ).toBeInTheDocument()
    await user.clear(input)
    await user.type(input, 'bad name')
    expect(
      await screen.findByText(
        'В имени допустимы только ASCII-буквы, цифры, дефисы и точки',
      ),
    ).toBeInTheDocument()
    await user.clear(input)
    await user.type(input, '-bad')
    expect(
      await screen.findByText(
        'Каждая часть между точками должна начинаться и кончаться буквой или цифрой',
      ),
    ).toBeInTheDocument()
    await user.clear(input)
    await user.type(input, 'default')
    expect(
      await screen.findByText(
        'Имя зарезервировано (default или имя устройства Windows)',
      ),
    ).toBeInTheDocument()
    await user.clear(input)
    await user.type(input, 'con')
    expect(
      await screen.findByText(
        'Имя зарезервировано (default или имя устройства Windows)',
      ),
    ).toBeInTheDocument()
    await user.clear(input)
    await user.type(input, 'taken')
    expect(
      await screen.findByText('Песочница «taken» уже есть'),
    ).toBeInTheDocument()
  })

  it('показывает подсказки у полей и выключенный образ без шаблона', async () => {
    mockBase()
    renderWizard()
    await screen.findByLabelText('Имя песочницы')

    for (const hint of [
      /Шаблон из хранилища sbx/,
      /2–63 символа/,
      /Агент начнёт работу в этой папке/,
      /Двоичные единицы: например 512m или 8g/,
      /Прокси и NO_PROXY ядро добавляет само/,
      /shell — только оболочка без сервера агента/,
      /В версии 0.1 провайдер не выбирается/,
      /В версии 0.1 мастер только создаёт песочницу/,
    ]) {
      expect(screen.getByText(hint)).toBeInTheDocument()
    }

    await waitFor(() => {
      expect(
        screen.getAllByRole('option', { name: /Сначала соберите образ/ })
          .length,
      ).toBeGreaterThan(0)
    })
    expect(
      screen.getByRole('option', { name: new RegExp('dotnet10') }),
    ).toBeInTheDocument()
  })

  it('в демо-режиме кнопка создания выключена с пояснением', async () => {
    mockBase({ demo: true })
    renderWizard()
    expect(
      await screen.findByText(/Демо-режим: создание песочницы недоступно/),
    ).toBeInTheDocument()
    expect(createButton()).toBeDisabled()
  })
})

describe('SandboxWizard — папки и предупреждения FR-SBX-04', () => {
  it.each([
    ['\\\\server\\share', /Сетевая папка/, /находится на сетевом диске/],
    [
      'C:/Users/me/OneDrive/proj',
      /Папка в облачной синхронизации/,
      /синхронизируется с облаком/,
    ],
  ])(
    'предупреждает о папке %s и позволяет продолжить',
    async (path, title, text) => {
      const user = userEvent.setup()
      const { create } = mockBase()
      renderWizard()
      await screen.findByLabelText('Имя песочницы')
      await user.type(screen.getByLabelText('Имя песочницы'), 'demo')
      await user.type(screen.getByLabelText('Основная папка'), path)

      expect(await screen.findByText(title)).toBeInTheDocument()
      expect(screen.getByText(text)).toBeInTheDocument()
      expect(createButton()).toBeDisabled()

      await user.click(screen.getByRole('button', { name: 'Продолжить' }))
      await waitFor(() => {
        expect(screen.queryByText(title)).not.toBeInTheDocument()
      })
      expect(createButton()).toBeEnabled()
      await user.click(createButton())
      await waitFor(() =>
        expect(create).toHaveBeenCalledWith(
          expect.objectContaining({ name: 'demo', workspaces: [path] }),
        ),
      )
    },
  )

  it('браузер каталогов открывается на текущей папке и возвращает выбор', async () => {
    const user = userEvent.setup()
    mockBase()
    const browse = vi
      .spyOn(api, 'browseDirectories')
      .mockImplementation(async (path?: string): Promise<BrowseResult> => {
        if (path === 'C:/work/proj') {
          return {
            path,
            parent: 'C:/work',
            entries: [
              {
                name: 'other',
                path: 'C:/work/other',
                kind: 'folder',
                hasManifest: false,
              },
            ],
          }
        }
        return { path: path ?? null, parent: 'C:/work', entries: [] }
      })
    renderWizard()
    const primary = await screen.findByLabelText('Основная папка')
    await user.type(primary, 'C:/work/proj')
    await user.click(screen.getByRole('button', { name: 'Выбрать…' }))

    await waitFor(() => expect(browse).toHaveBeenCalledWith('C:/work/proj'))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'other' }))
    await waitFor(() => expect(browse).toHaveBeenCalledWith('C:/work/other'))
    await user.click(screen.getByRole('button', { name: 'Выбрать эту папку' }))
    await waitFor(() => expect(primary).toHaveValue('C:/work/other'))
  })
})

describe('SandboxWizard — тело запроса и операция', () => {
  it('собирает тело запроса правильно и переходит в карточку', async () => {
    const user = userEvent.setup()
    const { create } = mockBase()
    const { router } = renderWizard()
    await screen.findByLabelText('Имя песочницы')
    await waitFor(() =>
      expect(screen.getByLabelText('Шаблон')).toHaveValue(REF_DOTNET),
    )

    await user.type(screen.getByLabelText('Имя песочницы'), 'demo')
    await user.type(screen.getByLabelText('Основная папка'), 'C:/work/proj')

    await user.click(screen.getByRole('button', { name: 'Добавить папку' }))
    await user.type(screen.getByLabelText('Путь 1'), 'C:/work/libs')
    await user.type(
      screen.getByLabelText('Путь внутри песочницы 1'),
      '/home/agent/libs',
    )
    await user.click(screen.getByRole('checkbox', { name: 'Только чтение' }))

    await user.type(screen.getByLabelText('CPU'), '2')
    await user.type(screen.getByLabelText('Память'), '1g')

    await user.click(
      screen.getByRole('button', { name: 'Добавить переменную' }),
    )
    await user.type(screen.getByLabelText('Имя переменной 1'), 'FOO')
    await user.type(screen.getByLabelText('Значение переменной 1'), 'bar')

    await user.click(screen.getByRole('button', { name: 'Добавить порт' }))
    await user.type(screen.getByLabelText('Порт песочницы 1'), '4096')
    await user.type(screen.getByLabelText('Порт хоста 1'), '14096')
    await user.selectOptions(
      screen.getByLabelText('Доступ к навыкам'),
      'readwrite',
    )

    await waitFor(() => expect(createButton()).toBeEnabled())
    await user.click(createButton())

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({
        name: 'demo',
        template: REF_DOTNET,
        agent: 'shell',
        workspaces: ['C:/work/proj', 'C:/work/libs:/home/agent/libs:ro'],
        env: { FOO: 'bar' },
        cpus: 2,
        memory: '1g',
        publish: ['127.0.0.1:14096:4096'],
        skills: 'readwrite',
      }),
    )
    const body = create.mock.calls[0]?.[0]
    expect(body?.env).not.toHaveProperty('NO_PROXY')
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/sandboxes/demo')
    })
  })

  it('показывает карточку ошибки операции с причиной и действием', async () => {
    const user = userEvent.setup()
    const { create } = mockBase()
    create.mockResolvedValue(
      operation('op-failed', {
        status: 'failed',
        error: errorBody({
          code: 'sandbox.folder_not_found',
          params: { path: 'C:/missing' },
          technical: 'folder missing',
        }),
      }),
    )
    renderWizard()
    await user.type(await screen.findByLabelText('Имя песочницы'), 'demo')
    await user.type(screen.getByLabelText('Основная папка'), 'C:/missing')
    await waitFor(() => expect(createButton()).toBeEnabled())
    await user.click(createButton())

    expect(await screen.findByText('Песочница не создана')).toBeInTheDocument()
    expect(
      await screen.findByText(/Рабочая папка не найдена: C:\/missing/),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Открыть журнал операции' }),
    ).toHaveAttribute('href', '/operations/op-failed')
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeEnabled()
  })

  it('переводит причину недопустимого имени в карточке ошибки', async () => {
    const user = userEvent.setup()
    const { create } = mockBase()
    create.mockResolvedValue(
      operation('op-bad-name', {
        status: 'failed',
        error: errorBody({
          code: 'sandbox.name_invalid',
          params: { name: 'demo', reason: 'characters' },
          technical: 'bad name',
        }),
      }),
    )
    renderWizard()
    await user.type(await screen.findByLabelText('Имя песочницы'), 'demo')
    await waitFor(() => expect(createButton()).toBeEnabled())
    await user.click(createButton())
    expect(
      await screen.findByText(
        /В имени допустимы только ASCII-буквы, цифры, дефисы и точки/,
      ),
    ).toBeInTheDocument()
  })
})
