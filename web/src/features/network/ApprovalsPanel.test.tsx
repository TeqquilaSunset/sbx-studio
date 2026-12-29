// Тесты раздела «Входящие разрешения» (T-3.2.1, FR-NET-08, SC-14): список
// и пустое состояние, карточка с ответом (успех, истёкший запрос, ошибка),
// демо-режим (ответ скрыт с пояснением), ошибка чтения списка.

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { ApiError, api } from '@/shared/api'
import type {
  ApprovalDetailView,
  ApprovalView,
  Operation,
  SystemStatus,
} from '@/shared/api/contracts'

import { ApprovalsPanel } from './ApprovalsPanel'

const VIEW: ApprovalView = {
  id: 'network:demo-1',
  sandbox: 'demo-tls',
  title: 'api.example.com:443',
  detail: 'No matching allow rule (default deny)',
  options: [
    { id: 'allow', label: 'Allow' },
    { id: 'dismiss', label: 'Dismiss' },
  ],
}

const DETAIL: ApprovalDetailView = {
  ...VIEW,
  method: null,
  path: null,
  protocol: 'tcp',
  resourceType: 'net:domain',
  reason: 'approval required by policy (default deny)',
  createdAt: '2026-12-20T08:12:00.000Z',
}

function approvalOperation(id = 'op-approval'): Operation {
  return {
    id,
    type: 'policy.approval',
    status: 'succeeded',
    title: { code: 'op.policy.approval', params: {} },
    object: VIEW.id,
    queueClass: 'policy',
    createdAt: '2026-12-20T10:00:00.000Z',
    startedAt: '2026-12-20T10:00:00.000Z',
    finishedAt: '2026-12-20T10:00:01.000Z',
    steps: [
      {
        id: 'respond',
        title: { code: 'step.policy_approval.respond', params: {} },
        status: 'succeeded',
        detail: {},
        startedAt: '2026-12-20T10:00:00.000Z',
        finishedAt: '2026-12-20T10:00:00.000Z',
      },
      {
        id: 'verify',
        title: { code: 'step.policy_approval.verify', params: {} },
        status: 'succeeded',
        detail: {},
        startedAt: '2026-12-20T10:00:00.000Z',
        finishedAt: '2026-12-20T10:00:01.000Z',
      },
    ],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <ApprovalsPanel />
      </QueryClientProvider>
    ),
  })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  return render(<RouterProvider router={router} />)
}

function mockBase(approvals: ApprovalView[], options: { demo?: boolean } = {}) {
  vi.spyOn(api, 'systemStatus').mockResolvedValue({
    demo: options.demo ?? false,
  } as SystemStatus)
  const listSpy = vi
    .spyOn(api, 'listApprovals')
    .mockResolvedValue(approvals.map((item) => ({ ...item })))
  const detailSpy = vi
    .spyOn(api, 'readApproval')
    .mockResolvedValue({ ...DETAIL })
  vi.spyOn(api, 'getOperation').mockResolvedValue(approvalOperation())
  return { listSpy, detailSpy }
}

beforeEach(() => {
  vi.restoreAllMocks()
})

afterEach(async () => {
  await i18n.changeLanguage('ru')
})

describe('ApprovalsPanel — список', () => {
  it('показывает ожидающие запросы: песочница, адрес, причина, кнопка карточки', async () => {
    mockBase([VIEW])
    renderPanel()

    expect(await screen.findByText('demo-tls')).toBeInTheDocument()
    expect(screen.getByText('api.example.com:443')).toBeInTheDocument()
    expect(
      screen.getByText('Нет разрешающего правила для этого хоста'),
    ).toBeInTheDocument()
    expect(
      screen.queryByText('No matching allow rule (default deny)'),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Открыть' })).toBeInTheDocument()
    // Подписи колонок на месте
    for (const column of ['Песочница', 'Запрос', 'Причина', 'Действия']) {
      expect(
        screen.getByRole('columnheader', { name: column }),
      ).toBeInTheDocument()
    }
  })

  it('переводит известные причины, незнакомый шаблон прячет под раскрытием', async () => {
    mockBase([
      {
        ...VIEW,
        id: 'network:demo-2',
        detail: 'HTTP request requires approval',
      },
      {
        ...VIEW,
        id: 'network:demo-3',
        detail: 'approval required by policy "corp-baseline"',
      },
      { ...VIEW, id: 'network:demo-4', detail: 'custom deny reason' },
    ])
    renderPanel()

    expect(
      await screen.findByText('HTTP-запрос требует подтверждения'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Требуется подтверждение по политике «corp-baseline»'),
    ).toBeInTheDocument()
    const summary = screen.getByText('Нет разрешающего правила для этого хоста')
    const disclosure = summary.closest('details')
    expect(disclosure).not.toBeNull()
    expect(
      within(disclosure as HTMLElement).getByText('custom deny reason'),
    ).toBeInTheDocument()
  })

  it('пустой список — пустое состояние с кнопкой обновления', async () => {
    mockBase([])
    renderPanel()

    expect(
      await screen.findByText('Ожидающих запросов нет'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Обновить' })).toBeInTheDocument()
  })

  it('ошибка чтения списка — карточка с кодом, переводом, повтором и журналом', async () => {
    const user = userEvent.setup()
    const { listSpy } = mockBase([])
    listSpy.mockRejectedValueOnce(
      new ApiError(503, {
        code: 'network.approval_unavailable',
        params: { exitCode: 1 },
        technical: 'policy approval ls failed: exit 1',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderPanel()

    expect(
      await screen.findByText('Список запросов не получен'),
    ).toBeInTheDocument()
    const alert = screen.getByRole('alert')
    expect(
      within(alert).getByText('Код ошибки: network.approval_unavailable'),
    ).toBeInTheDocument()
    expect(
      within(alert).getByText(
        'Не удалось прочитать входящие запросы доступа: команда завершилась с кодом 1.',
      ),
    ).toBeInTheDocument()
    expect(
      within(alert).getByText('Технические подробности'),
    ).toBeInTheDocument()
    expect(
      within(alert).getByText('policy approval ls failed: exit 1'),
    ).toBeInTheDocument()
    expect(
      within(alert).getByRole('link', { name: 'Открыть журнал операций' }),
    ).toHaveAttribute('href', '/operations')

    listSpy.mockResolvedValue([{ ...VIEW }])
    await user.click(within(alert).getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByText('demo-tls')).toBeInTheDocument()
  })
})

describe('ApprovalsPanel — карточка и ответ', () => {
  it('карточка: подробности запроса и варианты «Разрешить» и «Отклонить»', async () => {
    const user = userEvent.setup()
    mockBase([VIEW])
    renderPanel()

    await screen.findByText('demo-tls')
    await user.click(screen.getByRole('button', { name: 'Открыть' }))

    const dialog = screen.getByRole('dialog', { name: 'Запрос доступа' })
    expect(
      await within(dialog).findByText('Песочница demo-tls просит доступ'),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('tcp')).toBeInTheDocument()
    expect(
      within(dialog).getByText('Нет разрешающего правила для этого хоста'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Требуется подтверждение по политике «default deny»',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Разрешить' }),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Отклонить' }),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Отмена' }),
    ).toBeInTheDocument()
  })

  it('ошибка чтения подробностей — карточка с кодом и повтором, варианты ответа остаются', async () => {
    const user = userEvent.setup()
    const { detailSpy } = mockBase([VIEW])
    detailSpy.mockRejectedValueOnce(
      new ApiError(503, {
        code: 'network.approval_unavailable',
        params: { exitCode: 1 },
        technical: 'policy approval inspect failed',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderPanel()

    await screen.findByText('demo-tls')
    await user.click(screen.getByRole('button', { name: 'Открыть' }))
    const dialog = screen.getByRole('dialog', { name: 'Запрос доступа' })
    expect(
      await within(dialog).findByText(
        'Подробности запроса недоступны — ответ можно дать по вариантам из списка.',
      ),
    ).toBeInTheDocument()
    const alert = within(dialog).getByRole('alert')
    expect(
      within(alert).getByText('Код ошибки: network.approval_unavailable'),
    ).toBeInTheDocument()
    expect(
      within(alert).getByText(
        'Не удалось прочитать входящие запросы доступа: команда завершилась с кодом 1.',
      ),
    ).toBeInTheDocument()
    expect(
      within(alert).getByText('policy approval inspect failed'),
    ).toBeInTheDocument()
    expect(
      within(alert).getByRole('link', { name: 'Открыть журнал операций' }),
    ).toHaveAttribute('href', '/operations')
    // Ошибка подробностей не мешает ответить по вариантам из списка
    expect(
      within(dialog).getByRole('button', { name: 'Разрешить' }),
    ).toBeEnabled()

    detailSpy.mockResolvedValue({ ...DETAIL })
    await user.click(within(alert).getByRole('button', { name: 'Повторить' }))
    expect(await within(dialog).findByText('tcp')).toBeInTheDocument()
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('ответ «Разрешить» подаёт операцию policy.approval, после успеха карточка закрыта', async () => {
    const user = userEvent.setup()
    mockBase([VIEW])
    const respond = vi
      .spyOn(api, 'respondApproval')
      .mockResolvedValue(approvalOperation())
    renderPanel()

    await screen.findByText('demo-tls')
    await user.click(screen.getByRole('button', { name: 'Открыть' }))
    await user.click(
      await within(screen.getByRole('dialog')).findByRole('button', {
        name: 'Разрешить',
      }),
    )

    expect(respond).toHaveBeenCalledWith('network:demo-1', 'allow')
    // Успешная операция закрывает карточку и показывает итог
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    const done = await screen.findByText(
      'Ответ отправлен, запрос снят с ожидания.',
    )
    // Уведомление закрывается вручную
    const notice = done.closest('[role="status"]')
    expect(notice).not.toBeNull()
    await user.click(
      within(notice as HTMLElement).getByRole('button', { name: 'Закрыть' }),
    )
    await waitFor(() => {
      expect(
        screen.queryByText('Ответ отправлен, запрос снят с ожидания.'),
      ).not.toBeInTheDocument()
    })
  })

  it('уведомление об ответе закрывается само через 8 секунд', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout'],
      shouldAdvanceTime: true,
    })
    try {
      const user = userEvent.setup({
        advanceTimers: vi.advanceTimersByTime,
      })
      mockBase([VIEW])
      vi.spyOn(api, 'respondApproval').mockResolvedValue(approvalOperation())
      renderPanel()

      await screen.findByText('demo-tls')
      await user.click(screen.getByRole('button', { name: 'Открыть' }))
      await user.click(
        await within(screen.getByRole('dialog')).findByRole('button', {
          name: 'Разрешить',
        }),
      )
      expect(
        await screen.findByText('Ответ отправлен, запрос снят с ожидания.'),
      ).toBeInTheDocument()

      act(() => {
        vi.advanceTimersByTime(8_000)
      })
      expect(
        screen.queryByText('Ответ отправлен, запрос снят с ожидания.'),
      ).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('истёкший запрос (409 approval_expired) — карточка с предложением перечитать', async () => {
    const user = userEvent.setup()
    mockBase([VIEW])
    vi.spyOn(api, 'respondApproval').mockRejectedValue(
      new ApiError(409, {
        code: 'network.approval_expired',
        params: {},
        technical: 'gone',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderPanel()

    await screen.findByText('demo-tls')
    await user.click(screen.getByRole('button', { name: 'Открыть' }))
    await user.click(
      await within(screen.getByRole('dialog')).findByRole('button', {
        name: 'Разрешить',
      }),
    )

    expect(
      await screen.findByText('Запрос уже не ждёт ответа'),
    ).toBeInTheDocument()
    const dialog = screen.getByRole('dialog')
    await user.click(
      within(dialog).getByRole('button', { name: 'Перечитать список' }),
    )
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
  })

  it('истёкший запрос: Ctrl+Enter перечитывает список — кнопка в карточке одна', async () => {
    const user = userEvent.setup()
    mockBase([VIEW])
    vi.spyOn(api, 'respondApproval').mockRejectedValue(
      new ApiError(409, {
        code: 'network.approval_expired',
        params: {},
        technical: 'gone',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderPanel()

    await screen.findByText('demo-tls')
    await user.click(screen.getByRole('button', { name: 'Открыть' }))
    await user.click(
      await within(screen.getByRole('dialog')).findByRole('button', {
        name: 'Разрешить',
      }),
    )
    await screen.findByText('Запрос уже не ждёт ответа')

    await user.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
  })

  it('прочая ошибка ответа — карточка ошибки с переведённым кодом', async () => {
    const user = userEvent.setup()
    mockBase([VIEW])
    vi.spyOn(api, 'respondApproval').mockRejectedValue(
      new ApiError(503, {
        code: 'network.approval_respond_failed',
        params: {},
        technical: 'cli failed',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderPanel()

    await screen.findByText('demo-tls')
    await user.click(screen.getByRole('button', { name: 'Открыть' }))
    await user.click(
      await within(screen.getByRole('dialog')).findByRole('button', {
        name: 'Разрешить',
      }),
    )

    expect(await screen.findByText('Ответ не отправлен')).toBeInTheDocument()
    expect(
      await screen.findByText(
        'Не удалось отправить ответ: команда завершилась с кодом {{exitCode}}.',
      ),
    ).toBeInTheDocument()
  })

  it('не-API ошибка ответа показывается карточкой с причиной', async () => {
    const user = userEvent.setup()
    mockBase([VIEW])
    vi.spyOn(api, 'respondApproval').mockRejectedValue(
      new Error('network down'),
    )
    renderPanel()

    await screen.findByText('demo-tls')
    await user.click(screen.getByRole('button', { name: 'Открыть' }))
    await user.click(
      await within(screen.getByRole('dialog')).findByRole('button', {
        name: 'Разрешить',
      }),
    )

    expect(await screen.findByText('Ответ не отправлен')).toBeInTheDocument()
    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
  })
})

describe('ApprovalsPanel — демо-режим', () => {
  it('список читается, ответ недоступен: кнопки вариантов скрыты с пояснением', async () => {
    const user = userEvent.setup()
    const respond = vi.spyOn(api, 'respondApproval')
    mockBase([VIEW], { demo: true })
    renderPanel()

    expect(await screen.findByText('demo-tls')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Демо-режим: ответ недоступен — список запросов можно просмотреть.',
      ),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Открыть' }))
    const dialog = screen.getByRole('dialog', { name: 'Запрос доступа' })
    expect(
      await within(dialog).findByText(
        'Демо-режим: ответ недоступен — список запросов можно просмотреть.',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).queryByRole('button', { name: 'Разрешить' }),
    ).not.toBeInTheDocument()
    expect(
      within(dialog).queryByRole('button', { name: 'Отклонить' }),
    ).not.toBeInTheDocument()
    // Закрыть — и крестиком диалога, и кнопкой в подвале
    expect(
      within(dialog).getAllByRole('button', { name: 'Закрыть' }).length,
    ).toBeGreaterThan(0)
    expect(respond).not.toHaveBeenCalled()
  })
})
