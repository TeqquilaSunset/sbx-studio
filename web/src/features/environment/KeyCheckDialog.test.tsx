// Тесты диалога проверки ключа (FR-SEC-05): выбор работающей песочницы,
// все вердикты с расшифровкой и действием, пропуск запроса без curl или
// переменной ключа, состояние до запуска проверки.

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
import { api } from '@/shared/api'
import type {
  Operation,
  OperationStep,
  SandboxSummary,
} from '@/shared/api/contracts'

import { KeyCheckDialog } from './KeyCheckDialog'

const NOW = '2026-12-20T10:00:00.000Z'

function sandbox(name: string, status = 'running'): SandboxSummary {
  return {
    name,
    id: `sbx-${name}`,
    agent: 'opencode',
    status,
    lastUsedAt: NOW,
    mounts: [],
    workspaces: [],
    createdAt: NOW,
    detached: true,
    cpus: null,
    memory: null,
    memoryMib: null,
  }
}

function step(
  id: string,
  status: OperationStep['status'],
  detail: Record<string, unknown>,
): OperationStep {
  return {
    id,
    title: { code: `step.secret_check.${id}`, params: {} },
    status,
    detail,
    startedAt: NOW,
    finishedAt: NOW,
  }
}

/** Завершённая проверка: вердикт — данные шага verdict, пропуск — шаг request */
function checkOperation(options: {
  verdict?: string
  httpCode?: number | null
  skip?: 'no_curl' | 'no_env'
}): Operation {
  const httpCode = options.httpCode ?? null
  const steps: Operation['steps'] = [
    step('check', 'succeeded', {
      target: { kind: 'custom', name: 'API_KEY', env: 'API_KEY' },
    }),
    options.skip
      ? step('request', 'skipped', { reason: options.skip })
      : step('request', 'succeeded', { httpCode }),
    step('verdict', 'succeeded', {
      verdict: options.verdict ?? 'unknown',
      httpCode,
    }),
  ]
  return {
    id: 'op-check',
    type: 'secret.check',
    status: 'succeeded',
    title: { code: 'op.secret.check', params: { target: 'API_KEY' } },
    object: 'API_KEY',
    queueClass: 'sandbox:probe',
    createdAt: NOW,
    startedAt: NOW,
    finishedAt: NOW,
    steps,
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function renderDialog(
  onEditKey?: () => void,
  target:
    { kind: 'env'; env: string } | { kind: 'provider'; provider: string } = {
    kind: 'env',
    env: 'API_KEY',
  },
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const onClose = vi.fn()
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <KeyCheckDialog
          open
          onClose={onClose}
          target={target}
          onEditKey={onEditKey}
        />
      </QueryClientProvider>
    ),
  })
  const routes = ['/sandboxes/$name', '/environment/keys'].map((path) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: () => null,
    }),
  )
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ['/environment/keys'] }),
  })
  render(<RouterProvider router={router} />)
  return { onClose }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('KeyCheckDialog', () => {
  it('без работающих песочниц объясняет причину и не даёт запустить', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([
      sandbox('stopped-one', 'stopped'),
    ])
    const check = vi.spyOn(api, 'checkKey')
    renderDialog()

    expect(
      await screen.findByText(
        /Работающих песочниц нет: проверка выполняется запросом из песочницы/,
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Проверить' })).toBeDisabled()
    screen.getByRole('dialog').focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(check).not.toHaveBeenCalled()
  })

  it('Ctrl+Enter запускает проверку', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([sandbox('probe-fine')])
    const check = vi
      .spyOn(api, 'checkKey')
      .mockResolvedValue(checkOperation({ verdict: 'ok', httpCode: 200 }))
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Проверка ключа: API_KEY',
    })
    await screen.findByRole('button', { name: 'Проверить' })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Проверить' })).toBeEnabled(),
    )
    dialog.focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() =>
      expect(check).toHaveBeenCalledWith('probe-fine', { env: 'API_KEY' }),
    )
  })

  it('вердикт ok: ключ работает, код ответа отформатирован', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([sandbox('probe-fine')])
    vi.spyOn(api, 'checkKey').mockResolvedValue(
      checkOperation({ verdict: 'ok', httpCode: 200 }),
    )
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Проверка ключа: API_KEY',
    })
    await user.click(within(dialog).getByRole('button', { name: 'Проверить' }))
    await waitFor(() =>
      expect(api.checkKey).toHaveBeenCalledWith('probe-fine', {
        env: 'API_KEY',
      }),
    )
    expect(
      await screen.findByText('Ключ работает: сервер ответил кодом 200.'),
    ).toBeInTheDocument()
  })

  it('вердикт invalid: рекомендация обновить значение и действие к форме ключа', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([sandbox('probe-badkey')])
    vi.spyOn(api, 'checkKey').mockResolvedValue(
      checkOperation({ verdict: 'invalid', httpCode: 401 }),
    )
    const onEditKey = vi.fn()
    const { onClose } = renderDialog(onEditKey)

    await screen.findByRole('dialog', { name: 'Проверка ключа: API_KEY' })
    await user.click(screen.getByRole('button', { name: 'Проверить' }))
    await user.click(
      await screen.findByText(
        'Ключ неверен: сервер ответил кодом 401. Обновите значение ключа.',
      ),
    )
    await user.click(
      screen.getByRole('button', { name: 'Обновить значение ключа' }),
    )
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(onEditKey).toHaveBeenCalledTimes(1)
    })
  })

  it('вердикт unresolved: ссылка на проверку TLS карточки песочницы', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([sandbox('probe-nodns')])
    vi.spyOn(api, 'checkKey').mockResolvedValue(
      checkOperation({ verdict: 'unresolved', httpCode: 0 }),
    )
    renderDialog()

    await screen.findByRole('dialog', { name: 'Проверка ключа: API_KEY' })
    await user.click(screen.getByRole('button', { name: 'Проверить' }))
    const link = await screen.findByRole('link', {
      name: 'Открыть проверку TLS песочницы',
    })
    expect(link.getAttribute('href')).toContain('/sandboxes/probe-nodns')
    expect(link.getAttribute('href')).toContain('tab=certificates')
  })

  it('вердикт network: ссылка на вкладку сети песочницы', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([
      sandbox('probe-closednet'),
    ])
    vi.spyOn(api, 'checkKey').mockResolvedValue(
      checkOperation({ verdict: 'network', httpCode: 403 }),
    )
    renderDialog()

    await screen.findByRole('dialog', { name: 'Проверка ключа: API_KEY' })
    await user.click(screen.getByRole('button', { name: 'Проверить' }))
    const link = await screen.findByRole('link', {
      name: 'Открыть сеть песочницы',
    })
    expect(link.getAttribute('href')).toContain('/sandboxes/probe-closednet')
    expect(link.getAttribute('href')).toContain('tab=network')
  })

  it('вердикт unknown с пропуском no_env: объяснение про переменную', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([sandbox('probe-old')])
    vi.spyOn(api, 'checkKey').mockResolvedValue(
      checkOperation({ skip: 'no_env' }),
    )
    renderDialog()

    await screen.findByRole('dialog', { name: 'Проверка ключа: API_KEY' })
    await user.click(screen.getByRole('button', { name: 'Проверить' }))
    expect(
      await screen.findByText(/Ответ сервера неоднозначный/),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        /Переменная ключа не попала в песочницу: она создана до записи ключа/,
      ),
    ).toBeInTheDocument()
  })

  it('вердикт unknown с пропуском no_curl: объяснение про curl', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([sandbox('probe-bare')])
    vi.spyOn(api, 'checkKey').mockResolvedValue(
      checkOperation({ skip: 'no_curl' }),
    )
    renderDialog()

    await screen.findByRole('dialog', { name: 'Проверка ключа: API_KEY' })
    await user.click(screen.getByRole('button', { name: 'Проверить' }))
    expect(
      await screen.findByText(/В песочнице нет curl — запрос не выполнялся/),
    ).toBeInTheDocument()
  })

  it('до запуска проверки вердикта нет, цель провайдера уходит в теле запроса', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([sandbox('probe-fine')])
    const check = vi
      .spyOn(api, 'checkKey')
      .mockResolvedValue(checkOperation({ verdict: 'ok', httpCode: 200 }))
    renderDialog(undefined, { kind: 'provider', provider: 'corp' })

    const dialog = await screen.findByRole('dialog', {
      name: 'Проверка ключа: corp',
    })
    expect(screen.queryByTestId('key-check-verdict')).toBeNull()
    await user.click(within(dialog).getByRole('button', { name: 'Проверить' }))
    await waitFor(() =>
      expect(check).toHaveBeenCalledWith('probe-fine', {
        provider: 'corp',
      }),
    )
  })
})
