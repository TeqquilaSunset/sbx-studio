import { act, render, screen, waitFor, within } from '@testing-library/react'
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
import { ApiError, api, type NetworkLogQuery } from '@/shared/api'
import type {
  DocumentEnvelope,
  DocumentSummary,
  ImageState,
  LogEntry,
  Operation,
  PolicyLogView,
  ProfileView,
  SandboxSummary,
  Settings,
  SystemStatus,
} from '@/shared/api/contracts'
import type {
  EnvironmentHealth,
  HealthCheck,
} from '@/shared/api/domains/diagnostics'

import { BlockedLogPanel } from './BlockedLogPanel'

const PROBE_ENTRY: LogEntry = {
  sandboxId: 'sbxstudio-probe-net',
  host: 'example.com:443',
  proxyType: 'forward',
  rule: 'no applicable policies',
  reason: 'No matching allow rule (default deny)',
  count: 2,
  firstSeen: '2026-12-16T01:36:39.4656295+07:00',
  lastSeen: '2026-12-16T01:37:27.3753374+07:00',
}

const NOISE_ENTRY: LogEntry = {
  sandboxId: 'sbxstudio-probe-ch17b-b1',
  host: '0.0.0.0:4096',
  proxyType: 'forward',
  rule: 'no applicable policies',
  reason: 'No matching allow rule (default deny)',
  count: 7847,
  firstSeen: '2026-12-16T01:28:21.7026117+07:00',
  lastSeen: '2026-12-16T01:32:18.999892+07:00',
}

const OTHER_ENTRY: LogEntry = {
  ...NOISE_ENTRY,
  host: 'default-deny.sbxstudio.invalid:443',
  count: 4,
}

function sandbox(name: string): SandboxSummary {
  return {
    name,
    id: `${name}-id`,
    agent: 'shell',
    status: 'stopped',
    lastUsedAt: '2026-12-14T10:00:00.000Z',
    mounts: [],
    workspaces: [],
    createdAt: '2026-12-14T09:00:00.000Z',
    detached: false,
    cpus: null,
    memory: null,
    memoryMib: null,
  }
}

function settings(overrides: Partial<Settings> = {}): Settings {
  return {
    version: 1,
    language: 'auto',
    theme: 'system',
    accent: 'blue',
    libraries: [],
    currentLibrary: null,
    workspacesRoot: null,
    serverPort: 0,
    shell: { autostart: false, closeToTray: true },
    logging: { level: 'info', retentionDays: 30, maxOperations: 200 },
    hiddenHosts: [],
    advancedMode: false,
    simpleInterface: false,
    daemonAutoStart: true,
    serverPasswordStore: 'keyring',
    // Системные уведомления о запросах доступа (T-3.2.1): по умолчанию выключено
    approvalSystemNotifications: false,
    demo: false,
    onboarding: {},
    ...overrides,
  }
}

function profileView(extraAllow: string[] = []): ProfileView {
  const sandboxName = 'sbxstudio-probe-net'
  return {
    profile: {
      schema: 1,
      id: 'probe-profile',
      title: 'Probe profile',
      library: null,
      image: 'opencode',
      imageVersion: null,
      sandbox: {
        name: sandboxName,
        mode: 'server',
        workspaces: { primary: null, additional: [] },
        resources: { cpus: null, memory: null },
        env: {},
        ports: [],
        skills: null,
        clone: false,
        ephemeral: false,
      },
      network: { extraAllow },
      provider: null,
      launch: {
        buildIfMissing: true,
        openClient: 'browser',
        desktopApp: null,
        workspaceLink: true,
      },
      server: { port: 4096 },
      autostart: false,
    },
    sandbox: null,
    address: null,
  }
}

function operation(id = 'op-rule'): Operation {
  return {
    id,
    type: 'policy.rule',
    status: 'succeeded',
    title: { code: 'op.policy.rule', params: {} },
    object: 'sbxstudio-probe-net',
    queueClass: 'sandbox:sbxstudio-probe-net',
    createdAt: '2026-12-16T10:00:00.000Z',
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt: '2026-12-16T10:00:01.000Z',
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function logView(showHidden: boolean): PolicyLogView {
  return {
    allowed: [],
    blocked: showHidden
      ? [PROBE_ENTRY, NOISE_ENTRY, OTHER_ENTRY]
      : [PROBE_ENTRY, OTHER_ENTRY],
    hiddenCount: 7847,
  }
}

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <BlockedLogPanel />
      </QueryClientProvider>
    ),
  })
  const imagesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/images',
    component: () => <div>Редактор образа</div>,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([imagesRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return router
}

function mockBase(
  options: {
    demo?: boolean
    hiddenHosts?: string[]
    profiles?: ProfileView[]
  } = {},
) {
  vi.spyOn(api, 'listSandboxes').mockResolvedValue([sandbox('dotnet10')])
  vi.spyOn(api, 'systemStatus').mockResolvedValue({
    demo: options.demo ?? false,
  } as SystemStatus)
  vi.spyOn(api, 'getSettings').mockResolvedValue(
    settings({ hiddenHosts: options.hiddenHosts ?? [] }),
  )
  vi.spyOn(api, 'listProfiles').mockResolvedValue({
    profiles: options.profiles ?? [],
    unreadableFiles: [],
  })
  const logSpy = vi
    .spyOn(api, 'getNetworkLog')
    .mockImplementation(async (query?: NetworkLogQuery) =>
      logView(query?.showHidden ?? false),
    )
  vi.spyOn(api, 'getOperation').mockResolvedValue(operation())
  return { logSpy }
}

beforeEach(() => {
  vi.restoreAllMocks()
})

afterEach(async () => {
  await i18n.changeLanguage('ru')
})

describe('BlockedLogPanel — журнал, фильтр и шум', () => {
  it('показывает записи, фильтрует по тексту и переключает скрытые', async () => {
    const user = userEvent.setup()
    const { logSpy } = mockBase()
    renderPanel()

    expect(await screen.findByText('example.com:443')).toBeInTheDocument()
    expect(
      screen.getByText('default-deny.sbxstudio.invalid:443'),
    ).toBeInTheDocument()
    expect(screen.queryByText('0.0.0.0:4096')).not.toBeInTheDocument()

    // Колонки журнала на месте: песочница, число обращений, первое и последнее время
    for (const column of [
      'Хост',
      'Песочница',
      'Обращений',
      'Первое время',
      'Последнее время',
      'Действия',
    ]) {
      expect(
        screen.getByRole('columnheader', { name: column }),
      ).toBeInTheDocument()
    }

    const filter = screen.getByLabelText('Фильтр по тексту')
    await user.type(filter, 'example.com')
    expect(screen.getByText('example.com:443')).toBeInTheDocument()
    expect(
      screen.queryByText('default-deny.sbxstudio.invalid:443'),
    ).not.toBeInTheDocument()
    await user.clear(filter)
    await user.type(filter, 'default-deny')
    expect(
      screen.getByText('default-deny.sbxstudio.invalid:443'),
    ).toBeInTheDocument()
    expect(screen.queryByText('example.com:443')).not.toBeInTheDocument()
    await user.clear(filter)

    const toggle = screen.getByRole('switch', {
      name: /Показать скрытые \(7847\)/,
    })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    await user.click(toggle)

    await waitFor(() =>
      expect(
        logSpy.mock.calls.some(([query]) => query?.showHidden === true),
      ).toBe(true),
    )
    expect(await screen.findByText('0.0.0.0:4096')).toBeInTheDocument()
    expect(toggle).toHaveAttribute('aria-checked', 'true')
  })

  it('пустое состояние с действием «Обновить»', async () => {
    mockBase()
    vi.spyOn(api, 'getNetworkLog').mockResolvedValue({
      allowed: [],
      blocked: [],
      hiddenCount: 0,
    })
    renderPanel()
    expect(
      await screen.findByText('Журнал отсечённых пуст'),
    ).toBeInTheDocument()
    expect(
      screen.getAllByRole('button', { name: 'Обновить' }).length,
    ).toBeGreaterThan(0)
  })
})

describe('BlockedLogPanel — действия из журнала', () => {
  it('«Разрешить этой песочнице» подаёт операцию policy.rule с хостом строки', async () => {
    const user = userEvent.setup()
    mockBase()
    const create = vi
      .spyOn(api, 'createSandboxRule')
      .mockResolvedValue(operation('op-allow'))
    renderPanel()

    const row = (await screen.findByText('example.com:443')).closest('tr')
    expect(row).not.toBeNull()
    await user.click(
      within(row as HTMLElement).getByRole('button', { name: 'Разрешить…' }),
    )
    await user.click(await screen.findByRole('button', { name: 'Применить' }))

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith('sbxstudio-probe-net', {
        decision: 'allow',
        resources: ['example.com:443'],
      }),
    )
  })

  it('«Добавить в образ» дописывает network.allow и предлагает пересборку', async () => {
    const user = userEvent.setup()
    mockBase()
    const summaries: DocumentSummary[] = [
      {
        id: 'opencode',
        title: 'OpenCode',
        hash: 'h1',
        modifiedAt: '2026-12-14T10:00:00.000Z',
      },
    ]
    const envelope: DocumentEnvelope = {
      document: {
        schema: 1,
        title: 'OpenCode',
        version: '0.1.0',
        agent: { kind: 'shell' },
        tools: [],
        network: { groups: [], allow: [], deny: [], hostServices: [] },
        env: {},
        certificates: [],
        provider: null,
        server: { autostart: true, port: 4096 },
        instructions: null,
      },
      hash: 'h1',
      modifiedAt: '2026-12-14T10:00:00.000Z',
    }
    vi.spyOn(api, 'listImages').mockResolvedValue(summaries)
    const read = vi.spyOn(api, 'readImage').mockResolvedValue(envelope)
    const save = vi.spyOn(api, 'saveImage').mockResolvedValue({
      ...envelope,
      hash: 'h2',
    })
    const router = renderPanel()

    const row = (await screen.findByText('example.com:443')).closest('tr')
    await user.click(
      within(row as HTMLElement).getByRole('button', { name: 'Разрешить…' }),
    )
    await user.click(await screen.findByLabelText('В образ (нужна пересборка)'))
    await user.selectOptions(await screen.findByLabelText('Образ'), 'opencode')
    await user.click(screen.getByRole('button', { name: 'Применить' }))

    await waitFor(() => expect(read).toHaveBeenCalledWith('opencode'))
    await waitFor(() => expect(save).toHaveBeenCalled())
    const [savedId, savedDoc, savedHash] = save.mock.calls[0] as [
      string,
      { network: { allow: string[] } },
      string | undefined,
    ]
    expect(savedId).toBe('opencode')
    expect(savedDoc.network.allow).toEqual(['example.com:443'])
    expect(savedHash).toBe('h1')
    expect(await screen.findByText(/Образ изменён/)).toBeInTheDocument()
    const editorLink = screen.getByRole('link', {
      name: 'Открыть редактор образа',
    })
    expect(editorLink).toHaveAttribute('href', '/images?image=opencode')
    // Переход клиентский: редактор открывается без перезагрузки страницы
    await user.click(editorLink)
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/images')
      expect(router.state.location.search).toEqual({ image: 'opencode' })
    })
  })

  it('«Добавить в группу» дописывает хост в список группы', async () => {
    const user = userEvent.setup()
    mockBase()
    vi.spyOn(api, 'listNetworkGroups').mockResolvedValue([
      {
        id: 'opencode',
        title: 'OpenCode',
        hash: 'g1',
        modifiedAt: '2026-12-14T10:00:00.000Z',
      },
    ])
    vi.spyOn(api, 'readNetworkGroup').mockResolvedValue({
      document: {
        schema: 1,
        title: 'OpenCode',
        hosts: ['opencode.ai:443'],
        comment: null,
        probe: null,
      },
      hash: 'g1',
      modifiedAt: '2026-12-14T10:00:00.000Z',
    })
    const save = vi.spyOn(api, 'saveNetworkGroup').mockResolvedValue({
      document: { schema: 1, title: 'OpenCode', hosts: ['opencode.ai:443'] },
      hash: 'g2',
      modifiedAt: '2026-12-14T10:00:00.000Z',
    })
    renderPanel()

    const row = (await screen.findByText('example.com:443')).closest('tr')
    await user.click(
      within(row as HTMLElement).getByRole('button', { name: 'Разрешить…' }),
    )
    await user.click(await screen.findByLabelText('В сетевую группу'))
    await user.selectOptions(
      await screen.findByLabelText('Сетевая группа'),
      'opencode',
    )
    await user.click(screen.getByRole('button', { name: 'Применить' }))

    await waitFor(() => expect(save).toHaveBeenCalled())
    const [groupId, document, hash] = save.mock.calls[0] as [
      string,
      { hosts: string[] },
      string | undefined,
    ]
    expect(groupId).toBe('opencode')
    expect(document.hosts).toEqual(['opencode.ai:443', 'example.com:443'])
    expect(hash).toBe('g1')
  })

  it('«Скрыть хост всегда» пишет hiddenHosts в настройки, «Показать в журнале» возвращает', async () => {
    const user = userEvent.setup()
    mockBase()
    const patch = vi
      .spyOn(api, 'patchSettings')
      .mockResolvedValue(settings({ hiddenHosts: ['example.com:443'] }))
    renderPanel()

    const row = (await screen.findByText('example.com:443')).closest('tr')
    await user.click(
      within(row as HTMLElement).getByRole('button', {
        name: 'Скрыть хост всегда',
      }),
    )

    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith({
        hiddenHosts: ['example.com:443'],
      }),
    )
    expect(
      await screen.findByText(/Хост example\.com:443 скрыт в журнале/),
    ).toBeInTheDocument()

    // После скрытия хост показывается только по переключателю и возвращается
    expect(
      within(row as HTMLElement).getByRole('button', {
        name: 'Показать в журнале',
      }),
    ).toBeInTheDocument()
    await user.click(
      within(row as HTMLElement).getByRole('button', {
        name: 'Показать в журнале',
      }),
    )
    await waitFor(() => expect(patch).toHaveBeenCalledWith({ hiddenHosts: [] }))
    expect(
      await screen.findByText(/Хост example\.com:443 снова виден в журнале/),
    ).toBeInTheDocument()
  })

  it('уведомление о скрытом хосте закрывается кнопкой', async () => {
    const user = userEvent.setup()
    mockBase()
    const patch = vi
      .spyOn(api, 'patchSettings')
      .mockResolvedValue(settings({ hiddenHosts: ['example.com:443'] }))
    renderPanel()

    const row = (await screen.findByText('example.com:443')).closest('tr')
    await user.click(
      within(row as HTMLElement).getByRole('button', {
        name: 'Скрыть хост всегда',
      }),
    )
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith({
        hiddenHosts: ['example.com:443'],
      }),
    )
    const notice = await screen.findByText(
      /Хост example\.com:443 скрыт в журнале/,
    )
    const box = notice.closest('[role="status"]')
    if (!box) throw new Error('no notice')
    await user.click(
      within(box as HTMLElement).getByRole('button', { name: 'Закрыть' }),
    )
    expect(
      screen.queryByText(/Хост example\.com:443 скрыт в журнале/),
    ).not.toBeInTheDocument()
  })

  it('уведомление о скрытом хосте гаснет само через 8 секунд', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout'],
      shouldAdvanceTime: true,
    })
    try {
      const user = userEvent.setup({
        advanceTimers: vi.advanceTimersByTime,
      })
      mockBase()
      vi.spyOn(api, 'patchSettings').mockResolvedValue(
        settings({ hiddenHosts: ['example.com:443'] }),
      )
      renderPanel()

      const row = (await screen.findByText('example.com:443')).closest('tr')
      await user.click(
        within(row as HTMLElement).getByRole('button', {
          name: 'Скрыть хост всегда',
        }),
      )
      expect(
        await screen.findByText(/Хост example\.com:443 скрыт в журнале/),
      ).toBeInTheDocument()

      act(() => {
        vi.advanceTimersByTime(8_000)
      })
      expect(
        screen.queryByText(/Хост example\.com:443 скрыт в журнале/),
      ).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('не-API сбой скрытия хоста показывает карточку с причиной', async () => {
    const user = userEvent.setup()
    mockBase()
    vi.spyOn(api, 'patchSettings').mockRejectedValue(new Error('network down'))
    renderPanel()

    const row = (await screen.findByText('example.com:443')).closest('tr')
    await user.click(
      within(row as HTMLElement).getByRole('button', {
        name: 'Скрыть хост всегда',
      }),
    )

    expect(
      await screen.findByText('Не удалось изменить фильтр шума'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
  })

  it('фильтр по песочнице передаёт её в запрос журнала', async () => {
    const user = userEvent.setup()
    const { logSpy } = mockBase()
    renderPanel()
    await screen.findByText('example.com:443')

    await user.selectOptions(screen.getByLabelText('Песочница'), 'dotnet10')
    await waitFor(() =>
      expect(
        logSpy.mock.calls.some(([query]) => query?.sandbox === 'dotnet10'),
      ).toBe(true),
    )
  })

  it('«Копировать» в строке (общий CopyableRow) кладёт хост в буфер обмена', async () => {
    const user = userEvent.setup()
    mockBase()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    renderPanel()

    const row = (await screen.findByText('example.com:443')).closest('tr')
    await user.click(
      within(row as HTMLElement).getByRole('button', {
        name: 'Копировать',
      }),
    )

    expect(writeText).toHaveBeenCalledWith('example.com:443')
    expect(await screen.findByText('Скопировано')).toBeInTheDocument()
  })

  it('строка журнала открывает карточку причины с клавиатуры (Enter и Space)', async () => {
    const user = userEvent.setup()
    mockBase()
    renderPanel()

    const row = (await screen.findByText('example.com:443')).closest(
      'tr',
    ) as HTMLElement
    row.focus()
    expect(row).toHaveFocus()
    await user.keyboard('{Enter}')
    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText(/Хост example\.com:443 отсечён/),
    ).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Отмена' }))

    row.focus()
    await user.keyboard(' ')
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })

  it('«Добавить в образ» в строке сразу открывает диалог с областью образа', async () => {
    const user = userEvent.setup()
    mockBase()
    const summaries: DocumentSummary[] = [
      {
        id: 'opencode',
        title: 'OpenCode',
        hash: 'h1',
        modifiedAt: '2026-12-14T10:00:00.000Z',
      },
    ]
    const envelope: DocumentEnvelope = {
      document: {
        schema: 1,
        title: 'OpenCode',
        version: '0.1.0',
        agent: { kind: 'shell' },
        tools: [],
        network: { groups: [], allow: [], deny: [], hostServices: [] },
        env: {},
        certificates: [],
        provider: null,
        server: { autostart: true, port: 4096 },
        instructions: null,
      },
      hash: 'h1',
      modifiedAt: '2026-12-14T10:00:00.000Z',
    }
    vi.spyOn(api, 'listImages').mockResolvedValue(summaries)
    vi.spyOn(api, 'readImage').mockResolvedValue(envelope)
    const save = vi.spyOn(api, 'saveImage').mockResolvedValue({
      ...envelope,
      hash: 'h2',
    })
    renderPanel()

    const row = (await screen.findByText('example.com:443')).closest('tr')
    await user.click(
      within(row as HTMLElement).getByRole('button', {
        name: 'Добавить в образ',
      }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Разрешить хост example.com:443',
    })
    expect(
      within(dialog).getByLabelText('В образ (нужна пересборка)'),
    ).toBeChecked()
    await user.selectOptions(
      await within(dialog).findByLabelText('Образ'),
      'opencode',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Применить' }))
    await waitFor(() => expect(save).toHaveBeenCalled())
  })

  it('«Добавить в группу» в строке сразу открывает выбор группы', async () => {
    const user = userEvent.setup()
    mockBase()
    vi.spyOn(api, 'listNetworkGroups').mockResolvedValue([
      {
        id: 'opencode',
        title: 'OpenCode',
        hash: 'g1',
        modifiedAt: '2026-12-14T10:00:00.000Z',
      },
    ])
    vi.spyOn(api, 'readNetworkGroup').mockResolvedValue({
      document: {
        schema: 1,
        title: 'OpenCode',
        hosts: ['opencode.ai:443'],
        comment: null,
        probe: null,
      },
      hash: 'g1',
      modifiedAt: '2026-12-14T10:00:00.000Z',
    })
    const save = vi.spyOn(api, 'saveNetworkGroup').mockResolvedValue({
      document: { schema: 1, title: 'OpenCode', hosts: ['opencode.ai:443'] },
      hash: 'g2',
      modifiedAt: '2026-12-14T10:00:00.000Z',
    })
    renderPanel()

    const row = (await screen.findByText('example.com:443')).closest('tr')
    await user.click(
      within(row as HTMLElement).getByRole('button', {
        name: 'Добавить в группу',
      }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Разрешить хост example.com:443',
    })
    expect(within(dialog).getByLabelText('В сетевую группу')).toBeChecked()
    await user.selectOptions(
      await within(dialog).findByLabelText('Сетевая группа'),
      'opencode',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Применить' }))
    await waitFor(() => expect(save).toHaveBeenCalled())
  })

  it('хост уже в образе: файл не переписывается, при изменённых правилах — предложение пересборки', async () => {
    const user = userEvent.setup()
    mockBase()
    const summaries: DocumentSummary[] = [
      {
        id: 'opencode',
        title: 'OpenCode',
        hash: 'h1',
        modifiedAt: '2026-12-14T10:00:00.000Z',
      },
    ]
    const envelope: DocumentEnvelope = {
      document: {
        schema: 1,
        title: 'OpenCode',
        version: '0.1.0',
        agent: { kind: 'shell' },
        tools: [],
        network: {
          groups: [],
          allow: ['example.com:443'],
          deny: [],
          hostServices: [],
        },
        env: {},
        certificates: [],
        provider: null,
        server: { autostart: true, port: 4096 },
        instructions: null,
      },
      hash: 'h1',
      modifiedAt: '2026-12-14T10:00:00.000Z',
    }
    vi.spyOn(api, 'listImages').mockResolvedValue(summaries)
    vi.spyOn(api, 'readImage').mockResolvedValue(envelope)
    const save = vi.spyOn(api, 'saveImage').mockResolvedValue(envelope)
    const imageState: ImageState = {
      id: 'opencode',
      version: '0.1.0',
      built: true,
      outdated: true,
      changedInputs: ['image'],
      lastBuiltAt: '2026-12-14T10:00:00.000Z',
      report: null,
      references: { profiles: [], sandboxes: [], tars: [], templates: [] },
    }
    vi.spyOn(api, 'readImageState').mockResolvedValue(imageState)
    const router = renderPanel()

    const row = (await screen.findByText('example.com:443')).closest('tr')
    await user.click(
      within(row as HTMLElement).getByRole('button', {
        name: 'Разрешить…',
      }),
    )
    await user.click(await screen.findByLabelText('В образ (нужна пересборка)'))
    await user.selectOptions(await screen.findByLabelText('Образ'), 'opencode')
    await user.click(screen.getByRole('button', { name: 'Применить' }))

    const dialog = await screen.findByRole('dialog', {
      name: 'Хост уже в образе',
    })
    expect(
      within(dialog).getByText('Хост уже есть в образе opencode.'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Правила образа изменены — соберите образ заново.',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('link', { name: 'Открыть редактор образа' }),
    ).toHaveAttribute('href', '/images?image=opencode')
    expect(save).not.toHaveBeenCalled()

    dialog.focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/images')
      expect(router.state.location.search).toEqual({ image: 'opencode' })
    })
  })

  it('хост уже в образе и правила не менялись: только сообщение без пересборки', async () => {
    const user = userEvent.setup()
    mockBase()
    const summaries: DocumentSummary[] = [
      {
        id: 'opencode',
        title: 'OpenCode',
        hash: 'h1',
        modifiedAt: '2026-12-14T10:00:00.000Z',
      },
    ]
    const envelope: DocumentEnvelope = {
      document: {
        schema: 1,
        title: 'OpenCode',
        version: '0.1.0',
        agent: { kind: 'shell' },
        tools: [],
        network: {
          groups: [],
          allow: ['example.com:443'],
          deny: [],
          hostServices: [],
        },
        env: {},
        certificates: [],
        provider: null,
        server: { autostart: true, port: 4096 },
        instructions: null,
      },
      hash: 'h1',
      modifiedAt: '2026-12-14T10:00:00.000Z',
    }
    vi.spyOn(api, 'listImages').mockResolvedValue(summaries)
    vi.spyOn(api, 'readImage').mockResolvedValue(envelope)
    const save = vi.spyOn(api, 'saveImage').mockResolvedValue(envelope)
    const imageState: ImageState = {
      id: 'opencode',
      version: '0.1.0',
      built: true,
      outdated: false,
      changedInputs: [],
      lastBuiltAt: '2026-12-14T10:00:00.000Z',
      report: null,
      references: { profiles: [], sandboxes: [], tars: [], templates: [] },
    }
    vi.spyOn(api, 'readImageState').mockResolvedValue(imageState)
    const router = renderPanel()

    const row = (await screen.findByText('example.com:443')).closest('tr')
    await user.click(
      within(row as HTMLElement).getByRole('button', {
        name: 'Разрешить…',
      }),
    )
    await user.click(await screen.findByLabelText('В образ (нужна пересборка)'))
    await user.selectOptions(await screen.findByLabelText('Образ'), 'opencode')
    await user.click(screen.getByRole('button', { name: 'Применить' }))

    const dialog = await screen.findByRole('dialog', {
      name: 'Хост уже в образе',
    })
    expect(
      within(dialog).getByText('Хост уже есть в образе opencode.'),
    ).toBeInTheDocument()
    expect(
      within(dialog).queryByText(
        'Правила образа изменены — соберите образ заново.',
      ),
    ).not.toBeInTheDocument()
    expect(
      within(dialog).queryByRole('link', { name: 'Открыть редактор образа' }),
    ).not.toBeInTheDocument()
    expect(save).not.toHaveBeenCalled()

    dialog.focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(router.state.location.pathname).toBe('/')
    expect(
      screen.getByRole('dialog', { name: 'Хост уже в образе' }),
    ).toBeInTheDocument()
  })

  it('в демо-режиме действие «Разрешить» недоступно с объяснением', async () => {
    mockBase({ demo: true })
    renderPanel()

    expect(
      await screen.findByText(/Демо-режим: правила не меняются/),
    ).toBeInTheDocument()
    const allowButtons = screen.getAllByRole('button', { name: 'Разрешить…' })
    expect(allowButtons.length).toBeGreaterThan(0)
    expect(allowButtons[0]).toBeDisabled()
  })

  it('клик по строке открывает карточку причины (SC-13)', async () => {
    const user = userEvent.setup()
    mockBase()
    renderPanel()

    await user.click(await screen.findByText('example.com:443'))

    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText(
        'Причина: нет разрешающего правила (запрет по умолчанию)',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Применить' }),
    ).toBeEnabled()
  })

  it('в демо-режиме карточка причины открывается кликом по строке, «Применить» выключена', async () => {
    const user = userEvent.setup()
    mockBase({ demo: true })
    renderPanel()

    await user.click(await screen.findByText('example.com:443'))

    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText(/Хост example\.com:443 отсечён/),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Применить' }),
    ).toBeDisabled()
  })

  it('без sbx показывает объяснение вместо ошибки журнала', async () => {
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([])
    vi.spyOn(api, 'systemStatus').mockResolvedValue({
      demo: false,
      sbx: null,
      warning: { code: 'sbx.not_found', params: {} },
    } as SystemStatus)
    vi.spyOn(api, 'getSettings').mockResolvedValue(settings())
    vi.spyOn(api, 'getNetworkLog').mockRejectedValue(
      new ApiError(503, {
        code: 'system.no_sbx',
        params: {},
        technical: 'sbx client is unavailable',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderPanel()

    expect(
      await screen.findByText('sbx не найден на этой машине'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Открыть мастер первого запуска' }),
    ).toBeInTheDocument()
    expect(screen.queryByText('system.no_sbx')).not.toBeInTheDocument()
  })

  it('при недоступном демоне показывает объяснение и «Доктора» вместо сырой ошибки CLI', async () => {
    const daemonCheck: HealthCheck = {
      id: 'daemon',
      status: 'fail',
      detail: { code: 'health.detail.daemon_down', params: {} },
      problem: {
        code: 'health.problem.daemon_down',
        params: { state: 'stopped' },
      },
      action: { code: 'health.action.start_daemon', params: {} },
      diagnoseId: 'daemon',
    }
    const health: EnvironmentHealth = {
      checkedAt: '2026-12-16T10:00:00.000Z',
      cached: false,
      sbx: {
        found: true,
        path: 'C:/tools/sbx.exe',
        clientVersion: 'v0.56.0',
        daemonState: 'stopped',
        daemonVersion: 'v0.56.0',
        verified: true,
        verifiedRange: '0.55.2-0.56.0',
      },
      checks: [daemonCheck],
      summary: { ok: 0, warn: 0, fail: 1, unknown: 0, skipped: 0 },
    }
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([sandbox('dotnet10')])
    vi.spyOn(api, 'systemStatus').mockResolvedValue({
      demo: false,
      sbx: {
        clientVersion: 'v0.56.0',
        serverVersion: 'v0.56.0',
        daemonState: 'stopped',
      },
      warning: null,
    } as SystemStatus)
    vi.spyOn(api, 'getHealth').mockResolvedValue(health)
    vi.spyOn(api, 'getSettings').mockResolvedValue(settings())
    vi.spyOn(api, 'getNetworkLog').mockRejectedValue(
      new ApiError(503, {
        code: 'sbx.command_failed',
        params: { exitCode: 1 },
        technical: 'sbx failed',
        details: [],
        hints: [],
        output: '',
      }),
    )
    vi.spyOn(api, 'getOperation').mockResolvedValue(operation())
    renderPanel()

    expect(await screen.findByText('Демон sbx не отвечает')).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Открыть Доктора' }),
    ).toHaveAttribute('href', '/diagnostics')
    expect(screen.queryByText('sbx.command_failed')).not.toBeInTheDocument()
  })
})

describe('BlockedLogPanel — «Разрешить и запомнить» (FR-PRF-15)', () => {
  it('подаёт правило и дописывает хост в network.extraAllow профиля', async () => {
    const user = userEvent.setup()
    mockBase({ profiles: [profileView()] })
    const create = vi
      .spyOn(api, 'createSandboxRule')
      .mockResolvedValue(operation('op-allow-remember'))
    const update = vi
      .spyOn(api, 'updateProfile')
      .mockResolvedValue(profileView(['example.com:443']))
    renderPanel()

    const row = (await screen.findByText('example.com:443')).closest('tr')
    expect(row).not.toBeNull()
    await user.click(
      within(row as HTMLElement).getByRole('button', {
        name: 'Разрешить и запомнить',
      }),
    )

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith('sbxstudio-probe-net', {
        decision: 'allow',
        resources: ['example.com:443'],
      }),
    )
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(
        'probe-profile',
        expect.objectContaining({
          id: 'probe-profile',
          image: 'opencode',
          network: { extraAllow: ['example.com:443'] },
        }),
      ),
    )
    expect(
      await screen.findByText(
        'Хост example.com:443 разрешён и запомнен в профиле — правило действует при каждом запуске.',
      ),
    ).toBeInTheDocument()
  })

  it('выключена без профиля и объясняет, что запоминать негде', async () => {
    mockBase({ profiles: [] })
    renderPanel()

    const row = (await screen.findByText('example.com:443')).closest('tr')
    const button = within(row as HTMLElement).getByRole('button', {
      name: 'Разрешить и запомнить',
    })
    await waitFor(() => expect(button).toBeDisabled())
    expect(button).toHaveAttribute(
      'title',
      'Песочница создана вне профиля — запомнить правило негде',
    )
  })

  it('не дублирует хост: уже запомненный показывает «Уже запомнено»', async () => {
    mockBase({ profiles: [profileView(['example.com:443'])] })
    const update = vi.spyOn(api, 'updateProfile')
    renderPanel()

    const row = (await screen.findByText('example.com:443')).closest('tr')
    const button = await within(row as HTMLElement).findByRole('button', {
      name: 'Уже запомнено',
    })
    expect(button).toBeDisabled()
    expect(update).not.toHaveBeenCalled()
  })

  it('ошибка запоминания не откатывает разрешение песочницы', async () => {
    const user = userEvent.setup()
    mockBase({ profiles: [profileView()] })
    const create = vi
      .spyOn(api, 'createSandboxRule')
      .mockResolvedValue(operation('op-allow-remember'))
    vi.spyOn(api, 'updateProfile').mockRejectedValue(
      new ApiError(400, {
        code: 'request.invalid',
        params: {},
        technical: 'bad request',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderPanel()

    const row = (await screen.findByText('example.com:443')).closest('tr')
    await user.click(
      within(row as HTMLElement).getByRole('button', {
        name: 'Разрешить и запомнить',
      }),
    )

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith('sbxstudio-probe-net', {
        decision: 'allow',
        resources: ['example.com:443'],
      }),
    )
    expect(
      await screen.findByText(
        /Правило для песочницы разрешено, но в профиль не записано/,
      ),
    ).toBeInTheDocument()
    expect(
      await screen.findByText('Не удалось запомнить хост в профиле'),
    ).toBeInTheDocument()
  })
})

describe('BlockedLogPanel — режим сотрудника (FR-NAV-05)', () => {
  it('скрывает «Добавить в образ» и «Добавить в группу» в строке журнала', async () => {
    mockBase()
    vi.spyOn(api, 'getSettings').mockResolvedValue(
      settings({ simpleInterface: true }),
    )
    renderPanel()

    expect(await screen.findByText('example.com:443')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Добавить в образ' }),
    ).toBeNull()
    expect(
      screen.queryByRole('button', { name: 'Добавить в группу' }),
    ).toBeNull()
    expect(
      screen.getAllByRole('button', { name: /Разрешить/ }).length,
    ).toBeGreaterThan(0)
  })
})
