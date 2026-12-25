// Тесты вкладки «Состояние» (FR-SBX-06): подписи и значения всех сведений
// `sbx inspect`, пустые и null-поля не выводятся, состояние — с меткой.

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
import { api } from '@/shared/api'
import type {
  McpServerView,
  Operation,
  SandboxInfo,
  SystemStatus,
} from '@/shared/api/contracts'

import { SandboxStateTab } from './SandboxStateTab'

function status(): SystemStatus {
  return {
    version: '0.1.0',
    demo: false,
    pid: 1,
    port: 52341,
    startedAt: '2026-12-20T10:00:00.000Z',
    sbx: {
      clientVersion: 'v0.57.0',
      serverVersion: 'v0.57.0',
      daemonState: 'running',
    },
    warning: null,
    devOrigin: null,
  }
}

function operation(
  type: string,
  titleCode: string,
  params: Record<string, string>,
): Operation {
  const now = '2026-12-20T10:00:00.000Z'
  return {
    id: `op-${type}`,
    type,
    status: 'succeeded',
    title: { code: titleCode, params },
    object: params.name ?? null,
    queueClass: `sandbox:${params.sandbox ?? ''}`,
    createdAt: now,
    startedAt: now,
    finishedAt: now,
    steps: ['check', 'command', 'verify'].map((id) => ({
      id,
      title: { code: `step.mcp.${id}`, params: {} },
      status: 'succeeded' as const,
      detail: {},
      startedAt: now,
      finishedAt: now,
    })),
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function mcpServer(): McpServerView {
  return {
    name: 'demo-remote',
    transport: 'url',
    endpoint: 'https://mcp.example.test/mcp',
    url: 'https://mcp.example.test/mcp',
    args: [],
    requiresOauth: true,
    authStatus: 'unauthorized',
    usable: false,
    nextStep: 'sbx mcp auth demo-remote',
    headers: [],
    sandboxIdentityHeaders: false,
    sandbox: null,
    source: null,
  }
}

function renderTab(value: SandboxInfo) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <SandboxStateTab info={value} />
      </QueryClientProvider>
    ),
  })
  const routes = ['/operations/$id'].map((path) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: () => null,
    }),
  )
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ['/sandboxes/dotnet10'] }),
  })
  return render(<RouterProvider router={router} />)
}

beforeEach(() => {
  vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
  // Блок томов грузится отдельно: здесь он не нужен — запрос остаётся в ожидании.
  vi.spyOn(api, 'listVolumes').mockReturnValue(new Promise(() => {}))
})

function info(overrides: Partial<SandboxInfo> = {}): SandboxInfo {
  return {
    id: '883df483-cba0-42fd-8b11-867d7eb80521',
    createdAt: '2026-12-13T21:57:23+07:00',
    name: 'dotnet10',
    agent: 'opencode',
    kits: ['docker.io/sbx/shell@sha256:8a4da', 'docker.io/sbx/kit:1'],
    state: 'running',
    createdVersion: 'v0.56.0',
    uptime: '2h',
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
    proxy: { http_proxy: 'http://proxy:8080' },
    detached: true,
    mcpGateway: 'http://127.0.0.1:9000',
    mcpMode: 'dynamic',
    mcpServers: ['files', 'git'],
    runtimeMounts: ['/run/a', '/run/b'],
    sessions: 3,
    daemonVersion: 'v0.56.0',
    daemonUptime: '1h',
    hostMounts: [
      {
        containerTarget: '/c/Users/User/Documents/sbx-workspaces/dotnet10',
        hostPath: 'C:\\Users\\User\\Documents\\sbx-workspaces\\dotnet10',
        readOnly: false,
      },
    ],
    workingDir: '/workspace',
    effectiveWorkingDir: '/c/Users/User/Documents/sbx-workspaces/dotnet10',
    ...overrides,
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('SandboxStateTab (FR-SBX-06)', () => {
  it('выводит подписи и значения заполненной карточки', async () => {
    renderTab(info())

    expect(await screen.findByText('Идентификатор')).toBeInTheDocument()
    // Статуса в блоке нет — он в шапке карточки
    expect(screen.queryByText('Состояние')).not.toBeInTheDocument()
    expect(screen.queryByText('работает')).not.toBeInTheDocument()

    expect(
      screen.getByText('883df483-cba0-42fd-8b11-867d7eb80521'),
    ).toBeInTheDocument()
    expect(screen.getByText('Digest')).toBeInTheDocument()
    expect(screen.getByText('sha256:0b8efc4b0495e63e')).toBeInTheDocument()
    expect(screen.getByText('Kits')).toBeInTheDocument()
    expect(
      screen.getByText('docker.io/sbx/shell@sha256:8a4da, docker.io/sbx/kit:1'),
    ).toBeInTheDocument()
    expect(screen.getByText('Версия создания')).toBeInTheDocument()
    expect(screen.getByText('Версия демона')).toBeInTheDocument()
    expect(screen.getByText('Время работы демона')).toBeInTheDocument()
    expect(screen.getByText('Процессоры')).toBeInTheDocument()
    expect(screen.getByText('2')).toBeInTheDocument()
    expect(screen.getByText('Память')).toBeInTheDocument()
    expect(screen.getByText('Сеансы')).toBeInTheDocument()
    expect(screen.getByText('3')).toBeInTheDocument()
    expect(screen.getByText('Отсоединена')).toBeInTheDocument()
    expect(screen.getByText('да')).toBeInTheDocument()
    expect(screen.getByText('Рабочий каталог')).toBeInTheDocument()
    expect(screen.getByText('/workspace')).toBeInTheDocument()
    expect(screen.getByText('Фактический рабочий каталог')).toBeInTheDocument()
    expect(
      screen.getByText('/c/Users/User/Documents/sbx-workspaces/dotnet10'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Монтирования времени выполнения'),
    ).toBeInTheDocument()
    expect(screen.getByText('/run/a, /run/b')).toBeInTheDocument()
    expect(screen.getByText('Политика сети')).toBeInTheDocument()
    expect(screen.getByText('Область: правила песочницы')).toBeInTheDocument()
    expect(screen.queryByText(/\{/)).not.toBeInTheDocument()
    expect(screen.getByText('Прокси')).toBeInTheDocument()
    expect(
      screen.getByText('http_proxy: http://proxy:8080'),
    ).toBeInTheDocument()
    expect(screen.getByText('Шлюз MCP')).toBeInTheDocument()
    expect(screen.getByText('Режим MCP')).toBeInTheDocument()
    expect(screen.getByText('dynamic')).toBeInTheDocument()
    expect(screen.getByText('Серверы MCP')).toBeInTheDocument()
    expect(screen.getByText('files')).toBeInTheDocument()
    expect(screen.getByText('git')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Отключить' })).toHaveLength(2)
    expect(
      screen.getByRole('button', { name: 'Подключить MCP-сервер…' }),
    ).toBeInTheDocument()
    // Реестр серверов машины — другой уровень: из карточки туда ведёт ссылка
    expect(
      screen.getByRole('link', {
        name: 'Регистрация и авторизация MCP-серверов — в разделе «Интеграции»',
      }),
    ).toHaveAttribute('href', '/integrations/mcp')
    // Показанное в шапке и «Обзоре» здесь не повторяется
    for (const label of [
      'Время работы',
      'Создана',
      'Агент',
      'Образ',
      'Рабочая папка',
      'Дополнительные папки',
      'Монтирования хоста',
      'Сеть',
    ]) {
      expect(screen.queryByText(label, { exact: true })).not.toBeInTheDocument()
    }
  })

  it('пропускает пустые строки, null и пустые списки', async () => {
    renderTab(
      info({
        state: 'stopped',
        detached: false,
        uptime: null,
        createdAt: '',
        id: '',
        agent: '',
        image: '',
        imageDigest: '',
        kits: [],
        createdVersion: '',
        daemonVersion: '',
        daemonUptime: null,
        cpus: null,
        memory: null,
        sessions: null,
        workspace: '',
        workingDir: '',
        effectiveWorkingDir: '',
        additionalWorkspaces: [],
        hostMounts: [],
        runtimeMounts: [],
        network: '',
        networkPolicy: {},
        proxy: {},
        mcpGateway: null,
        mcpMode: null,
        mcpServers: [],
      }),
    )

    expect(await screen.findByText('Отсоединена')).toBeInTheDocument()
    expect(screen.getByText('нет')).toBeInTheDocument()
    for (const label of [
      'Идентификатор',
      'Digest',
      'Kits',
      'Версия создания',
      'Версия демона',
      'Время работы демона',
      'Процессоры',
      'Память',
      'Сеансы',
      'Рабочий каталог',
      'Фактический рабочий каталог',
      'Монтирования времени выполнения',
      'Политика сети',
      'Прокси',
      'Шлюз MCP',
      'Режим MCP',
    ]) {
      expect(screen.queryByText(label)).not.toBeInTheDocument()
    }
    expect(screen.getByText('Серверы MCP')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Подключить MCP-сервер…' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Отключить' }),
    ).not.toBeInTheDocument()
  })

  it('политика сети: числа, флажки, списки и вложенные объекты — строками «ключ: значение»', async () => {
    renderTab(
      info({
        networkPolicy: {
          scope: 'global',
          enforce: true,
          retries: 3,
          hosts: ['a.test', 'b.test'],
          nested: { mode: 'strict' },
          custom: 'value',
        },
        proxy: {},
      }),
    )

    expect(
      await screen.findByText('Область: глобальная политика'),
    ).toBeInTheDocument()
    expect(screen.getByText('enforce: да')).toBeInTheDocument()
    expect(screen.getByText('retries: 3')).toBeInTheDocument()
    expect(screen.getByText('hosts: a.test, b.test')).toBeInTheDocument()
    expect(screen.getByText('nested: {"mode":"strict"}')).toBeInTheDocument()
    expect(screen.getByText('custom: value')).toBeInTheDocument()
  })

  it('отключает подключённый MCP-сервер операцией mcp.unload', async () => {
    const user = userEvent.setup()
    const unload = vi.spyOn(api, 'unloadServer').mockResolvedValue(
      operation('mcp.unload', 'op.mcp.unload', {
        name: 'files',
        sandbox: 'dotnet10',
      }),
    )
    renderTab(info())

    const buttons = await screen.findAllByRole('button', { name: 'Отключить' })
    await user.click(buttons[0] as HTMLElement)
    await waitFor(() =>
      expect(unload).toHaveBeenCalledWith('files', 'dotnet10'),
    )
    expect(
      await screen.findByText(
        'MCP-сервер «files» отключён от песочницы «dotnet10»',
      ),
    ).toBeInTheDocument()
  })

  it('подключает зарегистрированный MCP-сервер из диалога карточки', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listServers').mockResolvedValue([mcpServer()])
    const load = vi.spyOn(api, 'loadServer').mockResolvedValue(
      operation('mcp.load', 'op.mcp.load', {
        name: 'demo-remote',
        sandbox: 'dotnet10',
      }),
    )
    renderTab(info({ mcpServers: [] }))

    await user.click(
      await screen.findByRole('button', { name: 'Подключить MCP-сервер…' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Подключить MCP-сервер к песочнице «dotnet10»',
    })
    await within(dialog).findByLabelText('MCP-сервер')
    await user.click(within(dialog).getByRole('button', { name: 'Подключить' }))
    await waitFor(() =>
      expect(load).toHaveBeenCalledWith('demo-remote', 'dotnet10'),
    )
    expect(
      await screen.findByText(
        'MCP-сервер «demo-remote» подключён к песочнице «dotnet10»',
      ),
    ).toBeInTheDocument()
  })
})
