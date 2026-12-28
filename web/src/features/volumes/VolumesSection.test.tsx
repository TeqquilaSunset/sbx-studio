// Тесты раздела «Тома» (SC-29, FR-VOL-01…03): таблица, карточка,
// удаление с вводом имени, карточка in_use со ссылкой на песочницу,
// пустое состояние и демо-режим без меняющих действий.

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
  ErrorBody,
  Operation,
  SystemStatus,
  VolumeView,
} from '@/shared/api/contracts'
import type {
  EnvironmentHealth,
  HealthCheck,
} from '@/shared/api/domains/diagnostics'

import { VolumesSection } from './VolumesSection'

function status(overrides: Partial<SystemStatus> = {}): SystemStatus {
  return {
    version: '0.1.0',
    demo: false,
    pid: 1,
    port: 52341,
    startedAt: '2026-12-17T10:00:00.000Z',
    sbx: {
      clientVersion: 'v0.57.0',
      serverVersion: 'v0.57.0',
      daemonState: 'running',
    },
    warning: null,
    devOrigin: null,
    ...overrides,
  }
}

function health(): EnvironmentHealth {
  const check = (id: string): HealthCheck => ({
    id,
    status: 'ok',
    detail: { code: 'health.detail.auth_ok', params: {} },
    problem: null,
    action: null,
    diagnoseId: null,
  })
  return {
    checkedAt: '2026-12-17T10:00:00.000Z',
    cached: false,
    sbx: {
      found: true,
      path: 'C:/tools/sbx.exe',
      clientVersion: 'v0.57.0',
      daemonState: 'running',
      daemonVersion: 'v0.57.0',
      verified: true,
      verifiedRange: '0.55.2-0.57.0',
    },
    checks: [check('daemon'), check('auth')],
    summary: { ok: 2, warn: 0, fail: 0, unknown: 0, skipped: 0 },
  }
}

const V1: VolumeView = {
  name: 'sbx-vol-dotnet10-nuget-4f2a9c1e',
  sandbox: 'dotnet10',
  path: '/home/agent/.nuget/packages',
  size: '2g',
  mode: '0755',
  mounted: true,
  inUse: true,
  sandboxExists: true,
}

const V2: VolumeView = {
  name: 'v-free',
  sandbox: 'old-project',
  path: '/srv/data',
  size: '1g',
  mode: '0755',
  mounted: false,
  inUse: false,
  sandboxExists: false,
}

function removeOperation(
  statusValue: Operation['status'],
  overrides: Partial<Operation> = {},
): Operation {
  return {
    id: 'op-vol-remove-1',
    type: 'system.volume_remove',
    status: statusValue,
    title: { code: 'op.volume.remove', params: { name: 'v-free' } },
    object: 'v-free',
    queueClass: 'volume:v-free',
    createdAt: '2026-12-17T10:00:00.000Z',
    startedAt: '2026-12-17T10:00:00.000Z',
    finishedAt:
      statusValue === 'succeeded' ||
      statusValue === 'failed' ||
      statusValue === 'interrupted'
        ? '2026-12-17T10:00:01.000Z'
        : null,
    steps: [],
    progress: null,
    cancellable: statusValue === 'running',
    logSize: 0,
    logLines: 0,
    error: null,
    ...overrides,
  }
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <VolumesSection />
      </QueryClientProvider>
    ),
  })
  const routes = ['/images', '/sandboxes/$name'].map((path) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: () => null,
    }),
  )
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
}

async function startRemove(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  const row = (await screen.findByText(name)).closest('tr')
  expect(row).not.toBeNull()
  await user.click(
    within(row as HTMLElement).getByRole('button', { name: 'Удалить' }),
  )
  const dialog = await screen.findByRole('dialog', {
    name: `Удалить том ${name}?`,
  })
  await user.type(
    within(dialog).getByLabelText('Введите имя тома для подтверждения'),
    name,
  )
  await user.click(
    within(dialog).getByRole('button', { name: 'Удалить безвозвратно' }),
  )
}

function mockBase() {
  vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
  vi.spyOn(api, 'getHealth').mockResolvedValue(health())
}

beforeEach(() => {
  mockBase()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('VolumesSection', () => {
  it('показывает таблицу томов: песочница ссылкой, путь, размер, состояние', async () => {
    vi.spyOn(api, 'listVolumes').mockResolvedValue([V1, V2])
    renderPage()

    expect(
      await screen.findByRole('heading', { name: 'Тома', level: 1 }),
    ).toBeInTheDocument()
    expect(
      await screen.findByText('sbx-vol-dotnet10-nuget-4f2a9c1e'),
    ).toBeInTheDocument()
    expect(screen.getByText('/home/agent/.nuget/packages')).toBeInTheDocument()
    expect(screen.getByText(/2\sГБ/)).toBeInTheDocument()
    expect(screen.getByText('смонтирован')).toBeInTheDocument()
    expect(screen.getByText('не смонтирован')).toBeInTheDocument()
    expect(screen.getByText('используется')).toBeInTheDocument()
    expect(screen.getByText('не используется')).toBeInTheDocument()

    const sandboxLink = screen.getByRole('link', { name: 'dotnet10' })
    expect(sandboxLink).toHaveAttribute('href', '/sandboxes/dotnet10')
    expect(screen.getByText(/old-project/)).toBeInTheDocument()
    expect(screen.getByText(/песочница удалена/)).toBeInTheDocument()
  })

  it('открывает карточку тома: «Смонтирован» и «Используется» — «да»', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listVolumes').mockResolvedValue([V1])
    renderPage()

    await user.click(
      await screen.findByRole('button', {
        name: 'sbx-vol-dotnet10-nuget-4f2a9c1e',
      }),
    )
    const dialog = await screen.findByRole('dialog', { name: 'Карточка тома' })
    expect(within(dialog).getByText(/2\sГБ/)).toBeInTheDocument()
    expect(within(dialog).getByText('0755')).toBeInTheDocument()
    expect(
      within(dialog).getByText('Смонтирован').nextElementSibling,
    ).toHaveTextContent('да')
    expect(
      within(dialog).getByText('Используется').nextElementSibling,
    ).toHaveTextContent('да')
    expect(within(dialog).queryByText('смонтирован')).not.toBeInTheDocument()
    expect(within(dialog).queryByText('используется')).not.toBeInTheDocument()

    const closeButtons = within(dialog).getAllByRole('button', {
      name: 'Закрыть',
    })
    await user.click(closeButtons[closeButtons.length - 1] as HTMLElement)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('в карточке несмонтированного тома «Смонтирован» и «Используется» — «нет»', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listVolumes').mockResolvedValue([V2])
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'v-free' }))
    const dialog = await screen.findByRole('dialog', { name: 'Карточка тома' })
    expect(
      within(dialog).getByText('Смонтирован').nextElementSibling,
    ).toHaveTextContent('нет')
    expect(
      within(dialog).getByText('Используется').nextElementSibling,
    ).toHaveTextContent('нет')
    expect(within(dialog).queryByText('смонтирован')).not.toBeInTheDocument()
    expect(within(dialog).queryByText('используется')).not.toBeInTheDocument()
  })

  it('Ctrl+Enter в карточке тома открывает подтверждение удаления', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listVolumes').mockResolvedValue([V1])
    renderPage()

    await user.click(
      await screen.findByRole('button', {
        name: 'sbx-vol-dotnet10-nuget-4f2a9c1e',
      }),
    )
    const dialog = await screen.findByRole('dialog', { name: 'Карточка тома' })
    dialog.focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(
      await screen.findByRole('dialog', {
        name: 'Удалить том sbx-vol-dotnet10-nuget-4f2a9c1e?',
      }),
    ).toBeInTheDocument()
  })

  it('в демо-режиме Ctrl+Enter в карточке тома ничего не удаляет', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status({ demo: true }))
    vi.spyOn(api, 'listVolumes').mockResolvedValue([V1])
    renderPage()

    await user.click(
      await screen.findByRole('button', {
        name: 'sbx-vol-dotnet10-nuget-4f2a9c1e',
      }),
    )
    const dialog = await screen.findByRole('dialog', { name: 'Карточка тома' })
    dialog.focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(
      screen.queryByRole('dialog', {
        name: 'Удалить том sbx-vol-dotnet10-nuget-4f2a9c1e?',
      }),
    ).toBeNull()
  })

  it('удаляет том после ввода имени и показывает итог', async () => {
    const user = userEvent.setup()
    const list = vi
      .spyOn(api, 'listVolumes')
      .mockResolvedValueOnce([V1, V2])
      .mockResolvedValue([V1])
    const removed = removeOperation('succeeded')
    const remove = vi.spyOn(api, 'deleteVolume').mockResolvedValue(removed)
    vi.spyOn(api, 'getOperation').mockResolvedValue(removed)
    renderPage()

    await startRemove(user, 'v-free')
    await waitFor(() => expect(remove).toHaveBeenCalledWith('v-free'))
    expect(await screen.findByText('Том «v-free» удалён')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.queryByText('v-free')).not.toBeInTheDocument(),
    )
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('считает удаление завершённым по терминальному статусу операции', async () => {
    const user = userEvent.setup()
    const running = removeOperation('running', {
      progress: { done: 1, total: 3, unit: 'steps', rate: null },
    })
    const done = removeOperation('succeeded')
    vi.spyOn(api, 'listVolumes')
      .mockResolvedValueOnce([V1, V2])
      .mockResolvedValue([V1])
    vi.spyOn(api, 'deleteVolume').mockResolvedValue(running)
    let resolveGet!: (operation: Operation) => void
    const pending = new Promise<Operation>((resolve) => {
      resolveGet = resolve
    })
    const getOperation = vi.spyOn(api, 'getOperation').mockReturnValue(pending)
    renderPage()

    await startRemove(user, 'v-free')
    await waitFor(() => expect(getOperation).toHaveBeenCalledWith(running.id))
    const row = (await screen.findByText('v-free')).closest('tr')
    expect(
      within(row as HTMLElement).getByText('выполняется'),
    ).toBeInTheDocument()
    expect(
      within(row as HTMLElement).getByText('1 из 3 steps'),
    ).toBeInTheDocument()
    expect(
      within(row as HTMLElement).getByRole('button', { name: 'Отменить' }),
    ).toBeInTheDocument()
    expect(screen.queryByText('Том «v-free» удалён')).not.toBeInTheDocument()

    resolveGet(done)
    expect(await screen.findByText('Том «v-free» удалён')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.queryByText('v-free')).not.toBeInTheDocument(),
    )
  })

  it('сбой операции удаления показывает карточку ошибки', async () => {
    const user = userEvent.setup()
    const running = removeOperation('running')
    const error: ErrorBody = {
      code: 'volume.remove_failed',
      params: { name: 'v-free' },
      technical: 'still listed',
      details: [],
      hints: [],
      output: '',
    }
    const failed = removeOperation('failed', { error })
    vi.spyOn(api, 'listVolumes').mockResolvedValue([V1, V2])
    vi.spyOn(api, 'deleteVolume').mockResolvedValue(running)
    vi.spyOn(api, 'getOperation').mockResolvedValue(failed)
    renderPage()

    await startRemove(user, 'v-free')
    expect(
      await screen.findByText('Удалить том не удалось'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Том «v-free» остался в списке после удаления — повторите попытку',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText('Том «v-free» удалён')).not.toBeInTheDocument()
    expect(screen.getByText('v-free')).toBeInTheDocument()
  })

  it('отменяет идущую операцию удаления', async () => {
    const user = userEvent.setup()
    const running = removeOperation('running')
    const interrupted = removeOperation('interrupted', { cancellable: false })
    vi.spyOn(api, 'listVolumes').mockResolvedValue([V1, V2])
    vi.spyOn(api, 'deleteVolume').mockResolvedValue(running)
    let resolveGet!: (operation: Operation) => void
    const pending = new Promise<Operation>((resolve) => {
      resolveGet = resolve
    })
    vi.spyOn(api, 'getOperation').mockReturnValue(pending)
    const cancel = vi
      .spyOn(api, 'cancelOperation')
      .mockResolvedValue(interrupted)
    renderPage()

    await startRemove(user, 'v-free')
    const cancelButton = await screen.findByRole('button', {
      name: 'Отменить',
    })
    await user.click(cancelButton)
    await waitFor(() => expect(cancel).toHaveBeenCalledWith(running.id))
    resolveGet(interrupted)
    expect(
      await screen.findByText('Удалить том не удалось'),
    ).toBeInTheDocument()
    expect(screen.queryByText('Том «v-free» удалён')).not.toBeInTheDocument()
  })

  it('при volume.in_use показывает карточку с пояснением и ссылкой на песочницу', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listVolumes').mockResolvedValue([V1])
    vi.spyOn(api, 'deleteVolume').mockRejectedValue(
      new ApiError(409, {
        code: 'volume.in_use',
        params: { name: V1.name, sandbox: 'dotnet10' },
        technical: 'in use',
        details: [],
        hints: ['volume.hint.remove_sandbox'],
        output: '',
      }),
    )
    renderPage()

    const row = (
      await screen.findByText('sbx-vol-dotnet10-nuget-4f2a9c1e')
    ).closest('tr')
    await user.click(
      within(row as HTMLElement).getByRole('button', { name: 'Удалить' }),
    )
    const confirmDialog = await screen.findByRole('dialog', {
      name: 'Удалить том sbx-vol-dotnet10-nuget-4f2a9c1e?',
    })
    await user.type(
      within(confirmDialog).getByLabelText(
        'Введите имя тома для подтверждения',
      ),
      V1.name,
    )
    await user.click(
      within(confirmDialog).getByRole('button', {
        name: 'Удалить безвозвратно',
      }),
    )

    const inUse = await screen.findByRole('dialog', {
      name: 'Том нельзя удалить, пока песочница существует',
    })
    expect(
      within(inUse).getByText(/принадлежит песочнице «dotnet10»/),
    ).toBeInTheDocument()
    expect(
      within(inUse).getByText(/Удалите песочницу \(включая остановленную\)/),
    ).toBeInTheDocument()
    const link = within(inUse).getByRole('link', {
      name: 'Открыть песочницу «dotnet10»',
    })
    expect(link).toHaveAttribute('href', '/sandboxes/dotnet10')
  })

  it('у тома без песочницы показывает «не привязан к песочнице», а не пустое имя', async () => {
    const user = userEvent.setup()
    const orphan: VolumeView = {
      ...V1,
      name: 'v-orphan',
      sandbox: '',
      sandboxExists: false,
    }
    vi.spyOn(api, 'listVolumes').mockResolvedValue([orphan])
    vi.spyOn(api, 'deleteVolume').mockRejectedValue(
      new ApiError(409, {
        code: 'volume.in_use',
        params: { name: 'v-orphan', sandbox: '' },
        technical: 'in use',
        details: [],
        hints: ['volume.hint.remove_sandbox'],
        output: '',
      }),
    )
    renderPage()

    const row = (await screen.findByText('v-orphan')).closest('tr')
    await user.click(
      within(row as HTMLElement).getByRole('button', { name: 'Удалить' }),
    )
    const confirmDialog = await screen.findByRole('dialog', {
      name: 'Удалить том v-orphan?',
    })
    await user.type(
      within(confirmDialog).getByLabelText(
        'Введите имя тома для подтверждения',
      ),
      'v-orphan',
    )
    await user.click(
      within(confirmDialog).getByRole('button', {
        name: 'Удалить безвозвратно',
      }),
    )

    const inUse = await screen.findByRole('dialog', {
      name: 'Том сейчас нельзя удалить',
    })
    expect(
      within(inUse).getByText(
        'Том «v-orphan» не привязан к песочнице и сейчас не может быть удалён',
      ),
    ).toBeInTheDocument()
    expect(inUse.textContent ?? '').not.toContain('принадлежит песочнице «»')
    expect(
      within(inUse).getByText(
        'Повторите попытку позже или обновите список томов',
      ),
    ).toBeInTheDocument()
  })

  it('пустое состояние ведёт к образам', async () => {
    vi.spyOn(api, 'listVolumes').mockResolvedValue([])
    renderPage()

    expect(
      await screen.findByText(
        'Тома появляются у песочниц, чей образ объявляет постоянный том',
      ),
    ).toBeInTheDocument()
    const link = screen.getByRole('link', { name: 'Открыть образы' })
    expect(link).toHaveAttribute('href', '/images')
  })

  it('в демо-режиме удаление скрыто с пояснением', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status({ demo: true }))
    vi.spyOn(api, 'listVolumes').mockResolvedValue([V1, V2])
    renderPage()

    expect(
      await screen.findByText(
        'Демо-режим: удаление томов недоступно без настоящего sbx.',
      ),
    ).toBeInTheDocument()
    expect(await screen.findByText(V1.name)).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Удалить' }),
    ).not.toBeInTheDocument()
  })
})
