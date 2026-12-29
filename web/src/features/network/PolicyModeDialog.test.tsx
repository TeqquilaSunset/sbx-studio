// Тесты смены режима глобальной политики (T-3.2.4, FR-NET-10): последствия
// с живыми фактами (локальные правила, работающие песочницы, демон),
// подтверждение второго класса (balanced/deny-all) и третьего класса
// (allow-all — шаг 2 с вводом слова); в демо-режиме действия скрыты.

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
import type {
  Operation,
  SandboxSummary,
  SystemStatus,
} from '@/shared/api/contracts'
import type { RuleView } from '@/shared/api/domains/network-rules'

import { PolicyModeActions } from './PolicyModeActions'
import { PolicyModeDialog } from './PolicyModeDialog'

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

function rule(overrides: Partial<RuleView> = {}): RuleView {
  return {
    id: 'rule',
    decision: 'allow',
    resources: ['api.example.com:443'],
    source: 'local',
    editable: true,
    note: null,
    ...overrides,
  }
}

function operation(type: string): Operation {
  return {
    id: `op-${type}`,
    type,
    status: 'running',
    title: { code: `op.${type}`, params: {} },
    object: null,
    queueClass: 'policy',
    createdAt: '2026-12-20T10:00:00.000Z',
    startedAt: '2026-12-20T10:00:00.000Z',
    finishedAt: null,
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function renderWith(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    ),
  })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  return render(<RouterProvider router={router} />)
}

function mockFacts(options: { demo?: boolean } = {}) {
  vi.spyOn(api, 'systemStatus').mockResolvedValue({
    demo: options.demo ?? false,
  } as SystemStatus)
  vi.spyOn(api, 'listSandboxes').mockResolvedValue([
    sandbox('dotnet10', 'running'),
    sandbox('sbx-kit-builder'),
  ])
  vi.spyOn(api, 'listSandboxRules').mockImplementation(async (name) => {
    if (name === 'dotnet10') {
      return [rule(), rule({ id: 'rule-2' })]
    }
    // У китовой песочницы правило неизменяемо — в счёт не попадает
    return [rule({ id: 'kit', editable: false, source: 'kit' })]
  })
  vi.spyOn(api, 'getOperation').mockResolvedValue(operation('policy.init'))
}

beforeEach(() => {
  vi.restoreAllMocks()
})

afterEach(async () => {
  await i18n.changeLanguage('ru')
})

describe('PolicyModeDialog — подтверждения', () => {
  it('второй класс: последствия с живыми фактами и смена режима', async () => {
    const user = userEvent.setup()
    mockFacts()
    const change = vi
      .spyOn(api, 'changePolicyMode')
      .mockResolvedValue(operation('policy.init'))
    const onSubmitted = vi.fn()
    renderWith(
      <PolicyModeDialog
        open
        currentMode="balanced"
        onClose={() => {}}
        onSubmitted={onSubmitted}
      />,
    )

    // Живые факты: 2 изменяемых правила (третий — кит), 1 работающая песочница
    expect(
      await screen.findByText('Пропадут локальные правила песочниц: 2.'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Будет остановлена работающая песочница: 1.'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Демон sbx будет перезапущен — журнал отсечённых очистится.',
      ),
    ).toBeInTheDocument()
    // Текущий режим в списке не предлагается
    expect(
      screen.queryByRole('radio', { name: 'сбалансированная' }),
    ).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Сменить режим' }))

    await waitFor(() => expect(change).toHaveBeenCalledWith('deny-all'))
    await waitFor(() =>
      expect(onSubmitted).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'policy.init' }),
      ),
    )
  })

  it('третий класс «разрешено всё»: шаг 2 с вводом слова', async () => {
    const user = userEvent.setup()
    mockFacts()
    const change = vi
      .spyOn(api, 'changePolicyMode')
      .mockResolvedValue(operation('policy.init'))
    const onSubmitted = vi.fn()
    renderWith(
      <PolicyModeDialog
        open
        currentMode="deny-all"
        onClose={() => {}}
        onSubmitted={onSubmitted}
      />,
    )

    await user.click(
      await screen.findByRole('radio', { name: 'разрешено всё' }),
    )
    // Первый шаг — только «Продолжить»
    await user.click(screen.getByRole('button', { name: 'Продолжить' }))

    expect(
      screen.getByText('Подтверждение режима «разрешено всё»'),
    ).toBeInTheDocument()
    const input = screen.getByTestId('policy-mode-confirm-input')
    const confirm = screen.getByRole('button', { name: 'Сменить режим' })
    expect(confirm).toBeDisabled()

    await user.type(input, 'разрешить всё')
    expect(confirm).toBeEnabled()
    await user.click(confirm)

    await waitFor(() => expect(change).toHaveBeenCalledWith('allow-all'))
    await waitFor(() => expect(onSubmitted).toHaveBeenCalled())
  })

  it('Ctrl+Enter вызывает основное действие шага', async () => {
    const user = userEvent.setup()
    mockFacts()
    const change = vi
      .spyOn(api, 'changePolicyMode')
      .mockResolvedValue(operation('policy.init'))
    renderWith(
      <PolicyModeDialog
        open
        currentMode="balanced"
        onClose={() => {}}
        onSubmitted={() => {}}
      />,
    )
    await screen.findByText('Пропадут локальные правила песочниц: 2.')
    screen.getByRole('dialog').focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() => expect(change).toHaveBeenCalledWith('deny-all'))
  })

  it('Ctrl+Enter на шаге 2 не подтверждает, пока слово не совпало', async () => {
    const user = userEvent.setup()
    mockFacts()
    const change = vi
      .spyOn(api, 'changePolicyMode')
      .mockResolvedValue(operation('policy.init'))
    renderWith(
      <PolicyModeDialog
        open
        currentMode="deny-all"
        onClose={() => {}}
        onSubmitted={() => {}}
      />,
    )
    await user.click(
      await screen.findByRole('radio', { name: 'разрешено всё' }),
    )
    screen.getByRole('dialog').focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(await screen.findByTestId('policy-mode-step-2')).toBeInTheDocument()
    expect(change).not.toHaveBeenCalled()
    screen.getByTestId('policy-mode-confirm-input').focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(change).not.toHaveBeenCalled()
  })

  it('не-API сбой смены режима показывает карточку в диалоге', async () => {
    const user = userEvent.setup()
    mockFacts()
    vi.spyOn(api, 'changePolicyMode').mockRejectedValue(
      new Error('network down'),
    )
    renderWith(
      <PolicyModeDialog
        open
        currentMode="balanced"
        onClose={() => {}}
        onSubmitted={() => {}}
      />,
    )

    await screen.findByText('Пропадут локальные правила песочниц: 2.')
    await user.click(screen.getByRole('button', { name: 'Сменить режим' }))

    expect(await screen.findByText('Действие не выполнено')).toBeInTheDocument()
    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
  })
})

describe('PolicyModeActions — режимы показа', () => {
  it('в демо-режиме действия скрыты с пояснением', async () => {
    mockFacts({ demo: true })
    renderWith(<PolicyModeActions />)

    expect(
      await screen.findByText(
        'Демо-режим: режим глобальной политики не меняется — действие меняет настоящий sbx.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Сменить режим…' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Применить правила сейчас' }),
    ).not.toBeInTheDocument()
  })

  it('применение правил — подтверждение и операция policy.refresh', async () => {
    const user = userEvent.setup()
    mockFacts()
    const refresh = vi
      .spyOn(api, 'refreshPolicy')
      .mockResolvedValue(operation('policy.refresh'))
    vi.spyOn(api, 'getGlobalPolicy').mockResolvedValue({
      mode: 'deny-all',
      source: 'diagnose',
    })
    renderWith(<PolicyModeActions />)

    await user.click(
      await screen.findByRole('button', { name: 'Применить правила сейчас' }),
    )
    const dialog = screen.getByRole('dialog', {
      name: 'Применить правила сейчас?',
    })
    expect(
      within(dialog).getByText(
        'Правила удалённого управления применятся к новым соединениям без перезапуска демона и остановки песочниц.',
      ),
    ).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Применить' }))

    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    expect(
      await screen.findByText(
        'Операция запущена — ход виден в панели операций.',
      ),
    ).toBeInTheDocument()
  })

  it('не-API сбой применения правил показывает карточку с причиной', async () => {
    const user = userEvent.setup()
    mockFacts()
    vi.spyOn(api, 'refreshPolicy').mockRejectedValue(new Error('network down'))
    vi.spyOn(api, 'getGlobalPolicy').mockResolvedValue({
      mode: 'deny-all',
      source: 'diagnose',
    })
    renderWith(<PolicyModeActions />)

    await user.click(
      await screen.findByRole('button', { name: 'Применить правила сейчас' }),
    )
    const dialog = screen.getByRole('dialog', {
      name: 'Применить правила сейчас?',
    })
    await user.click(within(dialog).getByRole('button', { name: 'Применить' }))

    expect(await screen.findByText('Действие не выполнено')).toBeInTheDocument()
    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
  })
})
