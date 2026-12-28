// Тесты карточки песочницы (SC-06, T-2.5.6, T-2.5.7): независимая загрузка
// вкладок, агент shell без вкладки провайдера с пояснением, порты
// (публикация, снятие, проверка доступности, копирование адреса), пустое
// состояние 404 и пояснение окружения без sbx.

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
import { i18n } from '@/app/i18n'
import { ApiError, api } from '@/shared/api'
import type {
  Operation,
  PortCheck,
  PortMapping,
  RuleView,
  SandboxInfo,
  SandboxSummary,
  Settings,
  SystemStatus,
  TemplateView,
} from '@/shared/api/contracts'

import { folderEntries } from './model'
import { SandboxCard } from './SandboxCard'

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

function summary(): SandboxSummary {
  return {
    name: 'dotnet10',
    id: 'sbx-1',
    agent: 'shell',
    status: 'stopped',
    lastUsedAt: '2026-12-13T20:29:06Z',
    mounts: [],
    workspaces: ['C:/work/proj'],
    createdAt: '2026-12-13T14:57:23Z',
    detached: true,
    cpus: null,
    memory: null,
    memoryMib: null,
  }
}

function info(overrides: Partial<SandboxInfo> = {}): SandboxInfo {
  return {
    id: '883df483',
    createdAt: '2026-12-13T21:57:23+07:00',
    name: 'dotnet10',
    agent: 'shell',
    kits: ['docker.io/sbx/shell@sha256:8a4da'],
    state: 'stopped',
    createdVersion: 'v0.56.0',
    uptime: null,
    image: 'sandbox-kit-assembled:f077195d569e4632',
    imageDigest: 'sha256:0b8efc4b0495e63e',
    cpus: 2,
    memory: '2g',
    workspace: 'C:/work/proj',
    additionalWorkspaces: [
      {
        dir: 'C:/work/libs',
        target: '/home/agent/libs',
        readOnly: true,
      },
    ],
    network: 'dotnet10',
    networkPolicy: { scope: 'sandbox' },
    proxy: {},
    detached: true,
    mcpGateway: null,
    mcpMode: 'dynamic',
    mcpServers: [],
    runtimeMounts: [],
    sessions: 0,
    daemonVersion: 'v0.56.0',
    daemonUptime: '1h',
    hostMounts: [
      {
        containerTarget: '/c/Users/User/Documents/sbx-workspaces/dotnet10',
        hostPath: 'C:\\Users\\User\\Documents\\sbx-workspaces\\dotnet10',
        readOnly: false,
      },
    ],
    workingDir: '',
    effectiveWorkingDir: '/c/Users/User/Documents/sbx-workspaces/dotnet10',
    ...overrides,
  }
}

const PORT: PortMapping = {
  hostIp: '127.0.0.1',
  hostPort: 4096,
  sandboxPort: 4096,
  protocol: 'tcp4',
  inactive: true,
}

const TEMPLATE: TemplateView = {
  reference: 'docker.io/library/dotnet10:1.0.0',
  repository: 'docker.io/library/dotnet10',
  tag: '1.0.0',
  digest: 'sha256:0b8e',
  size: 100,
  flavor: null,
  createdAt: '2026-12-16T09:00:00Z',
  images: ['dotnet10'],
  sandboxes: ['dotnet10'],
}

function renderCard(name = 'dotnet10', entry = '/') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <SandboxCard name={name} />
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
      path: '/operations/$id',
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
    history: createMemoryHistory({ initialEntries: [entry] }),
  })
  render(<RouterProvider router={router} />)
  return { client, router }
}

function mockBase() {
  vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
  vi.spyOn(api, 'getHealth').mockResolvedValue({
    checkedAt: '2026-12-16T10:00:00.000Z',
    cached: false,
    sbx: {
      found: true,
      path: 'C:/tools/sbx.exe',
      clientVersion: 'v0.56.0',
      daemonState: 'running',
      daemonVersion: 'v0.56.0',
      verified: true,
      verifiedRange: '0.55.2-0.56.0',
    },
    checks: [
      {
        id: 'daemon',
        status: 'ok',
        detail: { code: 'health.detail.daemon_up', params: {} },
        problem: null,
        action: null,
        diagnoseId: null,
      },
      {
        id: 'auth',
        status: 'ok',
        detail: { code: 'health.detail.auth_ok', params: {} },
        problem: null,
        action: null,
        diagnoseId: null,
      },
    ],
    summary: { ok: 2, warn: 0, fail: 0, unknown: 0, skipped: 0 },
  })
  vi.spyOn(api, 'getSettings').mockResolvedValue({
    advancedMode: false,
  } as Settings)
  vi.spyOn(api, 'listSandboxes').mockResolvedValue([summary()])
  vi.spyOn(api, 'listTemplates').mockResolvedValue([TEMPLATE])
  const getSandbox = vi.spyOn(api, 'getSandbox').mockResolvedValue(info())
  // Блок томов в «Подробностях» грузится отдельно: здесь он не нужен
  vi.spyOn(api, 'listVolumes').mockReturnValue(new Promise(() => {}))
  const listPorts = vi
    .spyOn(api, 'listSandboxPorts')
    .mockResolvedValue([{ ...PORT }])
  const listRules = vi.spyOn(api, 'listSandboxRules').mockResolvedValue([])
  return { listPorts, listRules, getSandbox }
}

beforeEach(() => {
  vi.restoreAllMocks()
})

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
  Object.defineProperty(navigator, 'clipboard', {
    value: undefined,
    configurable: true,
  })
})

describe('SandboxCard — шапка и вкладки', () => {
  it('вкладки грузятся независимо; у остановленной shell нет вкладок сервера агента и «Провайдера»', async () => {
    const user = userEvent.setup()
    const { listPorts, listRules } = mockBase()
    renderCard()

    expect(
      await screen.findByRole('heading', { name: 'Песочница: dotnet10' }),
    ).toBeInTheDocument()
    expect(screen.getByText('остановлена')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Запустить' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Перезапустить' }),
    ).not.toBeInTheDocument()
    expect(screen.getByText('Агент: shell')).toBeInTheDocument()
    expect(screen.getAllByText(/2\s*CPU/).length).toBeGreaterThan(0)
    expect(screen.getByText('Папки: 3')).toBeInTheDocument()
    expect(
      screen.queryByText(/Агент shell не запускает сервер агента/),
    ).not.toBeInTheDocument()
    // У остановленной песочницы вкладок сервера агента нет, у shell нет провайдера
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Обзор',
      'Порты',
      'Сеть',
      'Терминал',
    ])
    expect(
      screen.queryByRole('tab', { name: 'Провайдер' }),
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'К списку песочниц' }),
    ).toHaveAttribute('href', '/sandboxes')

    // Обзор показывает поля карточки, но не переменные окружения
    expect(await screen.findByText(TEMPLATE.reference)).toBeInTheDocument()
    expect(
      screen.getByText('sandbox-kit-assembled:f077195d569e4632'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/C:\/work\/libs.*\/home\/agent\/libs/),
    ).toBeInTheDocument()
    expect(screen.getByText(/только чтение/)).toBeInTheDocument()

    expect(listPorts).not.toHaveBeenCalled()
    expect(listRules).not.toHaveBeenCalled()

    await user.click(screen.getByRole('tab', { name: 'Порты' }))
    await waitFor(() => expect(listPorts).toHaveBeenCalledWith('dotnet10'))
    expect(await screen.findByText('127.0.0.1:4096')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Публикация доступна только на этой машине (127.0.0.1).',
      ),
    ).toBeInTheDocument()
    expect(listRules).not.toHaveBeenCalled()

    await user.click(screen.getByRole('tab', { name: 'Сеть' }))
    await waitFor(() => expect(listRules).toHaveBeenCalledWith('dotnet10'))
  })

  it('у работающей песочницы все вкладки, «Провайдер» есть у агента не shell, «Состояния» нет', async () => {
    mockBase()
    vi.spyOn(api, 'getSandbox').mockResolvedValue(
      info({ agent: 'opencode', state: 'running' }),
    )
    renderCard()
    await screen.findByRole('heading', { name: 'Песочница: dotnet10' })
    expect(
      screen.getByRole('button', { name: 'Остановить' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Перезапустить' }),
    ).toBeInTheDocument()

    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Обзор',
      'Порты',
      'Сеть',
      'Переменные',
      'Сертификаты',
      'Файлы',
      'Журнал',
      'Провайдер',
      'Терминал',
    ])
    expect(
      screen.queryByRole('tab', { name: 'Состояние' }),
    ).not.toBeInTheDocument()
  })

  it('шапка показывает число папок, пути — в подсказке и скрытом описании', async () => {
    const path = 'C:/work/proj'
    mockBase()
    vi.spyOn(api, 'getSandbox').mockResolvedValue(
      info({
        workspace: path,
        additionalWorkspaces: [],
        hostMounts: [
          { hostPath: path, containerTarget: '/c/work/proj', readOnly: false },
        ],
      }),
    )
    renderCard()
    await screen.findByRole('heading', { name: 'Песочница: dotnet10' })

    const folders = screen.getByText('Папка: 1')
    expect(folders).toHaveAttribute('title', path)
    expect(folders.querySelector('.sr-only')).toHaveTextContent(path)
    const header = folders.closest('header')
    expect(header).not.toBeNull()
    const visibleHeader = header?.cloneNode(true) as HTMLElement
    visibleHeader.querySelectorAll('.sr-only').forEach((node) => node.remove())
    expect(visibleHeader.textContent).not.toContain(path)
    // В «Обзоре» путь напечатан один раз — без повтора точек монтирования
    const article = screen.getByRole('article', { name: 'Песочница: dotnet10' })
    const visibleArticle = article.cloneNode(true) as HTMLElement
    visibleArticle.querySelectorAll('.sr-only').forEach((node) => node.remove())
    expect(visibleArticle.textContent?.split(path)).toHaveLength(2)
  })

  it('для opencode вкладка провайдера показывает провайдера песочницы', async () => {
    const user = userEvent.setup()
    mockBase()
    vi.spyOn(api, 'getSandbox').mockResolvedValue(
      info({ agent: 'opencode', state: 'running' }),
    )
    vi.spyOn(api, 'sandboxProvider').mockResolvedValue({
      current: null,
      image: 'demo-cloud',
      keyEnv: 'DEMO_CLOUD_API_KEY',
      candidates: ['demo-cloud', 'demo-local'],
      agentSupported: true,
      configBroken: false,
    })
    renderCard()
    await screen.findByRole('heading', { name: 'Песочница: dotnet10' })
    await user.click(screen.getByRole('tab', { name: 'Провайдер' }))
    expect(
      await screen.findByRole('heading', { name: 'Провайдер' }),
    ).toBeInTheDocument()
    expect(screen.getByText('провайдер образа demo-cloud')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Переключить' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Вернуть провайдера образа' }),
    ).toBeInTheDocument()
  })

  it('вкладка «Сеть» показывает правила этой песочницы (T-3.11.9)', async () => {
    const user = userEvent.setup()
    const rule: RuleView = {
      id: 'rule-local',
      decision: 'allow',
      resources: ['api.nuget.org:443'],
      source: 'local',
      editable: true,
      note: null,
    }
    mockBase()
    const listRules = vi
      .spyOn(api, 'listSandboxRules')
      .mockResolvedValue([rule])
    renderCard()
    await screen.findByRole('heading', { name: 'Песочница: dotnet10' })

    await user.click(screen.getByRole('tab', { name: 'Сеть' }))

    expect(
      await screen.findByRole('table', {
        name: 'Правила сети песочницы dotnet10',
      }),
    ).toBeInTheDocument()
    expect(screen.getByText('api.nuget.org:443')).toBeInTheDocument()
    expect(screen.getByText('локально')).toBeInTheDocument()
    expect(listRules).toHaveBeenCalledWith('dotnet10')
  })
})

describe('SandboxCard — «Обзор» и «Подробности»', () => {
  it('верхняя часть «Обзора»: образ, шаблон, папки, дата и сеть; «Подробности» свёрнуты', async () => {
    mockBase()
    renderCard()
    await screen.findByRole('heading', { name: 'Песочница: dotnet10' })

    const panel = screen.getByRole('tabpanel')
    for (const label of [
      'Образ',
      'Шаблон',
      'Рабочие папки',
      'Создана',
      'Сеть',
    ]) {
      expect(
        within(panel).getByText(label, { exact: true }),
      ).toBeInTheDocument()
    }
    // Агент и ресурсы — в шапке, а не в «Обзоре»
    expect(screen.getByText('Агент: shell')).toBeInTheDocument()
    expect(screen.getAllByText(/2\s*CPU/).length).toBeGreaterThan(0)

    const details = screen.getByTestId('sandbox-details')
    expect(details).not.toHaveAttribute('open')
    expect(within(panel).getByText('Подробности')).toBeVisible()
    expect(within(panel).getByText('sha256:0b8efc4b0495e63e')).not.toBeVisible()
  })

  it('раскрывает «Подробности»: digest, идентификатор, версии, политика сети и прокси строками', async () => {
    const user = userEvent.setup()
    mockBase()
    vi.spyOn(api, 'getSandbox').mockResolvedValue(
      info({ proxy: { http_proxy: 'http://proxy:8080' } }),
    )
    renderCard()
    await screen.findByRole('heading', { name: 'Песочница: dotnet10' })

    await user.click(screen.getByText('Подробности'))
    const details = screen.getByTestId('sandbox-details')
    await waitFor(() => expect(details).toHaveAttribute('open'))

    expect(
      await within(details).findByText('sha256:0b8efc4b0495e63e'),
    ).toBeVisible()
    expect(within(details).getByText('883df483')).toBeVisible()
    expect(within(details).getByText('Идентификатор')).toBeVisible()
    expect(within(details).getByText('Digest')).toBeVisible()
    expect(within(details).getByText('Версия создания')).toBeVisible()
    expect(within(details).getByText('Версия демона')).toBeVisible()
    expect(
      within(details).getByText('Область: правила песочницы'),
    ).toBeVisible()
    expect(within(details).queryByText(/\{"scope"/)).not.toBeInTheDocument()
    expect(
      within(details).getByText('http_proxy: http://proxy:8080'),
    ).toBeVisible()
    expect(within(details).getByText('Прокси')).toBeVisible()
  })

  it('адрес ?tab=state открывает «Обзор» с раскрытыми «Подробностями»', async () => {
    mockBase()
    renderCard('dotnet10', '/?tab=state')
    await screen.findByRole('heading', { name: 'Песочница: dotnet10' })

    expect(screen.getByRole('tab', { name: 'Обзор' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    const details = screen.getByTestId('sandbox-details')
    expect(details).toHaveAttribute('open')
    expect(within(details).getByText('sha256:0b8efc4b0495e63e')).toBeVisible()
  })

  it('адрес ?tab=files у остановленной песочницы открывает «Обзор»', async () => {
    mockBase()
    renderCard('dotnet10', '/?tab=files')
    await screen.findByRole('heading', { name: 'Песочница: dotnet10' })

    expect(screen.getByRole('tab', { name: 'Обзор' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(screen.queryByRole('tab', { name: 'Файлы' })).not.toBeInTheDocument()
    expect(screen.getByTestId('sandbox-details')).not.toHaveAttribute('open')
  })
})

describe('SandboxCard — порты', () => {
  it('публикует и снимает публикацию, проверяет доступность и копирует адрес', async () => {
    const user = userEvent.setup()
    const { listPorts, getSandbox } = mockBase()
    getSandbox.mockResolvedValue(info({ state: 'running' }))
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    const published: PortMapping[] = [
      { ...PORT },
      {
        ...PORT,
        hostIp: '127.0.0.2',
        hostPort: 14096,
        sandboxPort: 4096,
        inactive: false,
      },
    ]
    const publish = vi.spyOn(api, 'publishPort').mockResolvedValue(published)
    const unpublish = vi.spyOn(api, 'unpublishPort').mockResolvedValue([])
    const check = vi.spyOn(api, 'checkPort').mockResolvedValue({
      reachable: true,
      statusCode: 200,
      error: null,
    } satisfies PortCheck)
    renderCard()
    await screen.findByRole('heading', { name: 'Песочница: dotnet10' })
    await user.click(screen.getByRole('tab', { name: 'Порты' }))
    await screen.findByText('127.0.0.1:4096')
    expect(listPorts).toHaveBeenCalled()

    // Проверка доступности — ответ, недоступно, ошибка
    const row = () =>
      document.querySelector<HTMLElement>('[data-host-port="4096"]')!
    await user.click(
      within(row()).getByRole('button', { name: 'Проверить доступность' }),
    )
    expect(
      await within(row()).findByText('Доступен, ответ HTTP 200'),
    ).toBeInTheDocument()
    expect(check).toHaveBeenCalledWith('dotnet10', 4096)

    expect(
      within(row()).getByRole('link', { name: 'Открыть в браузере' }),
    ).toHaveAttribute('href', 'http://127.0.0.1:4096')
    expect(
      within(row()).getByRole('link', { name: 'Открыть в браузере' }),
    ).toHaveAttribute('target', '_blank')
    await user.click(
      within(row()).getByRole('button', { name: 'Копировать адрес' }),
    )
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('http://127.0.0.1:4096'),
    )
    expect(
      await within(row()).findByText('Адрес скопирован'),
    ).toBeInTheDocument()
    // Публикация: пустой порт — ошибка у поля
    await user.click(screen.getByRole('button', { name: 'Опубликовать порт' }))
    expect(
      await screen.findByText('Укажите порт песочницы'),
    ).toBeInTheDocument()
    expect(publish).not.toHaveBeenCalled()

    await user.type(screen.getByLabelText('Порт песочницы'), '4096')
    await user.type(screen.getByLabelText('Порт хоста'), '14096')
    await user.click(screen.getByRole('button', { name: 'Опубликовать порт' }))
    await waitFor(() =>
      expect(publish).toHaveBeenCalledWith('dotnet10', {
        sandboxPort: 4096,
        hostPort: 14096,
      }),
    )
    expect(
      await screen.findByText('Порт 14096 опубликован на 127.0.0.1'),
    ).toBeInTheDocument()
    expect(await screen.findByText('127.0.0.2:14096')).toBeInTheDocument()
    const secondRow = () =>
      document.querySelector<HTMLElement>('[data-host-port="14096"]')!
    expect(
      within(secondRow()).getByRole('link', { name: 'Открыть в браузере' }),
    ).toHaveAttribute('href', 'http://127.0.0.2:14096')
    await user.click(
      within(secondRow()).getByRole('button', { name: 'Копировать адрес' }),
    )
    await waitFor(() =>
      expect(writeText).toHaveBeenLastCalledWith('http://127.0.0.2:14096'),
    )

    // Ошибка проверки доступности
    check.mockRejectedValueOnce(
      new ApiError(503, {
        code: 'system.no_sbx',
        params: {},
        technical: 'no sbx',
        details: [],
        hints: [],
        output: '',
      }),
    )
    await user.click(
      within(row()).getByRole('button', { name: 'Проверить доступность' }),
    )
    expect(
      await within(row()).findByText(/Ошибка проверки/),
    ).toBeInTheDocument()

    // Снятие публикации
    await user.click(
      within(row()).getByRole('button', { name: 'Снять публикацию' }),
    )
    await waitFor(() =>
      expect(unpublish).toHaveBeenCalledWith('dotnet10', 4096),
    )
    expect(
      await screen.findByText('Публикация порта 4096 снята'),
    ).toBeInTheDocument()
  })

  it('публикация порта у остановленной песочницы просит подтверждение и запускает её', async () => {
    const user = userEvent.setup()
    mockBase()
    const publish = vi
      .spyOn(api, 'publishPort')
      .mockResolvedValue([{ ...PORT, inactive: false }])
    renderCard()
    await screen.findByRole('heading', { name: 'Песочница: dotnet10' })
    await user.click(screen.getByRole('tab', { name: 'Порты' }))
    await screen.findByText('127.0.0.1:4096')

    await user.type(screen.getByLabelText('Порт песочницы'), '4096')
    await user.click(screen.getByRole('button', { name: 'Опубликовать порт' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Песочница будет запущена',
    })
    expect(
      within(dialog).getByText(
        'Чтобы опубликовать порт, остановленная песочница будет запущена.',
      ),
    ).toBeInTheDocument()
    expect(publish).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Отмена' }))
    expect(
      screen.queryByRole('dialog', { name: 'Песочница будет запущена' }),
    ).not.toBeInTheDocument()
    expect(publish).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Опубликовать порт' }))
    const again = await screen.findByRole('dialog', {
      name: 'Песочница будет запущена',
    })
    await user.click(
      within(again).getByRole('button', { name: 'Запустить и опубликовать' }),
    )
    await waitFor(() =>
      expect(publish).toHaveBeenCalledWith('dotnet10', { sandboxPort: 4096 }),
    )
  })

  it('занятый порт: имя мешающей песочницы и действия открыть или остановить', async () => {
    const user = userEvent.setup()
    const { getSandbox } = mockBase()
    getSandbox.mockResolvedValue(info({ state: 'running' }))
    vi.spyOn(api, 'publishPort').mockRejectedValue(
      new ApiError(409, {
        code: 'sandbox.port_busy',
        params: { port: 14096, sandbox: 'other-sbx' },
        technical: 'port 14096 is busy',
        details: [],
        hints: ['sandbox.hint.port_busy'],
        output: '',
      }),
    )
    const stop = vi.spyOn(api, 'stopSandbox').mockResolvedValue({
      id: 'op-stop',
      type: 'sandbox.stop',
      status: 'succeeded',
      title: { code: 'op.sandbox.stop', params: { name: 'other-sbx' } },
      object: 'other-sbx',
      queueClass: 'sandbox:other-sbx',
      createdAt: '2026-12-28T10:00:00.000Z',
      startedAt: '2026-12-28T10:00:00.000Z',
      finishedAt: '2026-12-28T10:00:01.000Z',
      steps: [],
      progress: null,
      cancellable: false,
      logSize: 0,
      logLines: 0,
      error: null,
    } satisfies Operation)
    renderCard()
    await screen.findByRole('heading', { name: 'Песочница: dotnet10' })
    await user.click(screen.getByRole('tab', { name: 'Порты' }))
    await screen.findByText('127.0.0.1:4096')

    await user.type(screen.getByLabelText('Порт песочницы'), '14096')
    await user.click(screen.getByRole('button', { name: 'Опубликовать порт' }))
    expect(
      await screen.findByText(
        'Порт 14096 на этой машине уже занят песочницей «other-sbx»',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Открыть песочницу' }),
    ).toHaveAttribute('href', '/sandboxes/other-sbx')

    await user.click(
      screen.getByRole('button', { name: 'Остановить мешающую песочницу' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Остановить песочницу other-sbx?',
    })
    expect(
      within(dialog).getByText(
        'Песочница other-sbx держит порт 14096, поэтому публикация не удалась. Её остановка освободит порт.',
      ),
    ).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Остановить' }))
    await waitFor(() => expect(stop).toHaveBeenCalledWith('other-sbx'))
  })

  it('в демо-режиме публикация и снятие недоступны с пояснением', async () => {
    const user = userEvent.setup()
    mockBase()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status({ demo: true }))
    renderCard()
    await screen.findByRole('heading', { name: 'Песочница: dotnet10' })
    await user.click(screen.getByRole('tab', { name: 'Порты' }))
    expect(
      await screen.findByText(/Демо-режим: публикация и снятие портов/),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Опубликовать порт' }),
    ).toBeDisabled()
    expect(
      screen.getByRole('button', { name: 'Снять публикацию' }),
    ).toBeDisabled()
  })
})

describe('SandboxCard — особые состояния', () => {
  it('404 sandbox.not_found: пустое состояние с кнопкой к списку', async () => {
    const user = userEvent.setup()
    mockBase()
    vi.spyOn(api, 'getSandbox').mockRejectedValue(
      new ApiError(404, {
        code: 'sandbox.not_found',
        params: { name: 'ghost' },
        technical: 'not found',
        details: [],
        hints: [],
        output: '',
      }),
    )
    const { router } = renderCard('ghost')
    expect(await screen.findByText('Песочница не найдена')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'К списку песочниц' }))
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/sandboxes')
    })
  })

  it('без sbx показывает пояснение окружения', async () => {
    mockBase()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(
      status({ sbx: null, warning: { code: 'sbx.not_found', params: {} } }),
    )
    renderCard()
    expect(
      await screen.findByText('sbx не найден на этой машине'),
    ).toBeInTheDocument()
  })
})

describe('folderEntries', () => {
  it('группирует пути без повторов, сохраняет порядок целей и признак только чтения', () => {
    const entries = folderEntries(
      info({
        workspace: 'C:/work/proj',
        additionalWorkspaces: [
          {
            dir: 'C:/work/proj',
            target: '/workspace',
            readOnly: false,
          },
          {
            dir: 'C:/work/libs',
            target: '/home/agent/libs',
            readOnly: true,
          },
          {
            dir: 'C:/work/libs',
            target: '/home/agent/libs',
            readOnly: false,
          },
        ],
        hostMounts: [
          {
            hostPath: 'C:/work/proj',
            containerTarget: '/workspace',
            readOnly: true,
          },
          {
            hostPath: 'C:/work/libs',
            containerTarget: '/mnt/libs',
            readOnly: false,
          },
        ],
      }),
    )
    expect(entries).toEqual([
      { host: 'C:/work/proj', targets: ['/workspace'], readOnly: true },
      {
        host: 'C:/work/libs',
        targets: ['/home/agent/libs', '/mnt/libs'],
        readOnly: true,
      },
    ])
  })
})
