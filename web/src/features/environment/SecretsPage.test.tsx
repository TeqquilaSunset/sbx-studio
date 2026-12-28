// Тесты экрана «Ключи»: список сервисных и пользовательских ключей, фильтр
// по песочнице, форма добавления с парольным полем и очисткой значения,
// операция secret.set, удаление с подтверждением и операцией secret.remove,
// демо-режим скрывает меняющие действия.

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
import { getFormStates } from '@/features/shell/form-state'
import type {
  Operation,
  SecretsView,
  SandboxSummary,
  SystemStatus,
} from '@/shared/api/contracts'
import type {
  EnvironmentHealth,
  HealthCheck,
} from '@/shared/api/domains/diagnostics'

import { SecretsPage } from './SecretsPage'

const MARKER = 'sk-secret-MARKER-1234567890'

function status(overrides: Partial<SystemStatus> = {}): SystemStatus {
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
    service: [
      {
        scope: 'global',
        type: 'service',
        name: 'sbxstudio-probe-ch03',
        maskedValue: '(stored)',
      },
    ],
    custom: [
      {
        scope: 'global',
        targets: ['api.example.com'],
        env: 'API_KEY',
        placeholder: 'ph-1',
        maskedValue: '••••••••',
        headerBinding: 'X-Api-Key',
      },
    ],
    shadowedServices: ['old-service'],
    envOnlyCount: 2,
    ...overrides,
  }
}

function operation(
  type: 'secret.set' | 'secret.remove',
  title: { code: string; params: Record<string, string> },
): Operation {
  const now = '2026-12-16T10:00:00.000Z'
  const stepIds =
    type === 'secret.set'
      ? ['check', 'set', 'verify']
      : ['check', 'remove', 'verify']
  return {
    id: `op-${type}`,
    type,
    status: 'succeeded',
    title,
    object: title.params.env ?? null,
    queueClass: null,
    createdAt: now,
    startedAt: now,
    finishedAt: now,
    steps: stepIds.map((id) => ({
      id,
      title: { code: `step.${type}.${id}`, params: {} },
      status: 'succeeded' as const,
      detail: {},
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

function renderPage(initialEntry = '/') {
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
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  })
  const view = render(<RouterProvider router={router} />)
  return { client, router, unmount: view.unmount }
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

describe('SecretsPage', () => {
  it('показывает сервисные и пользовательские ключи, затенённые, env-only и фильтр', async () => {
    const user = userEvent.setup()
    const list = vi.spyOn(api, 'listSecrets').mockResolvedValue(view())
    renderPage()

    expect(
      await screen.findByRole('heading', { name: 'Ключи', level: 1 }),
    ).toBeInTheDocument()
    expect(await screen.findByText('sbxstudio-probe-ch03')).toBeInTheDocument()
    const serviceTable = screen.getByRole('table', {
      name: 'Сервисные и реестровые',
    })
    expect(within(serviceTable).getByText('сервисный')).toBeInTheDocument()
    expect(within(serviceTable).getByText('записан')).toBeInTheDocument()
    expect(within(serviceTable).queryByText('(stored)')).not.toBeInTheDocument()
    expect(screen.getByText('API_KEY')).toBeInTheDocument()
    expect(screen.getByText('api.example.com')).toBeInTheDocument()
    expect(screen.getByText('X-Api-Key')).toBeInTheDocument()
    expect(screen.getByText('••••••••')).toBeInTheDocument()
    expect(screen.getByText('old-service')).toBeInTheDocument()
    expect(
      screen.getByText(
        /Переменные, заданные при создании: 2\. Они не являются ключами/,
      ),
    ).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('Песочница'), 'dotnet10')
    await waitFor(() => expect(list).toHaveBeenCalledWith('dotnet10'))
  })

  it('не показывает убранные подсказки и повторы', async () => {
    vi.spyOn(api, 'listSecrets').mockResolvedValue(view({ custom: [] }))
    vi.spyOn(api, 'listServices').mockResolvedValue({ services: [] })
    vi.spyOn(api, 'listEnvCandidates').mockResolvedValue({ entries: [] })
    renderPage()

    expect(
      await screen.findByRole('heading', { name: 'Ключи', level: 1 }),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Ключ встроенного сервиса: песочницы получают его через прокси sbx.',
      ),
    ).toBeInTheDocument()
    expect(
      await screen.findByText('Пользовательских ключей нет'),
    ).toBeInTheDocument()
    const hostEnvEmpty = await screen.findByText('Подходящих переменных нет')
    expect(hostEnvEmpty).toBeInTheDocument()
    expect(hostEnvEmpty.parentElement).toHaveTextContent(
      'Переменные окружения этой машины с именами встроенных сервисов.',
    )
    expect(
      screen.getAllByText(
        'Переменные окружения этой машины с именами встроенных сервисов.',
      ),
    ).toHaveLength(1)
    expect(
      screen.queryByText('Показывать ключи выбранной области.'),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText('Встроенные сервисы из справки sbx secret set.'),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText(/Нажмите «Добавить ключ»/),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText('Значение в приложении не сохраняется.'),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText(/В окружении хоста нет переменных/),
    ).not.toBeInTheDocument()
    expect(
      screen.getAllByText(/Значения в приложении не сохраняются/),
    ).toHaveLength(1)
  })

  it('добавляет ключ операцией secret.set, очищает значение и не светит его', async () => {
    const user = userEvent.setup()
    const initial = view({ custom: [] })
    const updated = view({
      custom: [
        {
          scope: 'global',
          targets: ['api.example.com', '*.example.org'],
          env: 'NEW_KEY',
          placeholder: '{rand}',
          maskedValue: '••••••••',
          headerBinding: 'X-Api-Key',
        },
      ],
    })
    vi.spyOn(api, 'listSecrets')
      .mockResolvedValueOnce(initial)
      .mockResolvedValue(updated)
    const setSecret = vi.spyOn(api, 'setSecret').mockResolvedValue(
      operation('secret.set', {
        code: 'op.secret.set',
        params: { env: 'NEW_KEY' },
      }),
    )
    renderPage()

    await user.click(
      await screen.findByRole('button', { name: 'Добавить ключ' }),
    )
    // Поле значения ищем в форме добавления: у сервисного ключа своё поле «Значение»
    const form = screen.getByRole('form', { name: 'Новый ключ' })
    const value = within(form).getByLabelText('Значение')
    expect(value).toHaveAttribute('type', 'password')
    await user.type(
      within(form).getByLabelText('Хосты'),
      'api.example.com, *.example.org',
    )
    await user.type(within(form).getByLabelText('Имя переменной'), 'NEW_KEY')
    await user.type(within(form).getByLabelText('Заголовок'), 'X-Api-Key')
    const placeholder = within(form).getByLabelText('Заглушка')
    await user.click(placeholder)
    await user.paste('{rand}')
    await user.type(value, MARKER)
    await user.click(within(form).getByRole('button', { name: 'Сохранить' }))

    await waitFor(() =>
      expect(setSecret).toHaveBeenCalledWith(
        {
          hosts: ['api.example.com', '*.example.org'],
          env: 'NEW_KEY',
          headers: ['X-Api-Key'],
          placeholder: '{rand}',
          source: 'value',
        },
        MARKER,
      ),
    )
    expect(within(form).getByLabelText('Значение')).toHaveValue('')
    expect(document.body.textContent ?? '').not.toContain(MARKER)
    expect(
      await screen.findByText(
        'Ключ записан в хранилище sbx: NEW_KEY → api.example.com, *.example.org. В приложении значение не сохранено.',
      ),
    ).toBeInTheDocument()
    expect(await screen.findByText('NEW_KEY')).toBeInTheDocument()
    expect(screen.getByText('выполнено')).toBeInTheDocument()
  })

  it('пустая форма не отправляется и показывает ошибки полей', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSecrets').mockResolvedValue(view())
    const setSecret = vi.spyOn(api, 'setSecret')
    renderPage()

    await user.click(
      await screen.findByRole('button', { name: 'Добавить ключ' }),
    )
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(screen.getByText('Укажите хотя бы один хост')).toBeInTheDocument()
    expect(screen.getByText('Укажите имя переменной')).toBeInTheDocument()
    expect(screen.getByText('Введите значение ключа')).toBeInTheDocument()
    expect(setSecret).not.toHaveBeenCalled()
  })

  it('удаляет ключ с подтверждением операцией secret.remove', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSecrets')
      .mockResolvedValueOnce(view())
      .mockResolvedValue(view({ custom: [] }))
    const remove = vi.spyOn(api, 'removeSecret').mockResolvedValue(
      operation('secret.remove', {
        code: 'op.secret.remove',
        params: { env: 'API_KEY' },
      }),
    )
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Удалить' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Удалить ключ API_KEY?',
    })
    expect(dialog).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))
    await waitFor(() =>
      expect(remove).toHaveBeenCalledWith({
        env: 'API_KEY',
        placeholder: 'ph-1',
      }),
    )
    expect(
      await screen.findByText('Ключ удалён из хранилища sbx'),
    ).toBeInTheDocument()
  })

  it('заполняет форму ключа из параметров host и env', async () => {
    vi.spyOn(api, 'listSecrets').mockResolvedValue(view())
    renderPage('/?host=api.demo-cloud.test&env=DEMO_CLOUD_API_KEY')

    expect(
      await screen.findByRole('heading', { name: 'Ключи', level: 1 }),
    ).toBeInTheDocument()
    const form = screen.getByRole('form', { name: 'Новый ключ' })
    expect(within(form).getByLabelText('Хосты')).toHaveValue(
      'api.demo-cloud.test',
    )
    expect(within(form).getByLabelText('Имя переменной')).toHaveValue(
      'DEMO_CLOUD_API_KEY',
    )
    expect(within(form).getByLabelText('Заголовок')).toHaveValue('')
    const value = within(form).getByLabelText('Значение')
    expect(value).toHaveAttribute('type', 'password')
    expect(value).toHaveValue('')
  })

  it('из вердикта проверки открывает форму ключа песочницы с областью и заглушкой', async () => {
    const user = userEvent.setup()
    const sandboxed = {
      scope: 'dotnet10',
      targets: ['api.example.com', '*.example.org'],
      env: 'SANDBOX_KEY',
      placeholder: '{rand}',
      maskedValue: '••••••••',
      headerBinding: 'X-Api-Key',
    }
    vi.spyOn(api, 'listSecrets').mockResolvedValue(
      view({ custom: [sandboxed] }),
    )
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([
      { ...SANDBOX, status: 'running' },
    ])
    const now = '2026-12-16T10:00:00.000Z'
    vi.spyOn(api, 'checkKey').mockResolvedValue({
      id: 'op-check',
      type: 'secret.check',
      status: 'succeeded',
      title: { code: 'op.secret.check', params: { target: 'SANDBOX_KEY' } },
      object: 'SANDBOX_KEY',
      queueClass: 'sandbox:dotnet10',
      createdAt: now,
      startedAt: now,
      finishedAt: now,
      steps: [
        {
          id: 'check',
          title: { code: 'step.secret_check.check', params: {} },
          status: 'succeeded',
          detail: {
            target: { kind: 'custom', name: 'SANDBOX_KEY', env: 'SANDBOX_KEY' },
          },
          startedAt: now,
          finishedAt: now,
        },
        {
          id: 'request',
          title: { code: 'step.secret_check.request', params: {} },
          status: 'succeeded',
          detail: { httpCode: 401 },
          startedAt: now,
          finishedAt: now,
        },
        {
          id: 'verdict',
          title: { code: 'step.secret_check.verdict', params: {} },
          status: 'succeeded',
          detail: { verdict: 'invalid', httpCode: 401 },
          startedAt: now,
          finishedAt: now,
        },
      ],
      progress: null,
      cancellable: false,
      logSize: 0,
      logLines: 0,
      error: null,
    })
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Проверить' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Проверка ключа: SANDBOX_KEY',
    })
    await user.click(within(dialog).getByRole('button', { name: 'Проверить' }))
    await user.click(
      await screen.findByRole('button', { name: 'Обновить значение ключа' }),
    )

    const form = await screen.findByRole('form', { name: 'Новый ключ' })
    expect(
      within(form).getByRole('radio', { name: 'Только песочница' }),
    ).toBeChecked()
    expect(within(form).getByLabelText('Песочница')).toHaveValue('dotnet10')
    expect(within(form).getByLabelText('Хосты')).toHaveValue(
      'api.example.com, *.example.org',
    )
    expect(within(form).getByLabelText('Имя переменной')).toHaveValue(
      'SANDBOX_KEY',
    )
    expect(within(form).getByLabelText('Заголовок')).toHaveValue('X-Api-Key')
    expect(within(form).getByLabelText('Заглушка')).toHaveValue('{rand}')
  })

  it('черновик формы ключа переживает уход и возврат, значение в него не попадает', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSecrets').mockResolvedValue(view({ custom: [] }))
    const first = renderPage()

    await user.click(
      await screen.findByRole('button', { name: 'Добавить ключ' }),
    )
    const form = screen.getByRole('form', { name: 'Новый ключ' })
    await user.type(
      within(form).getByLabelText('Хосты'),
      'api.example.com, *.example.org',
    )
    await user.type(within(form).getByLabelText('Имя переменной'), 'DRAFT_KEY')
    await user.type(within(form).getByLabelText('Заголовок'), 'X-Api-Key')
    const placeholder = within(form).getByLabelText('Заглушка')
    await user.click(placeholder)
    await user.paste('{rand}')
    await user.click(
      within(form).getByRole('radio', { name: 'Только песочница' }),
    )
    await user.type(within(form).getByLabelText('Значение'), MARKER)

    await waitFor(() => expect(getFormStates().get('secret')?.dirty).toBe(true))
    await waitFor(() => {
      const keys: string[] = []
      for (let index = 0; index < window.sessionStorage.length; index += 1) {
        const key = window.sessionStorage.key(index)
        if (key !== null) keys.push(key)
      }
      expect(keys.some((key) => key.includes('secret:new'))).toBe(true)
    })
    for (let index = 0; index < window.sessionStorage.length; index += 1) {
      const key = window.sessionStorage.key(index)
      if (key === null) continue
      expect(window.sessionStorage.getItem(key) ?? '').not.toContain(MARKER)
    }
    first.unmount()

    renderPage()
    const restored = await screen.findByRole('form', { name: 'Новый ключ' })
    expect(within(restored).getByLabelText('Хосты')).toHaveValue(
      'api.example.com, *.example.org',
    )
    expect(within(restored).getByLabelText('Имя переменной')).toHaveValue(
      'DRAFT_KEY',
    )
    expect(within(restored).getByLabelText('Заголовок')).toHaveValue(
      'X-Api-Key',
    )
    expect(within(restored).getByLabelText('Заглушка')).toHaveValue('{rand}')
    expect(
      within(restored).getByRole('radio', { name: 'Только песочница' }),
    ).toBeChecked()
    expect(within(restored).getByLabelText('Значение')).toHaveValue('')

    await user.click(within(restored).getByRole('button', { name: 'Отмена' }))
    expect(
      screen.queryByRole('form', { name: 'Новый ключ' }),
    ).not.toBeInTheDocument()
    expect(getFormStates().get('secret')?.dirty).not.toBe(true)
  })

  it('«Сохранить и проверить» сохраняет ключ и открывает проверку', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSecrets').mockResolvedValue(view({ custom: [] }))
    const setSecret = vi.spyOn(api, 'setSecret').mockResolvedValue(
      operation('secret.set', {
        code: 'op.secret.set',
        params: { env: 'CHECK_KEY' },
      }),
    )
    renderPage()

    await user.click(
      await screen.findByRole('button', { name: 'Добавить ключ' }),
    )
    const form = screen.getByRole('form', { name: 'Новый ключ' })
    await user.type(within(form).getByLabelText('Хосты'), 'api.example.com')
    await user.type(within(form).getByLabelText('Имя переменной'), 'CHECK_KEY')
    await user.type(within(form).getByLabelText('Значение'), MARKER)
    await user.click(
      within(form).getByRole('button', { name: 'Сохранить и проверить' }),
    )

    await waitFor(() => expect(setSecret).toHaveBeenCalledTimes(1))
    expect(
      await screen.findByRole('dialog', { name: 'Проверка ключа: CHECK_KEY' }),
    ).toBeInTheDocument()
    expect(document.body.textContent ?? '').not.toContain(MARKER)
  })

  it('в демо-режиме меняющие действия скрыты с пояснением', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status({ demo: true }))
    vi.spyOn(api, 'listSecrets').mockResolvedValue(view())
    renderPage()

    expect(
      await screen.findByText(/Демо-режим: запись ключей, импорт и OAuth/),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Добавить ключ' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Пакетная настройка из файла…' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Удалить' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Записать ключ' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Войти по OAuth' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Импортировать выбранные' }),
    ).not.toBeInTheDocument()
  })
})
