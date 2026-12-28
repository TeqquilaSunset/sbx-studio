// Тесты вкладки «Провайдер» песочницы: активный провайдер и провайдер
// образа, ключ, выбор кандидата, предупреждение о переменной ключа,
// переключение операцией provider.switch с панелью шагов после подтверждения
// (второй класс опасности), возврат к провайдеру образа, ошибка операции
// provider.key_missing, остановленная песочница, неподдерживаемый агент,
// сломанная конфигурация и демо-режим.

import { render, screen, waitFor, within } from '@testing-library/react'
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
import { ApiError, api } from '@/shared/api'
import type {
  DocumentEnvelope,
  Operation,
  ProviderView,
  SandboxProvider,
  SystemStatus,
} from '@/shared/api/contracts'

import { SandboxProviderTab } from './SandboxProviderTab'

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

const PROVIDERS: ProviderView[] = [
  {
    name: 'demo-cloud',
    title: 'Демо-облако',
    endpoint: 'https://api.demo-cloud.test/v1',
    local: false,
    secretEnv: 'DEMO_CLOUD_API_KEY',
    keyPresent: false,
    defaultModel: 'demo-fast',
    models: [{ id: 'demo-fast', title: null, context: null, output: null }],
    images: [],
    certificates: [],
  },
  {
    name: 'demo-local',
    title: 'Демо-локальный',
    endpoint: 'http://localhost:11434/v1',
    local: true,
    secretEnv: null,
    keyPresent: false,
    defaultModel: 'demo-local-8b',
    models: [],
    images: [],
    certificates: [],
  },
]

function providerEnvelope(name: string): DocumentEnvelope {
  return {
    document: {
      schema: 1,
      title: name,
      endpoint: 'https://example.test/v1',
      auth:
        name === 'demo-cloud'
          ? {
              secret: {
                host: 'api.demo-cloud.test',
                env: 'DEMO_CLOUD_API_KEY',
              },
            }
          : null,
    },
    hash: 'h1',
    modifiedAt: '2026-12-16T10:00:00.000Z',
  }
}

function operation(
  name: string | null,
  options: {
    status?: Operation['status']
    error?: Operation['error']
  } = {},
): Operation {
  const now = '2026-12-16T10:00:00.000Z'
  const failed = options.status === 'failed'
  const detail: Record<string, string | number | boolean> = {}
  if (name !== null) detail.provider = name
  else detail.removed = true
  return {
    id: `op-provider-${name ?? 'image'}`,
    type: 'provider.switch',
    status: options.status ?? 'succeeded',
    title: {
      code: 'op.provider.switch',
      params: { name: name ?? '', sandbox: 'demo' },
    },
    object: 'demo',
    queueClass: 'sandbox:demo',
    createdAt: now,
    startedAt: now,
    finishedAt: now,
    steps: [
      {
        id: 'check',
        title: { code: 'step.provider.check', params: {} },
        status: 'succeeded',
        detail: { changed: true },
        startedAt: now,
        finishedAt: now,
      },
      {
        id: 'rules',
        title: { code: 'step.provider.rules', params: {} },
        status: 'skipped',
        detail: {},
        startedAt: now,
        finishedAt: now,
      },
      {
        id: 'key',
        title: { code: 'step.provider.key', params: {} },
        status: failed ? 'failed' : 'skipped',
        detail: {},
        startedAt: now,
        finishedAt: now,
      },
      {
        id: 'config',
        title: { code: 'step.provider.config', params: {} },
        status: failed ? 'pending' : 'succeeded',
        detail: failed ? {} : detail,
        startedAt: failed ? null : now,
        finishedAt: failed ? null : now,
      },
      {
        id: 'verify',
        title: { code: 'step.provider.verify', params: {} },
        status: failed ? 'pending' : 'skipped',
        detail: failed ? {} : { reason: 'no_provider' },
        startedAt: failed ? null : now,
        finishedAt: failed ? null : now,
      },
    ],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: options.error ?? null,
  }
}

const VIEW: SandboxProvider = {
  current: null,
  image: 'demo-cloud',
  keyEnv: 'DEMO_CLOUD_API_KEY',
  candidates: ['demo-cloud', 'demo-local'],
  agentSupported: true,
  configBroken: false,
}

function renderTab(state = 'running') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <SandboxProviderTab sandbox="demo" state={state} />
      </QueryClientProvider>
    ),
  })
  const routes = [
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/operations/$id',
      component: () => null,
    }),
  ]
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return { client }
}

function mockBase(view: Partial<SandboxProvider> = {}) {
  vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
  vi.spyOn(api, 'sandboxProvider').mockResolvedValue({ ...VIEW, ...view })
  vi.spyOn(api, 'listProviders').mockResolvedValue(PROVIDERS)
  vi.spyOn(api, 'readProvider').mockImplementation(async (name) =>
    providerEnvelope(name),
  )
}

beforeEach(() => {
  mockBase()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('SandboxProviderTab', () => {
  it('показывает активного провайдера и переключает операцией provider.switch', async () => {
    const user = userEvent.setup()
    const switchProvider = vi
      .spyOn(api, 'switchProvider')
      .mockResolvedValue(operation('demo-cloud'))
    renderTab()

    expect(
      await screen.findByRole('heading', { name: 'Провайдер' }),
    ).toBeInTheDocument()
    expect(screen.getByText('провайдер образа demo-cloud')).toBeInTheDocument()
    expect(screen.getByText('DEMO_CLOUD_API_KEY')).toBeInTheDocument()
    const select = screen.getByLabelText('Провайдер')
    expect(select).toHaveValue('demo-cloud')

    await user.click(screen.getByRole('button', { name: 'Переключить' }))

    // Второй класс опасности: запрос уходит только после подтверждения
    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText(
        'Активным станет провайдер «demo-cloud»: агент при следующих запросах обратится к нему. Образ не пересобирается, сервер не перезапускается.',
      ),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('Последствия')).toBeInTheDocument()
    expect(
      within(dialog).getByText('Изменение затронет песочницу «demo»'),
    ).toBeInTheDocument()
    expect(switchProvider).not.toHaveBeenCalled()
    await user.click(
      within(dialog).getByRole('button', { name: 'Переключить' }),
    )

    await waitFor(() =>
      expect(switchProvider).toHaveBeenCalledWith('demo', 'demo-cloud'),
    )
    expect(
      screen.getByText(
        'Провайдер demo-cloud активен в песочнице demo — пересборка не потребовалась.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Проверка песочницы и провайдера'),
    ).toBeInTheDocument()
  })

  it('кнопка переключения выключена, когда выбран текущий провайдер', async () => {
    mockBase({
      current: 'demo-cloud',
      image: 'demo-cloud',
      keyEnv: 'DEMO_CLOUD_API_KEY',
      candidates: ['demo-cloud'],
    })
    renderTab()

    await screen.findByRole('heading', { name: 'Провайдер' })
    expect(screen.getByRole('button', { name: 'Переключить' })).toBeDisabled()
  })

  it('закрытие диалога отменяет переключение', async () => {
    const user = userEvent.setup()
    const switchProvider = vi
      .spyOn(api, 'switchProvider')
      .mockResolvedValue(operation('demo-cloud'))
    renderTab()

    await screen.findByRole('heading', { name: 'Провайдер' })
    await user.click(screen.getByRole('button', { name: 'Переключить' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Отменить' }))

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    )
    expect(switchProvider).not.toHaveBeenCalled()
  })

  it('возвращает провайдера образа запросом {name: null}', async () => {
    const user = userEvent.setup()
    mockBase({ current: 'demo-local', image: 'demo-cloud', keyEnv: null })
    const switchProvider = vi
      .spyOn(api, 'switchProvider')
      .mockResolvedValue(operation(null))
    renderTab()

    await screen.findByRole('heading', { name: 'Провайдер' })
    expect(
      screen.queryByText('В песочнице demo восстановлен провайдер образа.'),
    ).not.toBeInTheDocument()
    const revert = screen.getByRole('button', {
      name: 'Вернуть провайдера образа',
    })
    expect(revert).toBeEnabled()
    await user.click(revert)

    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText(
        'Снова будет действовать провайдер образа «demo-cloud»: агент при следующих запросах обратится к нему. Образ не пересобирается, сервер не перезапускается.',
      ),
    ).toBeInTheDocument()
    expect(switchProvider).not.toHaveBeenCalled()
    await user.click(
      within(dialog).getByRole('button', { name: 'Вернуть провайдера образа' }),
    )

    await waitFor(() =>
      expect(switchProvider).toHaveBeenCalledWith('demo', null),
    )
    expect(
      await screen.findByText(
        'В песочнице demo восстановлен провайдер образа.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Конфигурация удалена, действует провайдер образа.'),
    ).toBeInTheDocument()
  })

  it('предупреждает о переменной ключа и показывает ошибку операции', async () => {
    const user = userEvent.setup()
    mockBase({
      current: null,
      image: null,
      keyEnv: null,
      candidates: ['demo-cloud', 'demo-local'],
    })
    const switchProvider = vi.spyOn(api, 'switchProvider').mockResolvedValue(
      operation('demo-cloud', {
        status: 'failed',
        error: {
          code: 'provider.key_missing',
          params: { provider: 'demo-cloud', env: 'DEMO_CLOUD_API_KEY' },
          technical: 'mock: key missing',
          details: [],
          hints: ['provider.hint.recreate_sandbox'],
          output: '',
        },
      }),
    )
    renderTab()

    await screen.findByRole('heading', { name: 'Провайдер' })
    expect(
      screen.getByText(
        /Провайдер «demo-cloud» требует ключ в переменной «DEMO_CLOUD_API_KEY»/,
      ),
    ).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Провайдер'), 'demo-local')
    expect(
      screen.queryByText(/Провайдер «demo-cloud» требует ключ/),
    ).not.toBeInTheDocument()

    // Возвращаем выбор на провайдера с ключом и запускаем переключение
    await user.selectOptions(screen.getByLabelText('Провайдер'), 'demo-cloud')
    await user.click(screen.getByRole('button', { name: 'Переключить' }))
    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText(
        /Провайдер «demo-cloud» требует ключ в переменной «DEMO_CLOUD_API_KEY»/,
      ),
    ).toBeInTheDocument()
    await user.click(
      within(dialog).getByRole('button', { name: 'Переключить' }),
    )
    await waitFor(() =>
      expect(switchProvider).toHaveBeenCalledWith('demo', 'demo-cloud'),
    )
    expect(
      await screen.findByText(
        /Провайдер «demo-cloud» требует ключ для переменной «DEMO_CLOUD_API_KEY»/,
      ),
    ).toBeInTheDocument()
    expect(
      screen.getAllByText(
        /Переменная с ключом появляется в песочнице только при её создании/,
      ).length,
    ).toBeGreaterThan(0)
  })

  it('остановленная песочница: пояснение и выключенные действия', async () => {
    mockBase()
    renderTab('stopped')

    await screen.findByRole('heading', { name: 'Провайдер' })
    expect(
      screen.getByText(
        /Песочница demo остановлена — переключение провайдера недоступно/,
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Переключить' })).toBeDisabled()
    expect(
      screen.getByRole('button', { name: 'Вернуть провайдера образа' }),
    ).toBeDisabled()
  })

  it('агент не opencode и сломанная конфигурация объясняются', async () => {
    mockBase({ agentSupported: false, configBroken: true })
    renderTab()

    await screen.findByRole('heading', { name: 'Провайдер' })
    expect(screen.getByText(/смена провайдера недоступна/)).toBeInTheDocument()
    expect(
      screen.getByText(/Конфигурация агента в песочнице не читается как JSON/),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Переключить' }),
    ).not.toBeInTheDocument()
    expect(
      screen.getByText(/Провайдеры библиотеки: demo-cloud, demo-local/),
    ).toBeInTheDocument()
  })

  it('сломанная конфигурация позволяет вернуть провайдера образа', async () => {
    const user = userEvent.setup()
    const switchProvider = vi
      .spyOn(api, 'switchProvider')
      .mockResolvedValue(operation(null))
    mockBase({ current: null, image: null, configBroken: true })
    renderTab()
    await screen.findByRole('heading', { name: 'Провайдер' })
    const revert = screen.getByRole('button', {
      name: 'Вернуть провайдера образа',
    })
    expect(revert).toBeEnabled()

    // Провайдера у образа нет — диалог говорит, что конфигурация будет снята
    await user.click(revert)
    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText(/файл конфигурации агента будет снят/),
    ).toBeInTheDocument()
    await user.click(
      within(dialog).getByRole('button', { name: 'Вернуть провайдера образа' }),
    )
    await waitFor(() =>
      expect(switchProvider).toHaveBeenCalledWith('demo', null),
    )
  })

  it('в демо-режиме действия скрыты, список и пояснение видны', async () => {
    mockBase()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status({ demo: true }))
    renderTab()

    await screen.findByRole('heading', { name: 'Провайдер' })
    expect(
      screen.getByText(/Демо-режим: переключение провайдера недоступно/),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Провайдеры библиотеки: demo-cloud, demo-local/),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Переключить' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Вернуть провайдера образа' }),
    ).not.toBeInTheDocument()
  })

  it('без sbx — пояснение окружения', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'sandboxProvider').mockRejectedValue(
      new ApiError(503, {
        code: 'system.no_sbx',
        params: {},
        technical: 'sbx client is unavailable',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderTab()
    expect(
      await screen.findByText('sbx не найден на этой машине'),
    ).toBeInTheDocument()
  })
})
