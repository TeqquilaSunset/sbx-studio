// Тесты раздела «Шаблоны sbx» (SC-11, T-2.3.6, FR-IMG-14): таблица,
// пустое состояние, недоступное удаление занятого шаблона, подтверждение
// удаления с последствиями, ошибки template.in_use / template.not_found и
// обновление списка после операции.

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
import { i18n } from '@/app/i18n'
import { ApiError, api } from '@/shared/api'
import type {
  Operation,
  SystemStatus,
  TemplateView,
} from '@/shared/api/contracts'

import { TemplatesSection } from './TemplatesSection'

const REF_DOTNET = 'docker.io/library/dotnet10:1.0.0'

function status(demo: boolean, sbxMissing = false): SystemStatus {
  return {
    version: '0.1.0',
    demo,
    pid: 1,
    port: 52341,
    startedAt: '2026-12-16T10:00:00.000Z',
    sbx: sbxMissing
      ? null
      : {
          clientVersion: 'v0.56.0',
          serverVersion: 'v0.56.0',
          daemonState: 'running',
        },
    warning: sbxMissing ? { code: 'sbx.not_found', params: {} } : null,
    devOrigin: null,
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
    size: 2048,
    flavor: null,
    createdAt: '2026-12-16T09:00:00.000Z',
    images,
    sandboxes,
  }
}

const TEMPLATE_FREE = template(REF_DOTNET, ['dotnet10'], [])
const TEMPLATE_NODE = template('docker.io/library/node22:1.0.0', [], [])
const TEMPLATE_USED = template(
  '127.0.0.1:8083/bigclean:2',
  [],
  ['dotnet10', 'sbx-kit-builder'],
)

function operation(
  id: string,
  statusValue: Operation['status'] = 'succeeded',
): Operation {
  return {
    id,
    type: 'template.remove',
    status: statusValue,
    title: {
      code: 'op.template.remove',
      params: { reference: REF_DOTNET },
    },
    object: REF_DOTNET,
    queueClass: 'template',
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
  const routes = [
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/images',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/operations/$id',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/diagnostics',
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
  ]
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return { client, router }
}

function rowOf(reference: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    `[data-template-ref="${reference}"]`,
  )
  if (!element) throw new Error(`no template row ${reference}`)
  return element
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('TemplatesSection — таблица и пустое состояние', () => {
  it('показывает ссылку, размер, дату, образы, песочницы и действие', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTemplates').mockResolvedValue([
      TEMPLATE_FREE,
      TEMPLATE_USED,
    ])
    renderSection()

    expect(await screen.findByText(REF_DOTNET)).toBeInTheDocument()
    for (const column of [
      'Ссылка',
      'Размер',
      'Дата',
      'Образы',
      'Песочницы',
      'Действия',
    ]) {
      expect(
        screen.getByRole('columnheader', { name: column }),
      ).toBeInTheDocument()
    }

    const free = rowOf(REF_DOTNET)
    expect(within(free).getByText(/2\s*КБ/)).toBeInTheDocument()
    expect(within(free).getByText('16.12.2026')).toBeInTheDocument()
    expect(
      within(free).getByRole('link', { name: 'dotnet10' }),
    ).toHaveAttribute('href', '/images?image=dotnet10')
    expect(within(free).getByRole('button', { name: 'Удалить' })).toBeEnabled()

    const used = rowOf('127.0.0.1:8083/bigclean:2')
    expect(within(used).getByText('dotnet10')).toBeInTheDocument()
    expect(within(used).getByText('sbx-kit-builder')).toBeInTheDocument()
    expect(
      within(used).getByRole('link', { name: 'dotnet10' }),
    ).toHaveAttribute('href', '/')
    expect(within(used).getByRole('button', { name: 'Удалить' })).toBeDisabled()
    expect(
      within(used).getByText(
        'Используется песочницами: dotnet10, sbx-kit-builder',
      ),
    ).toBeInTheDocument()
  })

  it('пустое состояние: «Шаблонов нет» и кнопка «К образам»', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTemplates').mockResolvedValue([])
    const { router } = renderSection()

    expect(await screen.findByText('Шаблонов нет')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'К образам' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/images'))
  })
})

describe('TemplatesSection — удаление', () => {
  it('подтверждение с названием и последствиями; после операции список обновлён', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    let listCalls = 0
    vi.spyOn(api, 'listTemplates').mockImplementation(async () => {
      listCalls += 1
      return listCalls === 1 ? [TEMPLATE_FREE, TEMPLATE_USED] : [TEMPLATE_USED]
    })
    const removeOp = operation('op-remove')
    const remove = vi.spyOn(api, 'removeTemplate').mockResolvedValue(removeOp)
    vi.spyOn(api, 'getOperation').mockResolvedValue(removeOp)
    renderSection()

    await screen.findByText(REF_DOTNET)
    await user.click(
      within(rowOf(REF_DOTNET)).getByRole('button', { name: 'Удалить' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: `Удаление шаблона ${REF_DOTNET}`,
    })
    expect(
      within(dialog).getByText(
        'Шаблон удалится из локальных шаблонов; тар в папке раздачи останется.',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(`шаблон ${REF_DOTNET} в локальных шаблонах`),
    ).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))

    await waitFor(() => expect(remove).toHaveBeenCalledWith(REF_DOTNET))
    expect(
      await screen.findByText(`Удаляю шаблон ${REF_DOTNET}`),
    ).toBeInTheDocument()
    await waitFor(() => {
      expect(
        document.querySelector(`[data-template-ref="${REF_DOTNET}"]`),
      ).toBeNull()
    })
    expect(rowOf('127.0.0.1:8083/bigclean:2')).toBeInTheDocument()
  })

  it.each([
    [
      409,
      'template.in_use',
      { reference: REF_DOTNET, sandboxes: 'dotnet10' },
      /используется песочницами: dotnet10/,
    ],
    [
      404,
      'template.not_found',
      { reference: REF_DOTNET },
      /Локальный шаблон .* не найден/,
    ],
  ])(
    'ошибка %s %s показывается карточкой',
    async (statusCode, code, params, text) => {
      const user = userEvent.setup()
      vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
      vi.spyOn(api, 'listTemplates').mockResolvedValue([TEMPLATE_FREE])
      vi.spyOn(api, 'removeTemplate').mockRejectedValue(
        new ApiError(statusCode, {
          code,
          params,
          technical: code,
          details: [],
          hints: [],
          output: '',
        }),
      )
      renderSection()

      await screen.findByText(REF_DOTNET)
      await user.click(screen.getByRole('button', { name: 'Удалить' }))
      const dialog = await screen.findByRole('dialog', {
        name: `Удаление шаблона ${REF_DOTNET}`,
      })
      await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))

      expect(await screen.findByText(text)).toBeInTheDocument()
      expect(screen.getByText('Операция не выполнена')).toBeInTheDocument()
    },
  )

  it('в демо-режиме кнопок удаления нет, показано объяснение', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(true))
    vi.spyOn(api, 'listTemplates').mockResolvedValue([TEMPLATE_FREE])
    renderSection()

    expect(await screen.findByText(REF_DOTNET)).toBeInTheDocument()
    expect(
      screen.getByText(/Демо-режим: шаблоны не удаляются/),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Удалить' }),
    ).not.toBeInTheDocument()
  })

  it('без sbx показывает объяснение вместо ошибки 503', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false, true))
    vi.spyOn(api, 'listTemplates').mockRejectedValue(
      new ApiError(503, {
        code: 'system.no_sbx',
        params: {},
        technical: 'sbx client is unavailable',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderSection()

    expect(
      await screen.findByText('sbx не найден на этой машине'),
    ).toBeInTheDocument()
    expect(screen.queryByText('system.no_sbx')).not.toBeInTheDocument()
  })
})

describe('TemplatesSection — выбор строк', () => {
  it('отмечает строки, Shift — диапазон, «Выбрать все» — доступные; у занятого флажок выключен с причиной', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTemplates').mockResolvedValue([
      TEMPLATE_FREE,
      TEMPLATE_NODE,
      TEMPLATE_USED,
    ])
    renderSection()

    await screen.findByText(REF_DOTNET)
    const first = screen.getByRole('checkbox', {
      name: `Отметить шаблон ${REF_DOTNET}`,
    })
    const second = screen.getByRole('checkbox', {
      name: 'Отметить шаблон docker.io/library/node22:1.0.0',
    })
    const used = screen.getByRole('checkbox', {
      name: 'Отметить шаблон 127.0.0.1:8083/bigclean:2',
    })
    expect(used).toBeDisabled()
    expect(used).toHaveAttribute(
      'title',
      'Используется песочницами: dotnet10, sbx-kit-builder',
    )

    await user.click(first)
    await user.keyboard('{Shift>}')
    await user.click(second)
    await user.keyboard('{/Shift}')
    expect(first).toBeChecked()
    expect(second).toBeChecked()
    expect(used).not.toBeChecked()

    const selectAll = screen.getByRole('checkbox', { name: 'Выбрать все' })
    // Зона нажатия флажка «выбрать все» — 24×24 (T-3.13.116)
    expect(selectAll.parentElement).toHaveClass('size-6')
    expect(selectAll).toBeChecked()
    expect(selectAll).not.toBePartiallyChecked()
    await user.click(selectAll)
    expect(first).not.toBeChecked()
    expect(second).not.toBeChecked()
    await user.click(selectAll)
    expect(first).toBeChecked()
    expect(second).toBeChecked()
    expect(used).not.toBeChecked()
    expect(
      screen.getByRole('toolbar', { name: 'Действия над выбранными' }),
    ).toBeInTheDocument()
  })
})

describe('TemplatesSection — удаление выбранных', () => {
  it('«Выбрано: 2» → подтверждение с числом 2 → по запросу на шаблон, итог списком', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTemplates').mockResolvedValue([
      TEMPLATE_FREE,
      TEMPLATE_NODE,
      TEMPLATE_USED,
    ])
    const remove = vi
      .spyOn(api, 'removeTemplate')
      .mockImplementation(async (reference) => ({
        ...operation('op-remove', 'succeeded'),
        id: `op-${reference}`,
        object: reference,
        title: { code: 'op.template.remove', params: { reference } },
      }))
    renderSection()

    await screen.findByText(REF_DOTNET)
    await user.click(
      screen.getByRole('checkbox', { name: `Отметить шаблон ${REF_DOTNET}` }),
    )
    await user.click(
      screen.getByRole('checkbox', {
        name: 'Отметить шаблон docker.io/library/node22:1.0.0',
      }),
    )
    const bar = screen.getByRole('toolbar', {
      name: 'Действия над выбранными',
    })
    expect(within(bar).getByText('Выбрано: 2')).toBeInTheDocument()
    await user.click(
      within(bar).getByRole('button', { name: 'Удалить выбранные' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Удалить выбранные шаблоны (2)?',
    })
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))

    await waitFor(() =>
      expect(remove.mock.calls.map((call) => call[0])).toEqual([
        REF_DOTNET,
        'docker.io/library/node22:1.0.0',
      ]),
    )
    const results = await screen.findByTestId(
      'templates-cleanup-results',
      {},
      { timeout: 3000 },
    )
    expect(
      await within(results).findByText(
        `Удалён: ${REF_DOTNET}`,
        {},
        {
          timeout: 3000,
        },
      ),
    ).toBeInTheDocument()
    expect(
      within(results).getByText('Удалён: docker.io/library/node22:1.0.0'),
    ).toBeInTheDocument()
  })
})
