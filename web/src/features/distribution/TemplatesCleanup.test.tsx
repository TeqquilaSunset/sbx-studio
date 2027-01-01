// Тесты выбора и удаления шаблонов в TemplatesSection (T-3.9.11, T-3.12.14,
// FR-IMG-14): «Отметить неиспользуемые» отмечает шаблоны без образов и
// песочниц, диалога-списка нет, подтверждение с числом выбранных,
// последовательное удаление существующим removeTemplate и результат списком;
// в демо-режиме действие и выбор скрыты.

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
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { ApiError, api } from '@/shared/api'
import type {
  Operation,
  SystemStatus,
  TemplateView,
} from '@/shared/api/contracts'
import type { EnvironmentHealth } from '@/shared/api/domains/diagnostics'

import { TemplatesSection } from './TemplatesSection'

function status(demo = false): SystemStatus {
  return {
    version: '0.1.0',
    demo,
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

function health(): EnvironmentHealth {
  return {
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
    checks: [],
    summary: { ok: 0, warn: 0, fail: 0, unknown: 0, skipped: 0 },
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
    createdAt: '2026-12-16T09:00:00.000Z',
    images,
    sandboxes,
  }
}

function removeOperation(
  reference: string,
  statusValue: Operation['status'] = 'succeeded',
  error: Operation['error'] = null,
): Operation {
  return {
    id: 'op-remove-1',
    type: 'template.remove',
    status: statusValue,
    title: { code: 'op.template.remove', params: { reference } },
    object: reference,
    queueClass: 'template',
    createdAt: '2026-12-16T10:00:00.000Z',
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt: '2026-12-16T10:00:01.000Z',
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error,
  }
}

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <TemplatesSection />
      </QueryClientProvider>
    ),
  })
  const routes = ['/', '/images', '/operations/$id', '/distribution/tars'].map(
    (path) =>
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
  return { client }
}

const TEMPLATES = [
  template('docker.io/library/old:1.0', [], []),
  template('docker.io/library/dotnet10:1.0', ['dotnet10'], ['dotnet10']),
  template('docker.io/library/old2:1.0', [], []),
]

afterEach(() => {
  vi.restoreAllMocks()
})

describe('TemplatesSection — выбор и удаление неиспользуемых шаблонов (T-3.12.14)', () => {
  it('«Отметить неиспользуемые» выбирает только шаблоны без образов и песочниц, удаляет последовательно и показывает результат', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getHealth').mockResolvedValue(health())
    vi.spyOn(api, 'listTemplates').mockResolvedValue(TEMPLATES)
    const remove = vi
      .spyOn(api, 'removeTemplate')
      .mockResolvedValueOnce(
        removeOperation('docker.io/library/old:1.0', 'queued'),
      )
      .mockRejectedValueOnce(
        new ApiError(409, {
          code: 'template.in_use',
          params: {
            reference: 'docker.io/library/old2:1.0',
            sandboxes: 'sbx-1',
          },
          technical: 'template in use',
          details: [],
          hints: [],
          output: '',
        }),
      )
    vi.spyOn(api, 'getOperation').mockResolvedValue(
      removeOperation('docker.io/library/old:1.0'),
    )
    renderSection()

    await screen.findByText('docker.io/library/dotnet10:1.0')
    await user.click(
      screen.getByRole('button', { name: 'Отметить неиспользуемые' }),
    )
    // Диалога-списка больше нет: выбор сразу в таблице
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(
      screen.getByRole('checkbox', {
        name: 'Отметить шаблон docker.io/library/old:1.0',
      }),
    ).toBeChecked()
    expect(
      screen.getByRole('checkbox', {
        name: 'Отметить шаблон docker.io/library/old2:1.0',
      }),
    ).toBeChecked()
    // Шаблон с образом и песочницей не отмечается и выключен
    const used = screen.getByRole('checkbox', {
      name: 'Отметить шаблон docker.io/library/dotnet10:1.0',
    })
    expect(used).not.toBeChecked()
    expect(used).toBeDisabled()
    expect(screen.getByText('Выбрано: 2')).toBeInTheDocument()
    // В режиме выбора действия строк выключены
    const oldRow = document.querySelector<HTMLElement>(
      '[data-template-ref="docker.io/library/old:1.0"]',
    )
    if (!oldRow) throw new Error('no old template row')
    expect(
      within(oldRow).getByRole('button', { name: 'Удалить' }),
    ).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Удалить выбранные' }))
    const confirm = await screen.findByRole('dialog', {
      name: 'Удалить выбранные шаблоны (2)?',
    })
    expect(
      within(confirm).getByText('docker.io/library/old:1.0'),
    ).toBeInTheDocument()
    expect(
      within(confirm).getByText('docker.io/library/old2:1.0'),
    ).toBeInTheDocument()
    await user.click(within(confirm).getByRole('button', { name: 'Удалить' }))

    await waitFor(() =>
      expect(remove.mock.calls.map((call) => call[0])).toEqual([
        'docker.io/library/old:1.0',
        'docker.io/library/old2:1.0',
      ]),
    )
    const results = await screen.findByTestId(
      'templates-cleanup-results',
      {},
      { timeout: 3000 },
    )
    expect(
      await within(results).findByText(
        'Удалён: docker.io/library/old:1.0',
        {},
        { timeout: 3000 },
      ),
    ).toBeInTheDocument()
    expect(
      within(results).getByText(
        'Не удалён: docker.io/library/old2:1.0 — Локальный шаблон docker.io/library/old2:1.0 используется песочницами: sbx-1',
      ),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.queryByText('Выбрано: 2')).not.toBeInTheDocument(),
    )
  })

  it('упавшая операция не считается удалением: итог «Не удалён» и причина из operation.error', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getHealth').mockResolvedValue(health())
    vi.spyOn(api, 'listTemplates').mockResolvedValue(TEMPLATES)
    vi.spyOn(api, 'removeTemplate').mockResolvedValue(
      removeOperation('docker.io/library/old:1.0', 'queued'),
    )
    const getOperation = vi.spyOn(api, 'getOperation').mockResolvedValue(
      removeOperation('docker.io/library/old:1.0', 'failed', {
        code: 'template.in_use',
        params: {
          reference: 'docker.io/library/old:1.0',
          sandboxes: 'sbx-1',
        },
        technical: 'template in use',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderSection()

    await screen.findByText('docker.io/library/dotnet10:1.0')
    await user.click(
      screen.getByRole('button', { name: 'Отметить неиспользуемые' }),
    )
    // Снимаем второй шаблон — остаётся один выбранный
    await user.click(
      screen.getByRole('checkbox', {
        name: 'Отметить шаблон docker.io/library/old2:1.0',
      }),
    )
    expect(screen.getByText('Выбрано: 1')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Удалить выбранные' }))
    const confirm = await screen.findByRole('dialog', {
      name: 'Удалить выбранные шаблоны (1)?',
    })
    await user.click(within(confirm).getByRole('button', { name: 'Удалить' }))

    const results = await screen.findByTestId(
      'templates-cleanup-results',
      {},
      { timeout: 3000 },
    )
    expect(
      await within(results).findByText(
        'Не удалён: docker.io/library/old:1.0 — Локальный шаблон docker.io/library/old:1.0 используется песочницами: sbx-1',
        {},
        { timeout: 3000 },
      ),
    ).toBeInTheDocument()
    expect(within(results).queryByText(/Удалён:/)).not.toBeInTheDocument()
    expect(getOperation).toHaveBeenCalledWith('op-remove-1')
  })

  it('в демо-режиме действие и выбор строк скрыты', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(true))
    vi.spyOn(api, 'getHealth').mockResolvedValue(health())
    vi.spyOn(api, 'listTemplates').mockResolvedValue(TEMPLATES)
    renderSection()

    await screen.findByText('docker.io/library/dotnet10:1.0')
    expect(
      screen.queryByRole('button', { name: 'Отметить неиспользуемые' }),
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  })
})
