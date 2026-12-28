// Тесты экрана «Ключи» пакета 3.8: источники значения (переменная окружения,
// команда, ссылка на хранилище), сервисный ключ с OAuth, раздел «Ключи в
// окружении хоста» и диалог пакетной настройки из файла с предпросмотром.
// Значения ключей нигде не отображаются — ни в таблицах, ни после отправки.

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
import { api } from '@/shared/api'
import { __resetDraftStorageForTests } from '@/shared/lib/draft-store'
import type {
  BuiltInServicesView,
  EnvKeyCandidates,
  Operation,
  SecretImportPreview,
  SecretsView,
  SandboxSummary,
  SystemStatus,
} from '@/shared/api/contracts'
import type {
  EnvironmentHealth,
  HealthCheck,
} from '@/shared/api/domains/diagnostics'

import { SecretsPage } from './SecretsPage'

const MARKER = 'sk-secret-MARKER-9876543210'

function status(overrides: Partial<SystemStatus> = {}): SystemStatus {
  return {
    version: '0.1.0',
    demo: false,
    pid: 1,
    port: 52341,
    startedAt: '2026-12-20T10:00:00.000Z',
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
    checkedAt: '2026-12-20T10:00:00.000Z',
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

const SANDBOX: SandboxSummary = {
  name: 'dotnet10',
  id: 'sbx-1',
  agent: 'shell',
  status: 'stopped',
  lastUsedAt: '2026-12-13T20:29:06Z',
  mounts: [],
  workspaces: [],
  createdAt: '2026-12-13T14:57:23Z',
  detached: true,
  cpus: null,
  memory: null,
  memoryMib: null,
}

function view(overrides: Partial<SecretsView> = {}): SecretsView {
  return {
    service: [],
    custom: [
      {
        scope: 'global',
        targets: ['api.example.com'],
        env: 'API_KEY',
        placeholder: '',
        maskedValue: '••••••••',
        headerBinding: null,
      },
    ],
    shadowedServices: [],
    envOnlyCount: 0,
    ...overrides,
  }
}

function services(
  overrides: Partial<BuiltInServicesView> = {},
): BuiltInServicesView {
  return {
    services: [
      { name: 'anthropic', oauth: false, checkable: true, stored: false },
      { name: 'github', oauth: false, checkable: true, stored: false },
      { name: 'openai', oauth: true, checkable: true, stored: false },
    ],
    ...overrides,
  }
}

function candidates(): EnvKeyCandidates {
  return {
    entries: [
      {
        env: 'ANTHROPIC_API_KEY',
        service: 'anthropic',
        providers: [],
        stored: false,
      },
      {
        env: 'OPENAI_API_KEY',
        service: 'openai',
        providers: [],
        stored: false,
      },
    ],
  }
}

function operation(
  type: string,
  title: { code: string; params: Record<string, string> },
  steps: Array<{ id: string; detail?: Record<string, unknown> }> = [],
): Operation {
  const now = '2026-12-20T10:00:00.000Z'
  return {
    id: `op-${type}-${title.code}`,
    type,
    status: 'succeeded',
    title,
    object: null,
    queueClass: null,
    createdAt: now,
    startedAt: now,
    finishedAt: now,
    steps: steps.map((step) => ({
      id: step.id,
      title: { code: `step.${type}.${step.id}`, params: {} },
      status: 'succeeded' as const,
      detail: step.detail ?? {},
      startedAt: now,
      finishedAt: now,
    })),
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function preview(): SecretImportPreview {
  return {
    entries: [
      {
        index: 1,
        line: 1,
        hosts: ['api.example.com'],
        env: 'A_KEY',
        status: 'new',
        problem: null,
      },
      {
        index: 2,
        line: 2,
        hosts: ['api.example.com'],
        env: 'API_KEY',
        status: 'update',
        problem: null,
      },
      {
        index: 3,
        line: 3,
        hosts: ['other.example.net'],
        env: 'OTHER_KEY',
        status: 'conflict',
        problem: null,
      },
      {
        index: 4,
        line: 4,
        hosts: [],
        env: '',
        status: 'invalid',
        problem: 'secret.import_invalid',
      },
    ],
    total: 4,
    accepted: 2,
  }
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <SecretsPage />
      </QueryClientProvider>
    ),
  })
  const routes = [
    '/operations/$id',
    '/onboarding',
    '/diagnostics',
    '/login',
  ].map((path) =>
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
  return { client, router }
}

function mockBase() {
  vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
  vi.spyOn(api, 'getHealth').mockResolvedValue(health())
  vi.spyOn(api, 'listSandboxes').mockResolvedValue([SANDBOX])
}

beforeEach(() => {
  __resetDraftStorageForTests()
  window.sessionStorage.clear()
  mockBase()
})

afterEach(() => {
  __resetDraftStorageForTests()
  window.sessionStorage.clear()
  vi.restoreAllMocks()
})

describe('SecretsPage — источники ключа (FR-SEC-07)', () => {
  it('записывает ключ из переменной окружения без передачи значения', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSecrets').mockResolvedValue(view())
    vi.spyOn(api, 'listEnvCandidates').mockResolvedValue(candidates())
    const setSecret = vi.spyOn(api, 'setSecret').mockResolvedValue(
      operation('secret.set', {
        code: 'op.secret.set',
        params: { env: 'K' },
      }),
    )
    renderPage()

    await user.click(
      await screen.findByRole('button', { name: 'Добавить ключ' }),
    )
    const form = screen.getByRole('form', { name: 'Новый ключ' })
    await user.type(within(form).getByLabelText('Хосты'), 'api.example.com')
    await user.type(within(form).getByLabelText('Имя переменной'), 'NEW_KEY')
    await user.click(
      within(form).getByRole('radio', { name: 'Из переменной окружения' }),
    )
    // Найденные переменные — выбором из списка
    await user.selectOptions(
      within(form).getByLabelText('Найденные переменные'),
      'ANTHROPIC_API_KEY',
    )
    expect(within(form).getByLabelText('Имя переменной окружения')).toHaveValue(
      'ANTHROPIC_API_KEY',
    )
    await user.click(within(form).getByRole('button', { name: 'Сохранить' }))

    await waitFor(() =>
      expect(setSecret).toHaveBeenCalledWith(
        {
          hosts: ['api.example.com'],
          env: 'NEW_KEY',
          source: 'env',
          sourceName: 'ANTHROPIC_API_KEY',
        },
        undefined,
      ),
    )
    expect(document.body.textContent ?? '').not.toContain(MARKER)
  })

  it('записывает ключ по команде и по ссылке с политикой обновления', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSecrets').mockResolvedValue(view())
    vi.spyOn(api, 'listEnvCandidates').mockResolvedValue(candidates())
    const setSecret = vi.spyOn(api, 'setSecret').mockResolvedValue(
      operation('secret.set', {
        code: 'op.secret.set',
        params: { env: 'K' },
      }),
    )
    renderPage()

    await user.click(
      await screen.findByRole('button', { name: 'Добавить ключ' }),
    )
    const form = screen.getByRole('form', { name: 'Новый ключ' })
    await user.type(within(form).getByLabelText('Хосты'), 'api.example.com')
    await user.type(within(form).getByLabelText('Имя переменной'), 'CMD_KEY')
    await user.click(within(form).getByRole('radio', { name: 'Команда' }))
    await user.type(
      within(form).getByRole('textbox', { name: 'Команда' }),
      'op read op://vault/key',
    )
    await user.click(within(form).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(setSecret).toHaveBeenLastCalledWith(
        {
          hosts: ['api.example.com'],
          env: 'CMD_KEY',
          source: 'command',
          sourceCommand: 'op read op://vault/key',
        },
        undefined,
      ),
    )

    await user.click(
      within(form).getByRole('radio', { name: 'Ссылка на хранилище' }),
    )
    // После успешной отправки форма очищена: поля для новой записи
    await user.type(within(form).getByLabelText('Хосты'), 'api.example.com')
    await user.type(within(form).getByLabelText('Имя переменной'), 'REF_KEY')
    await user.type(
      within(form).getByRole('textbox', { name: 'Ссылка на хранилище' }),
      'op://vault/key',
    )
    await user.type(within(form).getByLabelText('Политика обновления'), '55m')
    await user.click(within(form).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(setSecret).toHaveBeenLastCalledWith(
        {
          hosts: ['api.example.com'],
          env: 'REF_KEY',
          source: 'ref',
          sourceRef: 'op://vault/key',
          sourceRefresh: '55m',
        },
        undefined,
      ),
    )
  })

  it('пустое поле источника не отправляется и показывает ошибку', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSecrets').mockResolvedValue(view())
    vi.spyOn(api, 'listEnvCandidates').mockResolvedValue(candidates())
    const setSecret = vi.spyOn(api, 'setSecret')
    renderPage()

    await user.click(
      await screen.findByRole('button', { name: 'Добавить ключ' }),
    )
    const form = screen.getByRole('form', { name: 'Новый ключ' })
    await user.type(within(form).getByLabelText('Хосты'), 'api.example.com')
    await user.type(within(form).getByLabelText('Имя переменной'), 'CMD_KEY')
    await user.click(within(form).getByRole('radio', { name: 'Команда' }))
    await user.click(within(form).getByRole('button', { name: 'Сохранить' }))

    expect(within(form).getByText('Укажите команду')).toBeInTheDocument()
    expect(setSecret).not.toHaveBeenCalled()
  })
})

describe('SecretsPage — сервисный ключ и OAuth (FR-SEC-07)', () => {
  it('записывает сервисный ключ со значением и заменой', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSecrets').mockResolvedValue(view())
    vi.spyOn(api, 'listServices').mockResolvedValue(
      services({
        services: [
          { name: 'anthropic', oauth: false, checkable: true, stored: true },
          { name: 'openai', oauth: true, checkable: true, stored: false },
        ],
      }),
    )
    const setServiceSecret = vi
      .spyOn(api, 'setServiceSecret')
      .mockResolvedValue(
        operation('secret.set', {
          code: 'op.secret.set_service',
          params: { service: 'anthropic' },
        }),
      )
    renderPage()

    const panel = await screen.findByRole('region', {
      name: 'Сервисный ключ',
    })
    await user.selectOptions(
      within(panel).getByLabelText('Сервис'),
      'anthropic',
    )
    const form = within(panel).getByRole('form', { name: 'Сервисный ключ' })
    await user.type(within(form).getByLabelText('Значение'), MARKER)
    await user.click(
      within(form).getByRole('checkbox', { name: 'Заменить записанный ключ' }),
    )
    await user.click(
      within(form).getByRole('button', { name: 'Записать ключ' }),
    )

    await waitFor(() =>
      expect(setServiceSecret).toHaveBeenCalledWith(
        { service: 'anthropic', source: 'value', force: true },
        MARKER,
      ),
    )
    expect(document.body.textContent ?? '').not.toContain(MARKER)
    expect(
      await screen.findByText('Ключ сервиса anthropic записан.'),
    ).toBeInTheDocument()
  })

  it('OAuth для openai показывает ссылку входа из шага start', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSecrets').mockResolvedValue(view())
    vi.spyOn(api, 'listServices').mockResolvedValue(services())
    const startOauth = vi
      .spyOn(api, 'startServiceOauth')
      .mockResolvedValue(
        operation(
          'secret.oauth',
          { code: 'op.secret.oauth', params: { service: 'openai' } },
          [
            { id: 'start', detail: { url: 'https://auth.example.test/login' } },
            { id: 'wait' },
            { id: 'verify', detail: { stored: true } },
          ],
        ),
      )
    renderPage()

    const panel = await screen.findByRole('region', {
      name: 'Сервисный ключ',
    })
    await user.selectOptions(within(panel).getByLabelText('Сервис'), 'openai')
    await user.click(
      within(panel).getByRole('button', { name: 'Войти по OAuth' }),
    )
    await waitFor(() =>
      expect(startOauth).toHaveBeenCalledWith({ service: 'openai' }),
    )
    const link = await screen.findByRole('link', {
      name: 'Открыть страницу входа openai',
    })
    expect(link).toHaveAttribute('href', 'https://auth.example.test/login')
    expect(
      await screen.findByText(/sbx secret set openai --oauth/),
    ).toBeInTheDocument()
  })
})

describe('SecretsPage — ключи в окружении хоста (FR-SEC-08)', () => {
  it('показывает перечень без значений и импортирует выбранные с подтверждением', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSecrets').mockResolvedValue(view())
    vi.spyOn(api, 'listEnvCandidates').mockResolvedValue({
      entries: [
        {
          env: 'ANTHROPIC_API_KEY',
          service: 'anthropic',
          providers: ['anthropic-lib'],
          stored: false,
        },
        {
          env: 'OPENAI_API_KEY',
          service: 'openai',
          providers: [],
          stored: true,
        },
      ],
    })
    const importFromEnv = vi.spyOn(api, 'importFromEnv').mockResolvedValue(
      operation(
        'secret.import',
        {
          code: 'op.secret.import_env',
          params: { count: '2' },
        },
        [
          {
            id: 'verify',
            detail: { written: 1, skipped: 1, failed: 0 },
          },
        ],
      ),
    )
    renderPage()

    const section = await screen.findByRole('region', {
      name: 'Ключи в окружении хоста',
    })
    expect(within(section).getByText('ANTHROPIC_API_KEY')).toBeInTheDocument()
    expect(within(section).getByText('anthropic-lib')).toBeInTheDocument()
    // записанный ключ сервиса помечен, значений нигде нет
    expect(within(section).getByText('записан')).toBeInTheDocument()
    expect(section.textContent ?? '').not.toContain(MARKER)

    await user.click(
      within(section).getByRole('checkbox', {
        name: 'Выбрать переменную ANTHROPIC_API_KEY',
      }),
    )
    await user.click(
      within(section).getByRole('checkbox', {
        name: 'Выбрать переменную OPENAI_API_KEY',
      }),
    )
    await user.click(
      within(section).getByRole('button', { name: 'Импортировать выбранные' }),
    )
    const confirm = await screen.findByRole('dialog', {
      name: 'Импортировать переменные окружения?',
    })
    expect(
      within(confirm).getByText(
        'OPENAI_API_KEY → ключ сервиса openai (заменит записанный ключ)',
      ),
    ).toBeInTheDocument()
    await user.click(
      within(confirm).getByRole('button', { name: 'Импортировать' }),
    )
    await waitFor(() =>
      expect(importFromEnv).toHaveBeenCalledWith({
        items: [
          { service: 'anthropic', env: 'ANTHROPIC_API_KEY' },
          { service: 'openai', env: 'OPENAI_API_KEY' },
        ],
        force: true,
      }),
    )
    expect(
      await screen.findByText('Записано: 1. Пропущено: 1. Не удалось: 0.'),
    ).toBeInTheDocument()
  })
})

describe('SecretsPage — пакетная настройка из файла (FR-SEC-06)', () => {
  it('предпросмотр показывает переменную → хосты со статусами, значения скрыты', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSecrets').mockResolvedValue(view())
    vi.spyOn(api, 'previewImport').mockResolvedValue(preview())
    const importFromFile = vi.spyOn(api, 'importFromFile').mockResolvedValue(
      operation(
        'secret.import',
        {
          code: 'op.secret.import',
          params: { count: '2' },
        },
        [
          {
            id: 'verify',
            detail: { written: 2, skipped: 0, failed: 0 },
          },
        ],
      ),
    )
    renderPage()

    await user.click(
      await screen.findByRole('button', {
        name: 'Пакетная настройка из файла…',
      }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Пакетная настройка из файла',
    })
    await user.type(
      within(dialog).getByLabelText('Файл или текст'),
      'api.example.com A_KEY=one-value-MARKER',
    )
    await user.click(
      within(dialog).getByRole('button', { name: 'Предпросмотр' }),
    )
    const table = await within(dialog).findByRole('table', {
      name: 'Предпросмотр: переменная → хосты',
    })
    expect(within(table).getByText('A_KEY')).toBeInTheDocument()
    // хосты есть и у новой записи, и у конфликта
    expect(
      within(table).getAllByText('api.example.com').length,
    ).toBeGreaterThan(0)
    expect(within(table).getByText('новая')).toBeInTheDocument()
    expect(within(table).getByText('обновление')).toBeInTheDocument()
    expect(within(table).getByText('конфликт')).toBeInTheDocument()
    expect(within(table).getByText('ошибка')).toBeInTheDocument()
    // обновление выбирается, конфликт — нет: флажок только у новых и обновлений
    expect(
      within(table).getByRole('checkbox', { name: 'Выбрать запись API_KEY' }),
    ).toBeChecked()
    expect(
      within(table).queryByRole('checkbox', {
        name: 'Выбрать запись OTHER_KEY',
      }),
    ).not.toBeInTheDocument()
    // значение из строки файла не показано в таблице предпросмотра
    expect(
      within(table).queryByText(/one-value-MARKER/),
    ).not.toBeInTheDocument()

    // выбраны новая и обновление — импортируются две записи
    const importButton = within(dialog).getAllByRole('button', {
      name: 'Импортировать',
    })[0]
    if (importButton) await user.click(importButton)
    await waitFor(() =>
      expect(importFromFile).toHaveBeenCalledWith({
        content: 'api.example.com A_KEY=one-value-MARKER',
        entries: [1, 2],
        stopOnError: false,
      }),
    )
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(
      await screen.findByText('Записано: 2. Пропущено: 0. Не удалось: 0.'),
    ).toBeInTheDocument()
    expect(document.body.textContent ?? '').not.toContain('one-value-MARKER')
  })

  it('после правки текста сбрасывает предпросмотр и требует нового', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSecrets').mockResolvedValue(view())
    const previewImport = vi
      .spyOn(api, 'previewImport')
      .mockResolvedValue(preview())
    renderPage()

    await user.click(
      await screen.findByRole('button', {
        name: 'Пакетная настройка из файла…',
      }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Пакетная настройка из файла',
    })
    const text = within(dialog).getByLabelText('Файл или текст')
    await user.type(text, 'api.example.com A_KEY=one-value-MARKER')
    await user.click(
      within(dialog).getByRole('button', { name: 'Предпросмотр' }),
    )
    expect(
      await within(dialog).findByRole('table', {
        name: 'Предпросмотр: переменная → хосты',
      }),
    ).toBeInTheDocument()
    const importButton = within(dialog).getAllByRole('button', {
      name: 'Импортировать',
    })[0] as HTMLElement
    expect(importButton).toBeEnabled()

    await user.type(text, ' ')
    expect(
      within(dialog).getByText('Текст изменён — повторите предпросмотр'),
    ).toBeInTheDocument()
    expect(
      within(dialog).queryByRole('table', {
        name: 'Предпросмотр: переменная → хосты',
      }),
    ).not.toBeInTheDocument()
    expect(importButton).toBeDisabled()

    await user.click(
      within(dialog).getByRole('button', { name: 'Предпросмотр' }),
    )
    await waitFor(() => expect(previewImport).toHaveBeenCalledTimes(2))
    expect(
      await within(dialog).findByRole('table', {
        name: 'Предпросмотр: переменная → хосты',
      }),
    ).toBeInTheDocument()
    expect(
      within(dialog).queryByText('Текст изменён — повторите предпросмотр'),
    ).not.toBeInTheDocument()
    expect(importButton).toBeEnabled()
  })
})
