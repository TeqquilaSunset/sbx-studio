// Тесты списка песочниц (SC-05, T-2.5.2, T-2.5.5, T-2.5.9, T-2.5.10,
// T-3.12.22): колонки (две даты в одной ячейке, папки числом), фильтры и
// поиск, пустое состояние, сопоставление образов с шаблонами, действия в
// строке (главная кнопка и меню «Ещё») по классам опасности (перезапуск —
// подтверждение, удаление — ввод имени для рабочей песочницы, системная
// защита без разрешённых опасных действий), перечитывание списка после
// операции и демо-режим с одним пояснением над таблицей.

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
  SandboxSummary,
  Settings,
  SystemStatus,
  TemplateView,
} from '@/shared/api/contracts'
import { resetMockSettings } from '@/shared/api/mock/mock-api'
import { formatDate, formatDateTime } from '@/shared/lib/format'

import { SandboxesList } from './SandboxesList'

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
    name: 'dotnet10',
    id: 'sbx-1',
    agent: 'shell',
    status: 'stopped',
    lastUsedAt: '2026-12-13T20:29:06Z',
    mounts: [],
    workspaces: ['C:/work/proj'],
    createdAt: '2026-12-13T14:57:23Z',
    detached: true,
    cpus: 2,
    memory: '2g',
    memoryMib: 2048,
    ...overrides,
  }
}

function template(
  reference: string,
  images: string[],
  sandboxes: string[],
): TemplateView {
  const [repository, tag] = reference.split(':')
  return {
    reference,
    repository: repository ?? reference,
    tag: tag ?? '',
    digest: `sha256:${reference}`,
    size: 100,
    flavor: null,
    createdAt: '2026-12-16T09:00:00Z',
    images,
    sandboxes,
  }
}

function operation(
  id: string,
  type: string,
  titleCode: string,
  name: string,
): Operation {
  return {
    id,
    type,
    status: 'succeeded',
    title: { code: titleCode, params: { name } },
    object: name,
    queueClass: type === 'sandbox.create' ? null : `sandbox:${name}`,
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

function renderList() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <SandboxesList />
      </QueryClientProvider>
    ),
  })
  const routes = [
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/sandboxes/$name',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/runs/new',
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
      path: '/settings',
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
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return { client, router }
}

function mockBase(
  sandboxes: SandboxSummary[],
  options: { demo?: boolean; advancedMode?: boolean } = {},
) {
  vi.spyOn(api, 'systemStatus').mockResolvedValue(
    status({ demo: options.demo ?? false }),
  )
  vi.spyOn(api, 'getSettings').mockResolvedValue({
    advancedMode: options.advancedMode ?? false,
  } as Settings)
  const list = vi.spyOn(api, 'listSandboxes').mockResolvedValue(sandboxes)
  vi.spyOn(api, 'listTemplates').mockResolvedValue([
    template('docker.io/library/dotnet10:1.0.0', ['dotnet10'], ['dotnet10']),
    template('docker.io/library/other:1.0.0', [], ['sbx-kit-builder']),
  ])
  const ports = vi
    .spyOn(api, 'listSandboxPorts')
    .mockImplementation(async (name) =>
      name === 'dotnet10'
        ? [
            {
              hostIp: '127.0.0.1',
              hostPort: 4096,
              sandboxPort: 4096,
              protocol: 'tcp4',
              inactive: true,
            },
          ]
        : [],
    )
  return { list, ports }
}

const THREE: SandboxSummary[] = [
  summary({
    name: 'dotnet10',
    agent: 'shell',
    status: 'stopped',
    workspaces: ['C:/work/proj'],
  }),
  summary({
    name: 'web',
    agent: 'opencode',
    status: 'running',
    workspaces: [],
    mounts: [],
    cpus: null,
    memory: null,
    memoryMib: null,
  }),
  summary({
    name: 'sbx-kit-builder',
    agent: 'sbx-kit-builder',
    status: 'stopped',
    workspaces: [],
    mounts: [],
    cpus: 4,
    memory: '8192m',
    memoryMib: 8192,
  }),
]

async function findRow(name: string): Promise<HTMLElement> {
  let row: HTMLElement | null = null
  await waitFor(() => {
    row = document.querySelector<HTMLElement>(`[data-sandbox-name="${name}"]`)
    expect(row).not.toBeNull()
  })
  if (!row) throw new Error(`no row ${name}`)
  return row
}

beforeEach(() => {
  resetMockSettings()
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
})

afterEach(async () => {
  vi.restoreAllMocks()
  resetMockSettings()
  await i18n.changeLanguage('ru')
})

describe('SandboxesList — таблица и фильтры', () => {
  it('показывает колонки, значения, сопоставление шаблонов и песочницу вне приложения', async () => {
    mockBase(THREE)
    renderList()

    expect(await screen.findByText('dotnet10')).toBeInTheDocument()
    for (const column of [
      'Имя',
      'Агент',
      'Состояние',
      'Образ или шаблон',
      'Порты',
      'Рабочие папки',
      'Ресурсы',
      'Даты',
      'Действия',
    ]) {
      expect(
        screen.getByRole('columnheader', { name: column }),
      ).toBeInTheDocument()
    }
    for (const removed of ['Создана', 'Последнее использование']) {
      expect(
        screen.queryByRole('columnheader', { name: removed }),
      ).not.toBeInTheDocument()
    }

    const dotnet = await findRow('dotnet10')
    expect(within(dotnet).getByText('остановлена')).toBeInTheDocument()
    expect(
      await within(dotnet).findByRole('link', {
        name: 'Открыть образ dotnet10',
      }),
    ).toHaveAttribute('href', '/images?image=dotnet10')
    expect(within(dotnet).getByText('1 папка')).toBeInTheDocument()
    expect(within(dotnet).getByTitle('C:/work/proj')).toBeInTheDocument()
    expect(within(dotnet).getByText(/2\s*CPU/)).toBeInTheDocument()
    expect(await within(dotnet).findByText('1')).toBeInTheDocument()

    // Действия строки: главная кнопка и меню «Ещё» в закреплённой колонке
    const more = within(dotnet).getByRole('button', { name: /^Ещё/ })
    expect(more).toBeInTheDocument()
    expect(
      within(dotnet).getByRole('button', { name: 'Запустить' }),
    ).toBeInTheDocument()
    const actionsCell = more.closest('td')
    expect(actionsCell).toHaveClass(
      'sticky',
      'right-0',
      'z-10',
      'bg-surface',
      'group-hover:bg-surface-2',
    )
    expect(screen.getByRole('columnheader', { name: 'Действия' })).toHaveClass(
      'sticky',
      'right-0',
      'z-10',
      'bg-surface',
    )

    const builder = await findRow('sbx-kit-builder')
    expect(within(builder).getByText('системная')).toBeInTheDocument()
    // Префикс реестра по умолчанию скрыт, полная ссылка шаблона — в подсказке
    // и скрытом описании для диктора
    const reference = within(builder).getByText('other:1.0.0')
    expect(reference).toBeInTheDocument()
    expect(reference.closest('[title]')).toHaveAttribute(
      'title',
      'docker.io/library/other:1.0.0',
    )
    expect(
      within(builder).getByText('docker.io/library/other:1.0.0'),
    ).toHaveClass('sr-only')
    expect(within(builder).getByText(/4\s*CPU/)).toBeInTheDocument()

    const web = await findRow('web')
    expect(within(web).getByText('вне приложения')).toBeInTheDocument()
    expect(within(web).getByText('работает')).toBeInTheDocument()
    expect(within(web).getAllByText('—').length).toBeGreaterThan(0)
  })

  it('длинное имя агента переносится, полное имя — в подсказке ячейки', async () => {
    mockBase([
      summary({
        name: 'web',
        agent: 'sbx-kit-builder',
        status: 'stopped',
        workspaces: [],
        mounts: [],
      }),
    ])
    renderList()
    const row = await findRow('web')
    const agent = within(row).getByText('sbx-kit-builder')
    expect(agent).toHaveClass('break-all')
    expect(agent).not.toHaveClass('truncate')
    expect(agent.closest('td')).toHaveAttribute('title', 'sbx-kit-builder')
  })

  it('показывает даты создания и последнего использования в одной ячейке', async () => {
    mockBase([
      summary({
        name: 'dotnet10',
        createdAt: '2026-12-13T14:57:23Z',
        lastUsedAt: '2026-12-14T20:29:06Z',
      }),
    ])
    renderList()
    const row = await findRow('dotnet10')
    // В ячейке — только даты двумя строками (время не обрезается на узкой
    // колонке); полное время — в подсказке ячейки. В дате между датой и
    // временем — неразрывный пробел: ищем по обычному
    const normalized = (value: string) => value.replace(/\s+/g, ' ')
    const createdDate = normalized(
      formatDate(new Date('2026-12-13T14:57:23Z'), { lang: 'ru' }),
    )
    const usedDate = normalized(
      formatDate(new Date('2026-12-14T20:29:06Z'), { lang: 'ru' }),
    )
    const createdCell = within(row).getByText(createdDate)
    const usedCell = within(row).getByText(usedDate)
    const cell = createdCell.closest('td')
    expect(cell).toBe(usedCell.closest('td'))
    expect(usedCell).toHaveClass('text-fg-muted')
    expect(within(cell as HTMLElement).getByText(/^Создана:/)).toHaveClass(
      'sr-only',
    )
    expect(
      within(cell as HTMLElement).getByText(/^Последнее использование:/),
    ).toHaveClass('sr-only')
    expect(normalized(cell?.getAttribute('title') ?? '')).toBe(
      `Создана: ${normalized(
        formatDateTime(new Date('2026-12-13T14:57:23Z'), { lang: 'ru' }),
      )} Последнее использование: ${normalized(
        formatDateTime(new Date('2026-12-14T20:29:06Z'), { lang: 'ru' }),
      )}`,
    )
  })

  it('рабочие папки показываются числом, полный список путей — в подсказке', async () => {
    mockBase([
      summary({
        name: 'dotnet10',
        workspaces: ['C:/work/proj', 'C:/work/libs'],
      }),
    ])
    renderList()
    const row = await findRow('dotnet10')
    const folders = within(row).getByText('2 папки')
    expect(folders.closest('td')).toHaveAttribute(
      'title',
      'C:/work/proj\nC:/work/libs',
    )
  })

  it('фильтрует по состоянию, агенту и имени; пустой результат сбрасывается', async () => {
    const user = userEvent.setup()
    mockBase(THREE)
    renderList()
    await screen.findByText('dotnet10')

    const search = screen.getByLabelText('Поиск по имени')
    await user.type(search, 'web')
    expect(await findRow('web')).toBeInTheDocument()
    expect(document.querySelector('[data-sandbox-name="dotnet10"]')).toBeNull()

    await user.clear(search)
    await user.selectOptions(screen.getByLabelText('Состояние'), 'running')
    expect(await findRow('web')).toBeInTheDocument()
    expect(document.querySelector('[data-sandbox-name="dotnet10"]')).toBeNull()

    await user.selectOptions(screen.getByLabelText('Состояние'), 'all')
    await user.selectOptions(screen.getByLabelText('Агент'), 'shell')
    expect(await findRow('dotnet10')).toBeInTheDocument()
    expect(document.querySelector('[data-sandbox-name="web"]')).toBeNull()

    await user.type(search, 'zzz')
    expect(await screen.findByText('Ничего не найдено')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Сбросить фильтры' }))
    expect(await findRow('web')).toBeInTheDocument()
  })

  it('пустой список показывает «Создать профиль и запустить» и ведёт в форму профиля', async () => {
    const user = userEvent.setup()
    mockBase([])
    const { router } = renderList()
    expect(await screen.findByText('Песочниц пока нет')).toBeInTheDocument()
    await user.click(
      screen.getAllByRole('button', {
        name: 'Создать профиль и запустить',
      })[0]!,
    )
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/runs/new')
      expect(router.state.location.search).toMatchObject({ launch: 1 })
    })
  })

  it('без sbx показывает объяснение окружения вместо ошибки', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(
      status({
        sbx: null,
        warning: { code: 'sbx.not_found', params: {} },
      }),
    )
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      advancedMode: false,
    } as Settings)
    vi.spyOn(api, 'listSandboxes').mockRejectedValue(
      new ApiError(503, {
        code: 'system.no_sbx',
        params: {},
        technical: 'no sbx',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderList()
    expect(
      await screen.findByText('sbx не найден на этой машине'),
    ).toBeInTheDocument()
  })
})

describe('SandboxesList — действия и классы опасности', () => {
  it('перезапуск требует подтверждения, затем запускает операцию', async () => {
    const user = userEvent.setup()
    mockBase([
      summary({
        name: 'web',
        status: 'running',
        workspaces: [],
        mounts: [],
      }),
    ])
    const restart = vi
      .spyOn(api, 'restartSandbox')
      .mockResolvedValue(
        operation('op-restart', 'sandbox.stop', 'op.sandbox.restart', 'web'),
      )
    const { router } = renderList()
    const row = await findRow('web')
    expect(
      within(row).getByRole('button', { name: 'Остановить' }),
    ).toBeInTheDocument()
    await user.click(within(row).getByRole('button', { name: /^Ещё/ }))
    const menu = await screen.findByRole('menu', {
      name: 'Действия с песочницей «web»',
    })
    await user.click(
      within(menu).getByRole('menuitem', { name: 'Перезапустить…' }),
    )
    const dialog = await screen.findByRole('dialog')
    expect(restart).not.toHaveBeenCalled()
    expect(
      within(dialog).getByText('Перезапустить песочницу web?'),
    ).toBeInTheDocument()
    await user.click(
      within(dialog).getByRole('button', { name: 'Перезапустить' }),
    )
    await waitFor(() => expect(restart).toHaveBeenCalledWith('web'))
    expect(
      await within(row).findByTestId('sandbox-operation-status'),
    ).toBeInTheDocument()

    // Пока операция отслеживается, в меню есть переход к её журналу
    await user.click(within(row).getByRole('button', { name: /^Ещё/ }))
    const secondMenu = await screen.findByRole('menu', {
      name: 'Действия с песочницей «web»',
    })
    await user.click(
      within(secondMenu).getByRole('menuitem', {
        name: 'Открыть журнал операции',
      }),
    )
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/operations/op-restart')
    })
  })

  it('удаление рабочей песочницы требует ввода имени и показывает перечень', async () => {
    const user = userEvent.setup()
    mockBase([
      summary({
        name: 'dotnet10',
        status: 'stopped',
        workspaces: ['C:/work/proj'],
      }),
    ])
    const remove = vi
      .spyOn(api, 'removeSandbox')
      .mockResolvedValue(
        operation(
          'op-remove',
          'sandbox.remove',
          'op.sandbox.remove',
          'dotnet10',
        ),
      )
    renderList()
    const row = await findRow('dotnet10')
    expect(
      within(row).getByRole('button', { name: 'Запустить' }),
    ).toBeInTheDocument()
    await user.click(within(row).getByRole('button', { name: /^Ещё/ }))
    const menu = await screen.findByRole('menu', {
      name: 'Действия с песочницей «dotnet10»',
    })
    expect(
      within(menu).queryByRole('menuitem', { name: 'Перезапустить…' }),
    ).not.toBeInTheDocument()
    await user.click(within(menu).getByRole('menuitem', { name: 'Удалить…' }))
    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText(/Установленные пакеты, личная настройка/),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(/Файлы рабочих папок \(1\) не затрагиваются/),
    ).toBeInTheDocument()

    const confirm = within(dialog).getByRole('button', { name: 'Удалить' })
    expect(confirm).toBeDisabled()
    const nameInput = within(dialog).getByLabelText(
      'Введите имя песочницы dotnet10 для подтверждения',
    )
    await user.type(nameInput, 'other')
    expect(confirm).toBeDisabled()
    await user.clear(nameInput)
    await user.type(nameInput, 'dotnet10')
    expect(confirm).toBeEnabled()
    await user.click(confirm)
    await waitFor(() =>
      expect(remove).toHaveBeenCalledWith('dotnet10', {
        confirmName: 'dotnet10',
      }),
    )
  })

  it('остановленная песочница без папок удаляется подтверждением без ввода имени', async () => {
    const user = userEvent.setup()
    mockBase([
      summary({
        name: 'web',
        status: 'stopped',
        workspaces: [],
        mounts: [],
      }),
    ])
    const remove = vi
      .spyOn(api, 'removeSandbox')
      .mockResolvedValue(
        operation('op-remove', 'sandbox.remove', 'op.sandbox.remove', 'web'),
      )
    renderList()
    const row = await findRow('web')
    await user.click(within(row).getByRole('button', { name: /^Ещё/ }))
    const menu = await screen.findByRole('menu', {
      name: 'Действия с песочницей «web»',
    })
    await user.click(within(menu).getByRole('menuitem', { name: 'Удалить…' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByRole('textbox')).not.toBeInTheDocument()
    const confirm = within(dialog).getByRole('button', { name: 'Удалить' })
    expect(confirm).toBeEnabled()
    await user.click(confirm)
    await waitFor(() => expect(remove).toHaveBeenCalledWith('web', {}))
  })

  it('системная песочница без разрешённых опасных действий: удаление недоступно с пояснением', async () => {
    const user = userEvent.setup()
    mockBase(
      [
        summary({
          name: 'sbx-kit-builder',
          agent: 'sbx-kit-builder',
          status: 'stopped',
          workspaces: [],
          mounts: [],
        }),
      ],
      { advancedMode: false },
    )
    renderList()
    const row = await findRow('sbx-kit-builder')
    expect(
      within(row).getByTitle(/разрешите опасные действия в настройках/),
    ).toBeInTheDocument()
    await user.click(within(row).getByRole('button', { name: /^Ещё/ }))
    const menu = await screen.findByRole('menu', {
      name: 'Действия с песочницей «sbx-kit-builder»',
    })
    expect(
      within(menu).getByRole('menuitem', { name: 'Удалить…' }),
    ).toBeDisabled()
    expect(
      within(menu).queryByRole('menuitem', { name: 'Перезапустить…' }),
    ).not.toBeInTheDocument()
  })

  it('системная песочница с разрешёнными опасными действиями: удаление доступно', async () => {
    const user = userEvent.setup()
    mockBase(
      [
        summary({
          name: 'sbx-kit-builder',
          agent: 'sbx-kit-builder',
          status: 'stopped',
          workspaces: [],
          mounts: [],
        }),
      ],
      { advancedMode: true },
    )
    renderList()
    const row = await findRow('sbx-kit-builder')
    await waitFor(() => {
      expect(
        within(row).getByRole('button', { name: /^Ещё/ }),
      ).toBeInTheDocument()
    })
    await user.click(within(row).getByRole('button', { name: /^Ещё/ }))
    const menu = await screen.findByRole('menu', {
      name: 'Действия с песочницей «sbx-kit-builder»',
    })
    expect(
      within(menu).getByRole('menuitem', { name: 'Удалить…' }),
    ).toBeEnabled()
  })

  it('после операции запуска список перечитывается', async () => {
    const user = userEvent.setup()
    let running = false
    const { list } = mockBase([])
    list.mockImplementation(async () => [
      summary({
        name: 'dotnet10',
        status: running ? 'running' : 'stopped',
        workspaces: [],
        mounts: [],
      }),
    ])
    const start = vi.spyOn(api, 'startSandbox').mockImplementation(async () => {
      running = true
      return operation(
        'op-start',
        'sandbox.start',
        'op.sandbox.start',
        'dotnet10',
      )
    })
    renderList()
    const row = await findRow('dotnet10')
    expect(within(row).getByText('остановлена')).toBeInTheDocument()
    await user.click(within(row).getByRole('button', { name: 'Запустить' }))
    await waitFor(() => expect(start).toHaveBeenCalledWith('dotnet10'))
    await waitFor(() => {
      expect(
        within(
          document.querySelector<HTMLElement>(
            '[data-sandbox-name="dotnet10"]',
          )!,
        ).getByText('работает'),
      ).toBeInTheDocument()
    })
    expect(list.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('в демо-режиме действия скрыты: прочерк в строках и одно пояснение над таблицей', async () => {
    mockBase(THREE, { demo: true })
    renderList()
    await screen.findByText('dotnet10')
    const notes = screen.getAllByText(
      /Демо-режим: действия с песочницами недоступны/,
    )
    expect(notes).toHaveLength(1)
    const table = screen.getByTestId('sandboxes-list')
    expect(
      within(table).queryByText(/Демо-режим: действия с песочницами/),
    ).not.toBeInTheDocument()
    expect(
      notes[0]!.compareDocumentPosition(table) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      screen.queryByRole('button', { name: 'Удалить' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Запустить' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /^Ещё/ }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Удалить выбранные' }),
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  })
})

describe('SandboxesList — очистка остановленных (T-3.9.10)', () => {
  it('открывает диалог, подаёт операцию и показывает ссылку на журнал', async () => {
    const user = userEvent.setup()
    mockBase(THREE)
    vi.spyOn(api, 'cleanupPreview').mockResolvedValue({
      items: [
        {
          name: 'dotnet10',
          agent: 'shell',
          status: 'stopped',
          image: '',
          system: false,
          removable: true,
          reason: null,
        },
      ],
    })
    const cleanupOp = operation(
      'op-cleanup',
      'sandbox.cleanup',
      'op.sandbox.cleanup',
      '',
    )
    const submit = vi.spyOn(api, 'submitCleanup').mockResolvedValue(cleanupOp)
    renderList()
    await screen.findByText('dotnet10')

    await user.click(
      screen.getByRole('button', { name: 'Очистить остановленные…' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Очистка остановленных песочниц',
    })
    await within(dialog).findByText('dotnet10')
    await user.click(
      within(dialog).getByRole('checkbox', {
        name: 'Выбрать песочницу dotnet10',
      }),
    )
    await user.click(within(dialog).getByRole('button', { name: 'Очистить' }))
    const confirm = await screen.findByRole('dialog', {
      name: 'Очистить остановленные песочницы (1)?',
    })
    await user.click(within(confirm).getByRole('button', { name: 'Очистить' }))

    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith({ names: ['dotnet10'] }),
    )
    const status = await screen.findByTestId('sandbox-cleanup-status')
    expect(
      within(status).getByRole('link', {
        name: 'Очистка остановленных песочниц',
      }),
    ).toHaveAttribute('href', '/operations/op-cleanup')
  })

  it('в демо-режиме очистка скрыта, пояснение одно на экран', async () => {
    mockBase(THREE, { demo: true })
    renderList()
    await screen.findByText('dotnet10')
    expect(
      screen.queryByRole('button', { name: 'Очистить остановленные…' }),
    ).not.toBeInTheDocument()
    // Одно пояснение на демо-режим: отдельной строки про очистку нет
    expect(
      screen.queryByText(/очистка песочниц недоступна/),
    ).not.toBeInTheDocument()
    expect(
      screen.getAllByText(/Демо-режим: действия с песочницами недоступны/),
    ).toHaveLength(1)
  })
})

const SELECTION_ROWS: SandboxSummary[] = [
  summary({ name: 'clean-a', status: 'stopped', workspaces: [], mounts: [] }),
  summary({ name: 'clean-b', status: 'stopped', workspaces: [], mounts: [] }),
  summary({ name: 'clean-c', status: 'stopped', workspaces: [], mounts: [] }),
  summary({ name: 'busy', status: 'running', workspaces: [], mounts: [] }),
  summary({
    name: 'with-folders',
    status: 'stopped',
    workspaces: ['C:/work/proj'],
    mounts: [],
  }),
  summary({
    name: 'with-mounts',
    status: 'stopped',
    workspaces: [],
    mounts: ['C:/data'],
  }),
  summary({
    name: 'sbx-kit-builder',
    agent: 'sbx-kit-builder',
    status: 'stopped',
    workspaces: [],
    mounts: [],
  }),
]

describe('SandboxesList — выбор строк и удаление выбранных (T-3.12.17)', () => {
  it('флажок доступен только у остановленной не системной песочницы без папок', async () => {
    mockBase(SELECTION_ROWS)
    renderList()
    await findRow('clean-a')

    const available = screen.getByRole('checkbox', {
      name: 'Отметить песочницу clean-a',
    })
    expect(available).toBeEnabled()
    expect(available).not.toHaveAttribute('title')

    const running = screen.getByRole('checkbox', {
      name: 'Отметить песочницу busy',
    })
    expect(running).toBeDisabled()
    expect(running).toHaveAttribute(
      'title',
      'Работающая песочница: сначала остановите её',
    )

    const system = screen.getByRole('checkbox', {
      name: 'Отметить песочницу sbx-kit-builder',
    })
    expect(system).toBeDisabled()
    expect(system).toHaveAttribute('title', 'Системная песочница — защищена')

    const workspacesReason =
      'Есть рабочие папки: удалите через «Очистить остановленные…» или по одной'
    const folders = screen.getByRole('checkbox', {
      name: 'Отметить песочницу with-folders',
    })
    expect(folders).toBeDisabled()
    expect(folders).toHaveAttribute('title', workspacesReason)

    const mounts = screen.getByRole('checkbox', {
      name: 'Отметить песочницу with-mounts',
    })
    expect(mounts).toBeDisabled()
    expect(mounts).toHaveAttribute('title', workspacesReason)
  })

  it('две отмеченные: одно подтверждение с именами, удаление по одному и итог', async () => {
    const user = userEvent.setup()
    mockBase(SELECTION_ROWS)
    const remove = vi
      .spyOn(api, 'removeSandbox')
      .mockImplementation(async (name) =>
        operation(`op-${name}`, 'sandbox.remove', 'op.sandbox.remove', name),
      )
    renderList()
    await findRow('clean-a')

    await user.click(
      screen.getByRole('checkbox', { name: 'Отметить песочницу clean-a' }),
    )
    await user.click(
      screen.getByRole('checkbox', { name: 'Отметить песочницу clean-b' }),
    )
    expect(screen.getByText('Выбрано: 2')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Удалить выбранные' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Удалить остановленные песочницы? (2)',
    })
    expect(
      within(dialog).getByText(
        'Песочницы удаляются из хранилища sbx по одной. Действие нельзя отменить.',
      ),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('clean-a')).toBeInTheDocument()
    expect(within(dialog).getByText('clean-b')).toBeInTheDocument()
    expect(
      within(dialog).getByText('образ и шаблон в хранилище sbx'),
    ).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))

    await waitFor(() => expect(remove).toHaveBeenCalledTimes(2))
    expect(remove).toHaveBeenNthCalledWith(1, 'clean-a', {})
    expect(remove).toHaveBeenNthCalledWith(2, 'clean-b', {})
    expect(await screen.findByText('Удалено песочниц: 2')).toBeInTheDocument()
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
    expect(
      screen.getByRole('checkbox', { name: 'Отметить песочницу clean-a' }),
    ).not.toBeChecked()
    expect(
      screen.getByRole('checkbox', { name: 'Отметить песочницу clean-b' }),
    ).not.toBeChecked()
  })

  it('операция ещё идёт: удаление засчитывается после её завершения', async () => {
    const user = userEvent.setup()
    mockBase(SELECTION_ROWS)
    const submitted = operation(
      'op-late',
      'sandbox.remove',
      'op.sandbox.remove',
      'clean-a',
    )
    vi.spyOn(api, 'removeSandbox').mockResolvedValue({
      ...submitted,
      status: 'running',
    })
    vi.spyOn(api, 'getOperation').mockResolvedValue({
      ...submitted,
      status: 'failed',
      error: {
        code: 'sandbox.not_removed',
        params: { name: 'clean-a' },
        technical: 'sandbox was not removed',
        details: [],
        hints: [],
        output: '',
      },
    })
    renderList()
    await findRow('clean-a')

    await user.click(
      screen.getByRole('checkbox', { name: 'Отметить песочницу clean-a' }),
    )
    await user.click(screen.getByRole('button', { name: 'Удалить выбранные' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Удалить остановленные песочницы? (1)',
    })
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))

    // Пока операция идёт, итог не подведён
    expect(screen.queryByText('Удалено песочниц: 0')).not.toBeInTheDocument()
    expect(await screen.findByText('Удалено песочниц: 0')).toBeInTheDocument()
    expect(await screen.findByText(/clean-a: .*не удалена/)).toBeInTheDocument()
  })

  it('сбой одной: остальные удалены, в уведомлении имя и причина', async () => {
    const user = userEvent.setup()
    mockBase(SELECTION_ROWS)
    const remove = vi
      .spyOn(api, 'removeSandbox')
      .mockImplementation(async (name) => {
        if (name === 'clean-b') {
          throw new ApiError(409, {
            code: 'sandbox.not_removed',
            params: { name },
            technical: 'sandbox was not removed',
            details: [],
            hints: [],
            output: '',
          })
        }
        return operation(
          `op-${name}`,
          'sandbox.remove',
          'op.sandbox.remove',
          name,
        )
      })
    renderList()
    await findRow('clean-a')

    await user.click(
      screen.getByRole('checkbox', { name: 'Отметить песочницу clean-a' }),
    )
    await user.click(
      screen.getByRole('checkbox', { name: 'Отметить песочницу clean-b' }),
    )
    await user.click(screen.getByRole('button', { name: 'Удалить выбранные' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Удалить остановленные песочницы? (2)',
    })
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))

    expect(await screen.findByText('Удалено песочниц: 1')).toBeInTheDocument()
    expect(remove).toHaveBeenCalledTimes(2)
    expect(remove).toHaveBeenNthCalledWith(1, 'clean-a', {})
    expect(remove).toHaveBeenNthCalledWith(2, 'clean-b', {})
    expect(
      screen.getByText(
        'clean-b: Песочница «clean-b» не удалена — она всё ещё в списке',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
  })

  it('Shift-клик отмечает диапазон, «Выбрать все» — только доступные', async () => {
    const user = userEvent.setup()
    mockBase(SELECTION_ROWS)
    renderList()
    await findRow('clean-a')

    const first = screen.getByRole('checkbox', {
      name: 'Отметить песочницу clean-a',
    })
    const third = screen.getByRole('checkbox', {
      name: 'Отметить песочницу clean-c',
    })
    await user.click(first)
    await user.keyboard('{Shift>}')
    await user.click(third)
    await user.keyboard('{/Shift}')
    expect(first).toBeChecked()
    expect(
      screen.getByRole('checkbox', { name: 'Отметить песочницу clean-b' }),
    ).toBeChecked()
    expect(third).toBeChecked()
    expect(screen.getByText('Выбрано: 3')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Снять выбор' }))
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()

    const selectAll = screen.getByRole('checkbox', { name: 'Выбрать все' })
    // Зона нажатия флажка «выбрать все» — 24×24 (T-3.13.116)
    expect(selectAll.parentElement).toHaveClass('size-6')
    await user.click(selectAll)
    expect(selectAll).toBeChecked()
    for (const name of ['clean-a', 'clean-b', 'clean-c']) {
      expect(
        screen.getByRole('checkbox', { name: `Отметить песочницу ${name}` }),
      ).toBeChecked()
    }
    for (const name of [
      'busy',
      'with-folders',
      'with-mounts',
      'sbx-kit-builder',
    ]) {
      expect(
        screen.getByRole('checkbox', { name: `Отметить песочницу ${name}` }),
      ).not.toBeChecked()
    }
    await user.click(selectAll)
    expect(selectAll).not.toBeChecked()
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
  })

  it('перед удалением сверяет состояние: запущенную пропускает с итогом', async () => {
    const user = userEvent.setup()
    const { list } = mockBase(SELECTION_ROWS)
    let cleanARemoved = false
    list.mockImplementation(async () =>
      SELECTION_ROWS.map((row) =>
        row.name === 'clean-b' && cleanARemoved
          ? { ...row, status: 'running' as const }
          : row,
      ),
    )
    const remove = vi
      .spyOn(api, 'removeSandbox')
      .mockImplementation(async (name) => {
        if (name === 'clean-a') cleanARemoved = true
        return operation(
          `op-${name}`,
          'sandbox.remove',
          'op.sandbox.remove',
          name,
        )
      })
    renderList()
    await findRow('clean-a')

    await user.click(
      screen.getByRole('checkbox', { name: 'Отметить песочницу clean-a' }),
    )
    await user.click(
      screen.getByRole('checkbox', { name: 'Отметить песочницу clean-b' }),
    )
    await user.click(screen.getByRole('button', { name: 'Удалить выбранные' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Удалить остановленные песочницы? (2)',
    })
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))

    await waitFor(() => expect(remove).toHaveBeenCalledTimes(1))
    expect(remove).toHaveBeenCalledWith('clean-a', {})
    expect(await screen.findByText('Удалено песочниц: 1')).toBeInTheDocument()
    expect(
      await screen.findByText('clean-b: пропущена: уже запущена'),
    ).toBeInTheDocument()
  })

  it('Esc снимает выбор', async () => {
    const user = userEvent.setup()
    mockBase(SELECTION_ROWS)
    renderList()
    await findRow('clean-a')
    const first = screen.getByRole('checkbox', {
      name: 'Отметить песочницу clean-a',
    })
    await user.click(first)
    expect(first).toBeChecked()
    await user.keyboard('{Escape}')
    expect(first).not.toBeChecked()
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
  })
})
