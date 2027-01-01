// Тесты панели «Нужен ключ» (T-3.14.8, FR-PRF-16, SC-36): запись ключа
// операцией secret.set, повторный запуск тем же действием, проверка ключа из
// песочницы после успешного запуска (200, 401 с возвратом поля, 403),
// карточка ошибки записи и сбоя проверки, различение подсказок add_key и
// recreate.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  Outlet,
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
  DocumentEnvelope,
  ErrorBody,
  Operation,
  OperationStep,
  ProviderView,
} from '@/shared/api/contracts'

import { KeyNeededPanel } from './KeyNeededPanel'
import { keyNeededOf } from './key-needed'

const PROVIDER: ProviderView = {
  name: 'corp',
  title: 'Corp Provider',
  endpoint: 'https://corp.example.test/v1',
  local: false,
  secretEnv: 'CORP_API_KEY',
  keyPresent: false,
  defaultModel: null,
  models: [],
  images: [],
  certificates: [],
}

const PROVIDER_DOCUMENT: DocumentEnvelope = {
  document: {
    schema: 1,
    title: 'Corp Provider',
    endpoint: 'https://corp.example.test/v1',
    auth: { secret: { host: 'corp.example.test', env: 'CORP_API_KEY' } },
  },
  hash: 'h-provider',
  modifiedAt: '2026-12-16T10:00:00.000Z',
}

function step(
  id: string,
  status: OperationStep['status'],
  detail?: OperationStep['detail'],
): OperationStep {
  return {
    id,
    title: { code: `step.${id}`, params: {} },
    status,
    detail: detail ?? {},
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt:
      status === 'pending' || status === 'running'
        ? null
        : '2026-12-16T10:00:01.000Z',
  }
}

function operation(
  id: string,
  type: string,
  status: Operation['status'],
  overrides: Partial<Operation> = {},
): Operation {
  return {
    id,
    type,
    status,
    title: { code: `op.${type}`, params: {} },
    object: null,
    queueClass: null,
    createdAt: '2026-12-16T10:00:00.000Z',
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt: status === 'running' ? null : '2026-12-16T10:00:01.000Z',
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
    ...overrides,
  }
}

function secretDone(): Operation {
  return operation('op-secret', 'secret.set', 'succeeded', {
    object: 'CORP_API_KEY',
    steps: [
      step('check', 'succeeded'),
      step('set', 'succeeded'),
      step('verify', 'succeeded'),
    ],
  })
}

function launchDone(sandbox = 'demo-sbx'): Operation {
  return operation('op-launch-2', 'profile.launch', 'succeeded', {
    object: sandbox,
    steps: [
      step('check', 'succeeded'),
      step('done', 'succeeded', { sandbox, address: null, protected: true }),
    ],
  })
}

function checkDone(
  verdict: 'ok' | 'invalid' | 'network' | 'unknown',
  httpCode: number,
): Operation {
  return operation('op-check', 'secret.check', 'succeeded', {
    object: 'corp',
    steps: [
      step('check', 'succeeded'),
      step('request', 'succeeded', { httpCode }),
      step('verdict', verdict === 'ok' ? 'succeeded' : 'failed', {
        verdict,
        httpCode,
      }),
    ],
  })
}

function errorBody(code: string, params: ErrorBody['params'] = {}): ErrorBody {
  return {
    code,
    params,
    technical: `mock: ${code}`,
    details: [],
    hints: [],
    output: '',
  }
}

function renderPanel(relaunch = vi.fn().mockResolvedValue(launchDone())) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <Outlet />
      </QueryClientProvider>
    ),
  })
  const routes = [
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/',
      component: () => (
        <KeyNeededPanel
          provider="corp"
          env="CORP_API_KEY"
          relaunch={relaunch}
        />
      ),
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/sandboxes/$name',
      component: () => null,
    }),
  ]
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return { relaunch, queryClient }
}

function mockProviders() {
  vi.spyOn(api, 'listProviders').mockResolvedValue([PROVIDER])
  vi.spyOn(api, 'readProvider').mockResolvedValue(PROVIDER_DOCUMENT)
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  vi.restoreAllMocks()
})

describe('keyNeededOf', () => {
  it('различает подсказку add_key от recreate и прочие ошибки', () => {
    const addKey: ErrorBody = {
      ...errorBody('provider.key_missing', {
        provider: 'corp',
        env: 'CORP_API_KEY',
      }),
      hints: ['provider.hint.add_key'],
    }
    expect(keyNeededOf(addKey)).toEqual({
      provider: 'corp',
      env: 'CORP_API_KEY',
    })
    expect(
      keyNeededOf({
        ...addKey,
        hints: ['provider.hint.recreate_sandbox'],
      }),
    ).toBeNull()
    expect(keyNeededOf(errorBody('launch.folder_not_found'))).toBeNull()
    expect(keyNeededOf(null)).toBeNull()
  })
})

describe('KeyNeededPanel', () => {
  it('200: пишет ключ, запускает заново и показывает «Ключ работает»', async () => {
    const user = userEvent.setup()
    mockProviders()
    const setSecret = vi.spyOn(api, 'setSecret').mockResolvedValue(secretDone())
    const checkKey = vi
      .spyOn(api, 'checkKey')
      .mockResolvedValue(checkDone('ok', 200))
    const { relaunch } = renderPanel()

    expect(
      await screen.findByText(
        'Нужен ключ для провайдера «corp» (переменная CORP_API_KEY)',
      ),
    ).toBeInTheDocument()
    const input = await screen.findByLabelText('Значение ключа')
    expect(input).toHaveAttribute('type', 'password')
    await user.type(input, 'sk-MARKER-123')
    await user.click(
      screen.getByRole('button', { name: 'Записать и запустить' }),
    )

    await waitFor(() =>
      expect(setSecret).toHaveBeenCalledWith(
        { hosts: ['corp.example.test'], env: 'CORP_API_KEY', source: 'value' },
        'sk-MARKER-123',
      ),
    )
    expect(screen.queryByDisplayValue('sk-MARKER-123')).not.toBeInTheDocument()
    await waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(checkKey).toHaveBeenCalledWith('demo-sbx', { provider: 'corp' }),
    )
    const verdict = await screen.findByTestId('key-needed-verdict')
    expect(verdict).toHaveTextContent(
      'Ключ работает: сервер ответил кодом 200.',
    )
    expect(
      screen.queryByRole('button', { name: 'Записать и запустить' }),
    ).not.toBeInTheDocument()
  })

  it('401: «Ключ не подошёл» возвращает поле, повторная запись проверяет снова', async () => {
    const user = userEvent.setup()
    mockProviders()
    const setSecret = vi.spyOn(api, 'setSecret').mockResolvedValue(secretDone())
    const checkKey = vi
      .spyOn(api, 'checkKey')
      .mockResolvedValueOnce(checkDone('invalid', 401))
      .mockResolvedValueOnce(checkDone('ok', 200))
    const { relaunch } = renderPanel()

    await screen.findByText(
      'Нужен ключ для провайдера «corp» (переменная CORP_API_KEY)',
    )
    await user.type(await screen.findByLabelText('Значение ключа'), 'first')
    await user.click(
      screen.getByRole('button', { name: 'Записать и запустить' }),
    )

    expect(
      await screen.findByText(
        'Ключ не подошёл: сервер ответил кодом 401. Введите новый ключ и попробуйте снова.',
      ),
    ).toBeInTheDocument()
    expect(relaunch).toHaveBeenCalledTimes(1)
    const again = await screen.findByLabelText('Значение ключа')
    await waitFor(() => expect(again).toHaveFocus())
    expect(again).toHaveValue('')
    await user.type(again, 'second')
    await user.click(
      screen.getByRole('button', { name: 'Записать и проверить' }),
    )

    await waitFor(() => expect(setSecret).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(checkKey).toHaveBeenCalledTimes(2))
    expect(relaunch).toHaveBeenCalledTimes(1)
    expect(await screen.findByTestId('key-needed-verdict')).toHaveTextContent(
      'Ключ работает: сервер ответил кодом 200.',
    )
  })

  it('403: «Домен закрыт сетью» и ссылка на сеть песочницы', async () => {
    const user = userEvent.setup()
    mockProviders()
    vi.spyOn(api, 'setSecret').mockResolvedValue(secretDone())
    vi.spyOn(api, 'checkKey').mockResolvedValue(checkDone('network', 403))
    renderPanel()

    await screen.findByText(
      'Нужен ключ для провайдера «corp» (переменная CORP_API_KEY)',
    )
    await user.type(await screen.findByLabelText('Значение ключа'), 'key')
    await user.click(
      screen.getByRole('button', { name: 'Записать и запустить' }),
    )

    const verdict = await screen.findByTestId('key-needed-verdict')
    expect(verdict).toHaveTextContent('Домен закрыт сетью')
    const link = within(verdict).getByRole('link', {
      name: 'Открыть сеть песочницы',
    })
    expect(link).toHaveAttribute('href', '/sandboxes/demo-sbx?tab=network')
  })

  it('ошибка записи ключа показывается карточкой, запуск не подаётся', async () => {
    const user = userEvent.setup()
    mockProviders()
    vi.spyOn(api, 'setSecret').mockRejectedValue(
      new ApiError(
        400,
        errorBody('secret.source_invalid', { source: 'value', field: 'value' }),
      ),
    )
    const { relaunch } = renderPanel()

    await screen.findByText(
      'Нужен ключ для провайдера «corp» (переменная CORP_API_KEY)',
    )
    await user.type(await screen.findByLabelText('Значение ключа'), 'key')
    await user.click(
      screen.getByRole('button', { name: 'Записать и запустить' }),
    )

    expect(await screen.findByText('Ключ не сохранён')).toBeInTheDocument()
    expect(
      screen.getByText(/Источник ключа указан неверно/),
    ).toBeInTheDocument()
    expect(relaunch).not.toHaveBeenCalled()
  })

  it('сбой проверки показывается карточкой после успешного запуска', async () => {
    const user = userEvent.setup()
    mockProviders()
    vi.spyOn(api, 'setSecret').mockResolvedValue(secretDone())
    vi.spyOn(api, 'checkKey').mockRejectedValue(
      new ApiError(
        409,
        errorBody('secret.sandbox_not_running', {
          name: 'demo-sbx',
          state: 'stopped',
        }),
      ),
    )
    const { relaunch } = renderPanel()

    await screen.findByText(
      'Нужен ключ для провайдера «corp» (переменная CORP_API_KEY)',
    )
    await user.type(await screen.findByLabelText('Значение ключа'), 'key')
    await user.click(
      screen.getByRole('button', { name: 'Записать и запустить' }),
    )

    expect(relaunch).toHaveBeenCalledTimes(1)
    expect(
      await screen.findByText('Проверка ключа не выполнена'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Песочница «demo-sbx» не работает/),
    ).toBeInTheDocument()
    expect(screen.queryByTestId('key-needed-verdict')).not.toBeInTheDocument()
  })
})
