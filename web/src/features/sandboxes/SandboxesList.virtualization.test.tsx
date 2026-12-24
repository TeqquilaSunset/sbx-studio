// Тесты виртуализации списка песочниц (T-2.8.6, NFR-PERF-04): до 1000
// строк включительно — обычная таблица, больше — окно TanStack Virtual;
// в виртуальном режиме фильтр, ссылки и действия строк работают так же.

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
  SandboxSummary,
  Settings,
  SystemStatus,
} from '@/shared/api/contracts'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

import { SandboxesList } from './SandboxesList'

function status(): SystemStatus {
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
  }
}

function summary(
  index: number,
  overrides: Partial<SandboxSummary> = {},
): SandboxSummary {
  const name = `sbx-${String(index).padStart(4, '0')}`
  return {
    name,
    id: `id-${name}`,
    agent: 'shell',
    status: 'stopped',
    lastUsedAt: '2026-12-13T20:29:06Z',
    mounts: [],
    workspaces: [],
    createdAt: '2026-12-13T14:57:23Z',
    detached: true,
    cpus: 2,
    memory: '2g',
    memoryMib: 2048,
    ...overrides,
  }
}

function mockBase(sandboxes: SandboxSummary[]) {
  vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
  vi.spyOn(api, 'getSettings').mockResolvedValue({
    advancedMode: false,
  } as Settings)
  vi.spyOn(api, 'listSandboxes').mockResolvedValue(sandboxes)
  vi.spyOn(api, 'listTemplates').mockResolvedValue([])
  vi.spyOn(api, 'listSandboxPorts').mockResolvedValue([])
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

// jsdom не делает раскладку: размеры области прокрутки нужны виртуализатору
function giveScrollAreaSize(element: Element): void {
  Object.defineProperty(element, 'clientWidth', {
    value: 1280,
    configurable: true,
  })
  Object.defineProperty(element, 'clientHeight', {
    value: 480,
    configurable: true,
  })
}

async function findVirtualContainer(): Promise<HTMLElement> {
  const container = await screen.findByTestId(
    'sandboxes-list-virtual',
    {},
    {
      timeout: 15_000,
    },
  )
  giveScrollAreaSize(container)
  return container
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

describe('SandboxesList — виртуализация', () => {
  it('1000 строк: обычная таблица, все строки в DOM, виртуального контейнера нет', async () => {
    mockBase(Array.from({ length: 1000 }, (_, index) => summary(index + 1)))
    renderList()

    await screen.findByTestId('sandboxes-list', {}, { timeout: 30_000 })
    expect(document.querySelectorAll('tr[data-sandbox-name]')).toHaveLength(
      1000,
    )
    expect(
      document.querySelector('[data-testid="sandboxes-list-virtual"]'),
    ).toBeNull()
  }, 60_000)

  it('1500 строк: окно виртуализации, строк в DOM меньше 80, первая строка и действия на месте', async () => {
    const user = userEvent.setup()
    mockBase(Array.from({ length: 1500 }, (_, index) => summary(index + 1)))
    const { router } = renderList()

    const container = await findVirtualContainer()
    await waitFor(
      () => {
        expect(
          container.querySelector('[data-sandbox-name="sbx-0001"]'),
        ).not.toBeNull()
      },
      { timeout: 15_000 },
    )
    const rendered = container.querySelectorAll('[data-sandbox-name]')
    expect(rendered.length).toBeGreaterThan(0)
    expect(rendered.length).toBeLessThan(80)
    expect(screen.getByText('sbx-0001')).toBeInTheDocument()

    // Ссылка и кнопка действия строки работают в виртуальном режиме
    const firstRow = container.querySelector<HTMLElement>(
      '[data-sandbox-name="sbx-0001"]',
    )!
    expect(
      firstRow.querySelector<HTMLAnchorElement>(
        'a[href="/sandboxes/sbx-0001"]',
      ),
    ).not.toBeNull()
    expect(
      within(firstRow).getByRole('button', { name: 'Запустить' }),
    ).toBeInTheDocument()
    const more = within(firstRow).getByRole('button', { name: /^Ещё/ })
    expect(more).toBeInTheDocument()
    expect(
      within(firstRow).queryByRole('button', { name: 'Удалить' }),
    ).toBeNull()

    // Первая колонка — флажок выбора строки; выбор работает в сетке
    expect(
      within(container).getByRole('checkbox', { name: 'Выбрать все' }),
    ).toBeInTheDocument()
    const rowCheck = within(firstRow).getByRole('checkbox', {
      name: 'Отметить песочницу sbx-0001',
    })
    expect(rowCheck).toBeEnabled()
    await user.click(rowCheck)
    expect(rowCheck).toBeChecked()
    expect(await screen.findByText('Выбрано: 1')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Снять выбор' }))
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()

    // Колонка действий закреплена справа и в заголовке, и в строке
    const actionsCell = more.closest('.sticky')
    expect(actionsCell).not.toBeNull()
    expect(actionsCell).toHaveClass(
      'sticky',
      'right-0',
      'z-10',
      'bg-surface',
      'group-hover:bg-surface-2',
    )
    const actionsHeader = within(container).getByRole('columnheader', {
      name: 'Действия',
    })
    expect(actionsHeader).toHaveClass('sticky', 'right-0', 'z-10', 'bg-surface')

    // Клик по строке открывает карточку
    firstRow.click()
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/sandboxes/sbx-0001')
    })
  }, 60_000)

  it('в виртуальном режиме фильтр по состоянию уменьшает число строк и список', async () => {
    const user = userEvent.setup()
    const rows = Array.from({ length: 1500 }, (_, index) =>
      summary(index + 1, {
        status: index < 300 ? 'stopped' : 'running',
      }),
    )
    mockBase(rows)
    renderList()

    const container = await findVirtualContainer()
    await waitFor(
      () => {
        expect(
          container.querySelector('[data-sandbox-name="sbx-0001"]'),
        ).not.toBeNull()
      },
      { timeout: 15_000 },
    )
    expect(container.getAttribute('aria-rowcount')).toBe('1501')

    await user.selectOptions(screen.getByLabelText('Состояние'), 'running')
    await waitFor(
      () => {
        expect(container.getAttribute('aria-rowcount')).toBe('1201')
        expect(
          container.querySelector('[data-sandbox-name="sbx-0301"]'),
        ).not.toBeNull()
      },
      { timeout: 15_000 },
    )
    expect(container.querySelector('[data-sandbox-name="sbx-0001"]')).toBeNull()
    expect(
      container.querySelectorAll('[data-sandbox-name]').length,
    ).toBeLessThan(80)

    // 300 остановленных — уже не больше порога: обычная таблица, строк меньше
    await user.selectOptions(screen.getByLabelText('Состояние'), 'stopped')
    await waitFor(
      () => {
        expect(document.querySelectorAll('tr[data-sandbox-name]')).toHaveLength(
          300,
        )
      },
      { timeout: 15_000 },
    )
    expect(screen.queryByTestId('sandboxes-list-virtual')).toBeNull()
  }, 60_000)
})
