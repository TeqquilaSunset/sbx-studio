// Тесты виджета «что если» (T-3.2.2, FR-NET-09): вердикты — разрешено с
// ссылкой на правило (открывает карточку), запрещено по умолчанию,
// запрещено правилом; URL переключает проверку на HTTP; ошибки ядра —
// карточкой. Запрос песочницы идёт в тело проверки.

import { render, screen, waitFor } from '@testing-library/react'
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
import type { PolicyCheckView } from '@/shared/api/domains/network-inspect'
import type { SandboxSummary, SystemStatus } from '@/shared/api/contracts'

import { WhatIfCheck } from './WhatIfCheck'

function sandbox(name: string, status = 'stopped'): SandboxSummary {
  return {
    name,
    id: `${name}-id`,
    agent: 'shell',
    status,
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

function checkView(overrides: Partial<PolicyCheckView> = {}): PolicyCheckView {
  return {
    kind: 'network',
    allowed: false,
    action: 'net:connect:tcp',
    context: 'global',
    denyKind: 'implicit',
    reason: 'No matching allow rule (default deny)',
    ruleId: null,
    resourceType: 'net:domain',
    resourceValue: 'blocked.example.com:443',
    target: 'blocked.example.com:443',
    method: null,
    governanceActive: false,
    ...overrides,
  }
}

function renderWidget() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <WhatIfCheck />
      </QueryClientProvider>
    ),
  })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  return render(<RouterProvider router={router} />)
}

function mockBase() {
  vi.spyOn(api, 'listSandboxes').mockResolvedValue([
    sandbox('dotnet10'),
    sandbox('sbx-kit-builder', 'running'),
  ])
  vi.spyOn(api, 'systemStatus').mockResolvedValue({
    demo: false,
  } as SystemStatus)
  vi.spyOn(api, 'readRuleDetails').mockResolvedValue({
    id: 'rule-1',
    editable: true,
    resources: ['api.nuget.org:443'],
    httpQuery: [],
  } as never)
}

beforeEach(() => {
  vi.restoreAllMocks()
})

afterEach(async () => {
  await i18n.changeLanguage('ru')
})

describe('WhatIfCheck — вердикты', () => {
  it('разрешено: вердикт, причина и ссылка на правило, открывающая карточку', async () => {
    const user = userEvent.setup()
    mockBase()
    vi.spyOn(api, 'checkPolicy').mockResolvedValue(
      checkView({
        allowed: true,
        context: 'sandbox:dotnet10',
        denyKind: null,
        reason: null,
        ruleId: 'rule-1',
        resourceValue: 'api.nuget.org:443',
        target: 'api.nuget.org',
      }),
    )
    renderWidget()

    await user.type(await screen.findByLabelText('Адрес'), 'api.nuget.org')
    await user.selectOptions(screen.getByLabelText(/Песочница/), 'dotnet10')
    await user.click(screen.getByRole('button', { name: 'Проверить' }))

    expect(await screen.findByText('разрешено')).toBeInTheDocument()
    expect(screen.getByText('rule-1')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Открыть карточку правила' }),
    ).toBeInTheDocument()

    await user.click(
      screen.getByRole('button', { name: 'Открыть карточку правила' }),
    )
    const card = await screen.findByTestId('rule-details')
    expect(card).toBeInTheDocument()
    expect(screen.getByText('Правило rule-1')).toBeInTheDocument()
    // Ресурс из подробностей правила
    expect(screen.getAllByText('api.nuget.org:443').length).toBeGreaterThan(0)
  })

  it('запрещено по умолчанию: вердикт implicit без ссылки на правило', async () => {
    const user = userEvent.setup()
    mockBase()
    const check = vi.spyOn(api, 'checkPolicy').mockResolvedValue(checkView())
    renderWidget()

    await user.type(
      await screen.findByLabelText('Адрес'),
      'blocked.example.com',
    )
    await user.click(screen.getByRole('button', { name: 'Проверить' }))

    expect(
      await screen.findByText(
        'запрещено по умолчанию — нет разрешающего правила',
      ),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Открыть карточку правила' }),
    ).not.toBeInTheDocument()
    await waitFor(() =>
      expect(check).toHaveBeenCalledWith({
        kind: 'network',
        target: 'blocked.example.com',
        protocol: 'tcp',
      }),
    )
  })

  it('запрещено правилом (иной denyKind) — вердикт с правилом', async () => {
    const user = userEvent.setup()
    mockBase()
    vi.spyOn(api, 'checkPolicy').mockResolvedValue(
      checkView({
        denyKind: 'rule',
        ruleId: 'deny-rule',
        reason: 'Denied by rule',
      }),
    )
    renderWidget()

    await user.type(await screen.findByLabelText('Адрес'), 'bad.example.com')
    await user.click(screen.getByRole('button', { name: 'Проверить' }))

    expect(await screen.findByText('запрещено правилом')).toBeInTheDocument()
    expect(screen.getByText('deny-rule')).toBeInTheDocument()
  })

  it('URL в поле переключает проверку на HTTP с выбором метода', async () => {
    const user = userEvent.setup()
    mockBase()
    const check = vi
      .spyOn(api, 'checkPolicy')
      .mockResolvedValue(checkView({ kind: 'http' }))
    renderWidget()

    await user.type(
      await screen.findByLabelText('Адрес'),
      'https://api.example.com/v1/models',
    )
    // Вид проверки меняется: вместо протокола появляется метод
    expect(screen.getByLabelText('Метод')).toBeInTheDocument()
    expect(screen.queryByLabelText('Протокол')).not.toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Метод'), 'POST')
    await user.click(screen.getByRole('button', { name: 'Проверить' }))

    await waitFor(() =>
      expect(check).toHaveBeenCalledWith({
        kind: 'http',
        target: 'https://api.example.com/v1/models',
        method: 'POST',
      }),
    )
  })

  it('ошибка ядра показывается карточкой с кодом', async () => {
    const user = userEvent.setup()
    mockBase()
    vi.spyOn(api, 'checkPolicy').mockRejectedValue(
      new ApiError(400, {
        code: 'network.check_invalid',
        params: { reason: 'empty' },
        technical: 'bad target',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderWidget()

    await user.type(await screen.findByLabelText('Адрес'), '???')
    await user.click(screen.getByRole('button', { name: 'Проверить' }))

    expect(
      await screen.findByText(/Не удалось разобрать адрес для проверки/),
    ).toBeInTheDocument()
  })

  it('не-API сбой проверки показывается карточкой с причиной', async () => {
    const user = userEvent.setup()
    mockBase()
    vi.spyOn(api, 'checkPolicy').mockRejectedValue(new Error('network down'))
    renderWidget()

    await user.type(await screen.findByLabelText('Адрес'), 'example.com')
    await user.click(screen.getByRole('button', { name: 'Проверить' }))

    expect(await screen.findByText('Проверка не выполнена')).toBeInTheDocument()
    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
  })
})
