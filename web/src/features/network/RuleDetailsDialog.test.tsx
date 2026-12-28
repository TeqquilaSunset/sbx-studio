// Тесты карточки подробностей правила (T-3.2.3, FR-NET-04): изменяемое
// правило — команда удаления и действие «Удалить» операцией
// `policy.rule.remove`; неизменяемое — пояснение без действия; расширенное
// HTTP-правило — метод, путь и параметры. В демо-режиме удаление скрыто.

import { render, screen, waitFor, within } from '@testing-library/react'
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
import { api } from '@/shared/api'
import type { RuleDetailView } from '@/shared/api/domains/network-inspect'
import type { Operation, SystemStatus } from '@/shared/api/contracts'

import { RuleDetailsDialog } from './RuleDetailsDialog'

function operation(id = 'op-remove'): Operation {
  return {
    id,
    type: 'policy.rule.remove',
    status: 'succeeded',
    title: { code: 'op.policy.rule.remove', params: { ruleId: 'r1' } },
    object: 'dotnet10',
    queueClass: 'sandbox:dotnet10',
    createdAt: '2026-12-20T10:00:00.000Z',
    startedAt: '2026-12-20T10:00:00.000Z',
    finishedAt: '2026-12-20T10:00:01.000Z',
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function detail(overrides: Partial<RuleDetailView> = {}): RuleDetailView {
  return {
    id: 'rule-1',
    name: 'rule-1',
    policyId: 'policy-1',
    policyName: null,
    scope: 'sandbox:dotnet10',
    appliesTo: 'sandbox:dotnet10',
    resourceType: 'network',
    decision: 'allow',
    resources: ['api.nuget.org:443'],
    origin: 'scoped',
    layer: 'local',
    status: 'active',
    editable: true,
    sandboxId: 'dotnet10',
    source: 'local',
    createdVia: 'added',
    actions: ['net:connect:tcp'],
    removeCommand: 'sbx policy rm network --id rule-1 --sandbox dotnet10',
    note: null,
    httpMethod: null,
    httpPath: null,
    httpQuery: [],
    ...overrides,
  }
}

function renderDialog(props: { ruleId: string | null; sandbox?: string }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <RuleDetailsDialog {...props} onClose={() => {}} />
      </QueryClientProvider>
    ),
  })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  return render(<RouterProvider router={router} />)
}

function mockBase(overrides: Partial<SystemStatus> = {}) {
  vi.spyOn(api, 'systemStatus').mockResolvedValue({
    demo: false,
    ...overrides,
  } as SystemStatus)
  vi.spyOn(api, 'getOperation').mockResolvedValue(operation())
}

beforeEach(() => {
  vi.restoreAllMocks()
})

afterEach(async () => {
  await i18n.changeLanguage('ru')
})

describe('RuleDetailsDialog — состав карточки', () => {
  it('изменяемое правило: поля, команда удаления и действие «Удалить»', async () => {
    mockBase()
    const details = vi.spyOn(api, 'readRuleDetails').mockResolvedValue(detail())
    const remove = vi
      .spyOn(api, 'removeSandboxRule')
      .mockResolvedValue(operation('op-rm'))
    renderDialog({ ruleId: 'rule-1' })

    expect(await screen.findByTestId('rule-details')).toBeInTheDocument()
    expect(details).toHaveBeenCalledWith('rule-1')
    expect(screen.getByText('разрешено')).toBeInTheDocument()
    expect(screen.getByText('локально')).toBeInTheDocument()
    expect(screen.getByText('sandbox:dotnet10')).toBeInTheDocument()
    expect(
      screen.getAllByText(
        'sbx policy rm network --id rule-1 --sandbox dotnet10',
      ).length,
    ).toBeGreaterThan(0)

    await userEvent.click(screen.getByRole('button', { name: 'Удалить' }))
    // Два диалога: карточка и вложенное подтверждение; ищем подтверждение по имени
    const dialog = screen.getByRole('dialog', { name: /Удаление правила/ })
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Удалить' }),
    )
    await waitFor(() =>
      expect(remove).toHaveBeenCalledWith('dotnet10', 'rule-1'),
    )
    expect(
      await screen.findByText(
        'Операция запущена — ход виден в панели операций.',
      ),
    ).toBeInTheDocument()
  })

  it('Ctrl+Enter открывает подтверждение удаления изменяемого правила', async () => {
    const user = userEvent.setup()
    mockBase()
    vi.spyOn(api, 'readRuleDetails').mockResolvedValue(detail())
    vi.spyOn(api, 'removeSandboxRule').mockResolvedValue(operation('op-rm'))
    renderDialog({ ruleId: 'rule-1' })

    expect(await screen.findByTestId('rule-details')).toBeInTheDocument()
    screen.getByRole('dialog', { name: 'Правило rule-1' }).focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(
      await screen.findByRole('dialog', { name: /Удаление правила/ }),
    ).toBeInTheDocument()
  })

  it('Ctrl+Enter не действует, когда правило удалить нельзя', async () => {
    const user = userEvent.setup()
    mockBase()
    vi.spyOn(api, 'readRuleDetails').mockResolvedValue(
      detail({
        editable: false,
        source: 'kit',
        removeCommand: null,
        note: 'network.rule_immutable',
      }),
    )
    const remove = vi.spyOn(api, 'removeSandboxRule')
    renderDialog({ ruleId: 'rule-kit' })

    expect(await screen.findByTestId('rule-details')).toBeInTheDocument()
    screen.getByRole('dialog', { name: 'Правило rule-kit' }).focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(
      screen.queryByRole('dialog', { name: /Удаление правила/ }),
    ).toBeNull()
    expect(remove).not.toHaveBeenCalled()
  })

  it('неизменяемое правило: пояснение без команды и действия', async () => {
    mockBase()
    vi.spyOn(api, 'readRuleDetails').mockResolvedValue(
      detail({
        editable: false,
        source: 'kit',
        removeCommand: null,
        note: 'network.rule_immutable',
      }),
    )
    renderDialog({ ruleId: 'rule-kit' })

    expect(await screen.findByTestId('rule-details')).toBeInTheDocument()
    expect(screen.getByText('кит')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Правило пришло с китом или задано политикой по умолчанию: удалить его из приложения нельзя.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Удалить' }),
    ).not.toBeInTheDocument()
    expect(screen.queryByText(/policy rm/)).not.toBeInTheDocument()
  })

  it('расширенное HTTP-правило: метод, путь и параметры запроса', async () => {
    mockBase()
    vi.spyOn(api, 'readRuleDetails').mockResolvedValue(
      detail({
        resourceType: 'http',
        editable: false,
        httpMethod: 'GET',
        httpPath: '/v1/data',
        httpQuery: ['expand=details'],
        removeCommand: null,
      }),
    )
    renderDialog({ ruleId: 'rule-http' })

    expect(await screen.findByTestId('rule-details')).toBeInTheDocument()
    expect(screen.getByText('GET')).toBeInTheDocument()
    expect(screen.getByText('/v1/data')).toBeInTheDocument()
    expect(screen.getByText('expand=details')).toBeInTheDocument()
    expect(screen.getByText('http')).toBeInTheDocument()
  })

  it('правило не найдено — карточка с кодом network.rule_not_found', async () => {
    mockBase()
    const { ApiError } = await import('@/shared/api')
    vi.spyOn(api, 'readRuleDetails').mockRejectedValue(
      new ApiError(404, {
        code: 'network.rule_not_found',
        params: { ruleId: 'gone', sandbox: '' },
        technical: 'missing',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderDialog({ ruleId: 'gone' })

    expect(
      await screen.findByText(/не найдено у песочницы/),
    ).toBeInTheDocument()
  })

  it('не-API сбой чтения подробностей показывает карточку с причиной', async () => {
    mockBase()
    vi.spyOn(api, 'readRuleDetails').mockRejectedValue(
      new Error('network down'),
    )
    renderDialog({ ruleId: 'rule-1' })

    expect(
      await screen.findByText('Подробности правила не получены'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
  })

  it('не-API сбой удаления показывает карточку с причиной', async () => {
    mockBase()
    vi.spyOn(api, 'readRuleDetails').mockResolvedValue(detail())
    vi.spyOn(api, 'removeSandboxRule').mockRejectedValue(
      new Error('network down'),
    )
    renderDialog({ ruleId: 'rule-1' })

    await userEvent.click(
      await screen.findByRole('button', { name: 'Удалить' }),
    )
    const dialog = screen.getByRole('dialog', { name: /Удаление правила/ })
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Удалить' }),
    )

    expect(await screen.findByText('Правило не изменено')).toBeInTheDocument()
    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
  })

  it('в демо-режиме удаление скрыто', async () => {
    mockBase({ demo: true })
    vi.spyOn(api, 'readRuleDetails').mockResolvedValue(detail())
    renderDialog({ ruleId: 'rule-1' })

    expect(await screen.findByTestId('rule-details')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Удалить' }),
    ).not.toBeInTheDocument()
    // Команда удаления остаётся видимой — её можно скопировать
    expect(screen.getAllByText(/policy rm/).length).toBeGreaterThan(0)
  })
})
