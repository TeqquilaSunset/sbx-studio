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
import { ApiError, api } from '@/shared/api'
import type {
  Operation,
  ProfileView,
  RuleView,
  SystemStatus,
} from '@/shared/api/contracts'

import { SandboxRulesPanel } from './SandboxRulesPanel'

function rule(overrides: Partial<RuleView> = {}): RuleView {
  return {
    id: 'rule-local',
    decision: 'allow',
    resources: ['api.nuget.org:443'],
    source: 'local',
    editable: true,
    note: null,
    ...overrides,
  }
}

function profileView(extraAllow: string[] = []): ProfileView {
  return {
    profile: {
      schema: 1,
      id: 'dotnet-profile',
      title: 'Dotnet profile',
      library: null,
      image: 'opencode',
      imageVersion: null,
      sandbox: {
        name: 'dotnet10',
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
    object: 'dotnet10',
    queueClass: 'sandbox:dotnet10',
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

function renderPanel(sandbox = 'dotnet10') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <SandboxRulesPanel sandbox={sandbox} />
      </QueryClientProvider>
    ),
  })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  return render(<RouterProvider router={router} />)
}

function mockBase(
  rules: RuleView[],
  options: { demo?: boolean; profiles?: ProfileView[] } = {},
) {
  vi.spyOn(api, 'systemStatus').mockResolvedValue({
    demo: options.demo ?? false,
  } as SystemStatus)
  vi.spyOn(api, 'listSandboxRules').mockResolvedValue(rules)
  vi.spyOn(api, 'listProfiles').mockResolvedValue({
    profiles: options.profiles ?? [],
    unreadableFiles: [],
  })
  vi.spyOn(api, 'getOperation').mockResolvedValue(operation())
}

beforeEach(() => {
  vi.restoreAllMocks()
})

afterEach(async () => {
  await i18n.changeLanguage('ru')
})

describe('SandboxRulesPanel — источники и изменяемость', () => {
  it('показывает источники правил и замок у неизменяемого', async () => {
    mockBase([
      rule({
        id: 'local',
        source: 'local',
        editable: true,
        resources: ['local.example:443'],
      }),
      rule({
        id: 'kit',
        source: 'kit',
        editable: false,
        resources: ['**'],
        note: { code: 'network.rule_immutable', params: {} },
      }),
      rule({
        id: 'approval',
        source: 'approval',
        editable: true,
        resources: ['approval.example:443'],
      }),
    ])
    renderPanel()

    expect(await screen.findByText('local.example:443')).toBeInTheDocument()
    expect(screen.getByText('локально')).toBeInTheDocument()
    expect(screen.getByText('кит')).toBeInTheDocument()
    expect(screen.getByText('из разрешения')).toBeInTheDocument()
    expect(
      screen.getByText(/Правило неизменяемо|Неизменяемое правило/),
    ).toBeInTheDocument()
    // Удалить можно только изменяемые правила (два), у кита — замок
    expect(screen.getAllByRole('button', { name: 'Удалить' })).toHaveLength(2)
    // Песочница зафиксирована (карточка): таблица подписана её именем,
    // выбора песочницы внутри панели нет
    expect(
      screen.getByRole('table', { name: 'Правила сети песочницы dotnet10' }),
    ).toBeInTheDocument()
    expect(screen.queryByLabelText('Песочница')).not.toBeInTheDocument()
  })
})

describe('SandboxRulesPanel — форма', () => {
  it('проверяет хост при вводе и отправляет операцию policy.rule', async () => {
    const user = userEvent.setup()
    mockBase([])
    const create = vi
      .spyOn(api, 'createSandboxRule')
      .mockResolvedValue(operation())
    renderPanel()

    const input = await screen.findByLabelText('Ресурсы')
    await user.type(input, 'https://bad.example')
    expect(screen.getByText(/Схема в записи не нужна/)).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Добавить правило' }),
    ).toBeDisabled()

    await user.clear(input)
    await user.type(input, 'example.com:443, *.example.org')
    expect(
      screen.queryByText(/Схема в записи не нужна/),
    ).not.toBeInTheDocument()
    const submit = screen.getByRole('button', { name: 'Добавить правило' })
    expect(submit).toBeEnabled()
    await user.click(submit)

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith('dotnet10', {
        decision: 'allow',
        resources: ['example.com:443', '*.example.org'],
      }),
    )
    expect(
      await screen.findByText(
        'Операция запущена — ход виден в панели операций.',
      ),
    ).toBeInTheDocument()
  })

  it('добавляет запрет операцией policy.rule с решением deny', async () => {
    const user = userEvent.setup()
    mockBase([])
    const create = vi
      .spyOn(api, 'createSandboxRule')
      .mockResolvedValue(operation())
    renderPanel()

    await user.selectOptions(await screen.findByLabelText('Решение'), 'deny')
    await user.type(
      await screen.findByLabelText('Ресурсы'),
      'telemetry.example.org',
    )
    await user.click(screen.getByRole('button', { name: 'Добавить правило' }))

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith('dotnet10', {
        decision: 'deny',
        resources: ['telemetry.example.org'],
      }),
    )
  })

  it('показывает конфликт противоположного правила', async () => {
    const user = userEvent.setup()
    mockBase([])
    vi.spyOn(api, 'createSandboxRule').mockRejectedValue(
      new ApiError(409, {
        code: 'network.rule_conflict',
        params: {
          sandbox: 'dotnet10',
          decision: 'allow',
          existing: 'deny-1',
        },
        technical: 'conflict',
        details: [],
        hints: ['network.hint.remove_existing'],
        output: '',
      }),
    )
    renderPanel()

    await user.type(await screen.findByLabelText('Ресурсы'), 'example.com:443')
    await user.click(screen.getByRole('button', { name: 'Добавить правило' }))

    expect(
      await screen.findByText(
        /уже есть противоположное правило для ресурса \(deny-1\)/,
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Сначала удалите существующее противоположное правило/),
    ).toBeInTheDocument()
  })

  it('удаляет локальное правило с подтверждением', async () => {
    const user = userEvent.setup()
    mockBase([rule({ id: 'rule-local' })])
    const remove = vi
      .spyOn(api, 'removeSandboxRule')
      .mockResolvedValue(operation('op-remove'))
    renderPanel()

    await user.click(await screen.findByRole('button', { name: 'Удалить' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/Удаление правила/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))

    await waitFor(() =>
      expect(remove).toHaveBeenCalledWith('dotnet10', 'rule-local'),
    )
  })

  it('не-API сбой добавления правила показывает карточку с причиной', async () => {
    const user = userEvent.setup()
    mockBase([])
    vi.spyOn(api, 'createSandboxRule').mockRejectedValue(
      new Error('network down'),
    )
    renderPanel()

    await user.type(await screen.findByLabelText('Ресурсы'), 'example.com:443')
    await user.click(screen.getByRole('button', { name: 'Добавить правило' }))

    expect(await screen.findByText('Правило не изменено')).toBeInTheDocument()
    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
  })

  it('в демо-режиме правила только для чтения с объяснением', async () => {
    mockBase([rule({ id: 'rule-local' })], { demo: true })
    renderPanel()

    expect(
      await screen.findByText(/Демо-режим: правила не меняются/),
    ).toBeInTheDocument()
    expect(await screen.findByText('api.nuget.org:443')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Добавить правило' }),
    ).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Удалить' })).toBeDisabled()
  })

  it('без sbx показывает объяснение и действие вместо ошибки 503', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue({
      demo: false,
      sbx: null,
      warning: { code: 'sbx.not_found', params: {} },
    } as SystemStatus)
    vi.spyOn(api, 'listSandboxRules').mockRejectedValue(
      new ApiError(503, {
        code: 'system.no_sbx',
        params: {},
        technical: 'sbx client is unavailable',
        details: [],
        hints: [],
        output: '',
      }),
    )
    vi.spyOn(api, 'getOperation').mockResolvedValue(operation())
    renderPanel()

    expect(
      await screen.findByText('sbx не найден на этой машине'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Открыть мастер первого запуска' }),
    ).toBeInTheDocument()
    expect(screen.queryByText('system.no_sbx')).not.toBeInTheDocument()
  })
})

describe('SandboxRulesPanel — «запомнить в профиле» (FR-PRF-15)', () => {
  it('подаёт правило и дописывает хосты в network.extraAllow профиля песочницы', async () => {
    const user = userEvent.setup()
    mockBase([], { profiles: [profileView()] })
    const create = vi
      .spyOn(api, 'createSandboxRule')
      .mockResolvedValue(operation('op-rule-remember'))
    const update = vi
      .spyOn(api, 'updateProfile')
      .mockResolvedValue(profileView(['api.example.com:443']))
    renderPanel()

    await user.type(
      await screen.findByLabelText('Ресурсы'),
      'api.example.com:443',
    )
    const remember = screen.getByLabelText('Запомнить в профиле')
    await user.click(remember)
    expect(remember).toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Добавить правило' }))

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith('dotnet10', {
        decision: 'allow',
        resources: ['api.example.com:443'],
      }),
    )
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(
        'dotnet-profile',
        expect.objectContaining({
          id: 'dotnet-profile',
          network: { extraAllow: ['api.example.com:443'] },
        }),
      ),
    )
    expect(
      await screen.findByText(
        'Запомнено в профиле: api.example.com:443. При каждом запуске правило выдаётся снова.',
      ),
    ).toBeInTheDocument()
  })

  it('без профиля флажок выключен с пояснением', async () => {
    mockBase([], { profiles: [] })
    renderPanel()

    const remember = await screen.findByLabelText('Запомнить в профиле')
    await waitFor(() => expect(remember).toBeDisabled())
    expect(
      screen.getByText(
        'Песочница создана вне профиля — запомнить правило негде',
      ),
    ).toBeInTheDocument()
  })

  it('не дублирует уже запомненный хост', async () => {
    const user = userEvent.setup()
    mockBase([], { profiles: [profileView(['api.example.com:443'])] })
    const create = vi
      .spyOn(api, 'createSandboxRule')
      .mockResolvedValue(operation('op-rule-remember'))
    const update = vi.spyOn(api, 'updateProfile')
    renderPanel()

    await user.type(
      await screen.findByLabelText('Ресурсы'),
      'api.example.com:443',
    )
    expect(screen.getByText('Уже запомнено в профиле')).toBeInTheDocument()
    await user.click(screen.getByLabelText('Запомнить в профиле'))
    await user.click(screen.getByRole('button', { name: 'Добавить правило' }))

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith('dotnet10', {
        decision: 'allow',
        resources: ['api.example.com:443'],
      }),
    )
    expect(update).not.toHaveBeenCalled()
  })

  it('для запрета запоминание недоступно', async () => {
    const user = userEvent.setup()
    mockBase([], { profiles: [profileView()] })
    renderPanel()

    await user.selectOptions(await screen.findByLabelText('Решение'), 'deny')
    expect(screen.getByLabelText('Запомнить в профиле')).toBeDisabled()
    expect(
      screen.getByText('Запомнить можно только разрешение'),
    ).toBeInTheDocument()
  })
})
