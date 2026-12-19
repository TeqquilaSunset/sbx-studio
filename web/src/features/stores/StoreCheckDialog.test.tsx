// Тесты проверки соединения хранилища (T-3.1.11, FR-REG-04/10): кнопка
// «Проверить» запускает store.check (202), операция опрашивается до
// завершения, шаги dns/tls/auth/catalog показывают переведённые заголовки,
// пояснения и подсказки из detail; ошибка операции, ошибка запуска,
// прерывание и «Проверить снова» с «Закрыть».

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
  ErrorBody,
  Operation,
  OperationStep,
  StoreSummary,
  SystemStatus,
} from '@/shared/api/contracts'

import { StoresPage } from '@/pages/stores'

const NEXUS: StoreSummary = {
  id: 'corp-nexus',
  title: 'Корпоративный Nexus',
  kind: 'oci',
  endpoint: 'nexus.corp.local:8443',
  namespace: 'sbx',
  auth: { method: 'credentials', username: 'sbx-deploy' },
  baseHash: 'h1',
  pathPrefix: null,
  ca: null,
  file: null,
  publicationCount: 3,
  credentialPresent: true,
}

function status(demo = false): SystemStatus {
  return {
    version: '0.1.0',
    demo,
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
  }
}

function errorBody(
  code: string,
  params: Record<string, string> = {},
  extra: Partial<ErrorBody> = {},
): ErrorBody {
  return {
    code,
    params,
    technical: code,
    details: [],
    hints: [],
    output: '',
    ...extra,
  }
}

const NOW = '2026-12-16T10:00:00.000Z'

function step(
  id: string,
  statusValue: OperationStep['status'],
  detail: OperationStep['detail'] = {},
): OperationStep {
  return {
    id,
    title: { code: `step.store.check.${id}`, params: {} },
    status: statusValue,
    detail,
    startedAt: NOW,
    finishedAt: NOW,
  }
}

function operation(
  id: string,
  statusValue: Operation['status'],
  steps: OperationStep[] = [],
  error: ErrorBody | null = null,
): Operation {
  return {
    id,
    type: 'store.check',
    status: statusValue,
    title: { code: 'op.store.check', params: {} },
    object: 'corp-nexus',
    queueClass: 'store:corp-nexus',
    createdAt: NOW,
    startedAt: NOW,
    finishedAt:
      statusValue === 'queued' || statusValue === 'running' ? null : NOW,
    steps,
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error,
  }
}

function allOkSteps(): OperationStep[] {
  return [
    step('dns', 'succeeded', {
      code: 'store.check.dns.ok',
      params: { host: 'nexus.corp.local' },
    }),
    step('tls', 'succeeded', { code: 'store.check.tls.ok' }),
    step('auth', 'succeeded', { code: 'store.check.auth.ok' }),
    step('catalog', 'succeeded', { code: 'store.check.catalog.ok' }),
  ]
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <StoresPage />
      </QueryClientProvider>
    ),
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/operations/$id',
        component: () => null,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return { client }
}

async function startCheck(user: ReturnType<typeof userEvent.setup>) {
  const card = await screen.findByRole('article', {
    name: 'Хранилище: Корпоративный Nexus',
  })
  await user.click(within(card).getByRole('button', { name: 'Проверить' }))
  return screen.findByRole('dialog', {
    name: 'Проверка соединения: Корпоративный Nexus',
  })
}

function mockDemoList() {
  vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
  vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS])
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('Проверка соединения хранилища', () => {
  it('подаёт store.check, опрашивает операцию и показывает шаги с пояснениями', async () => {
    const user = userEvent.setup()
    mockDemoList()
    const check = vi
      .spyOn(api, 'checkStore')
      .mockResolvedValue(operation('op-check-1', 'queued'))
    const getOperation = vi
      .spyOn(api, 'getOperation')
      .mockResolvedValue(operation('op-check-1', 'succeeded', allOkSteps()))
    renderPage()

    const dialog = await startCheck(user)
    expect(check).toHaveBeenCalledWith('corp-nexus')

    expect(
      await within(dialog).findByText(
        'Проверка имени хранилища',
        {},
        { timeout: 3_000 },
      ),
    ).toBeInTheDocument()
    await waitFor(
      () => {
        expect(getOperation).toHaveBeenCalledWith('op-check-1')
      },
      { timeout: 3_000 },
    )
    expect(
      within(dialog).getByText(
        'Имя хранилища nexus.corp.local разрешается, соединение установлено',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Проверка TLS хранилища'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Сертификат хранилища доверен'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Проверка авторизации в хранилище'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Учётные данные приняты'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Проверка каталога хранилища'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Каталог хранилища читается'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Проверка соединения с хранилищем'),
    ).toBeInTheDocument()
    const logLink = within(dialog).getByRole('link', {
      name: 'Открыть журнал операции',
    })
    expect(logLink).toHaveAttribute('href', '/operations/op-check-1')

    const closeButtons = within(dialog).getAllByRole('button', {
      name: 'Закрыть',
    })
    await user.click(closeButtons[closeButtons.length - 1] as HTMLElement)
    expect(
      screen.queryByRole('dialog', {
        name: 'Проверка соединения: Корпоративный Nexus',
      }),
    ).not.toBeInTheDocument()
  })

  it('операция со статусом failed: шаги с подсказкой и карточка ошибки', async () => {
    const user = userEvent.setup()
    mockDemoList()
    vi.spyOn(api, 'checkStore').mockResolvedValue(
      operation(
        'op-check-failed',
        'failed',
        [
          step('dns', 'succeeded', {
            code: 'store.check.dns.ok',
            params: { host: 'nexus.corp.local' },
          }),
          step('tls', 'failed', {
            code: 'store.check.tls.failed',
            hint: 'store.hint.check_ca',
          }),
          step('auth', 'skipped', { code: 'store.check.auth.skipped' }),
          step('catalog', 'skipped', { code: 'store.check.catalog.skipped' }),
        ],
        errorBody('store.tls_failed'),
      ),
    )
    const getOperation = vi.spyOn(api, 'getOperation')
    renderPage()

    const dialog = await startCheck(user)
    expect(
      await within(dialog).findByText('Проверка TLS хранилища'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Сертификат хранилища не доверен или не подходит к имени',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Проверьте сертификат центра сертификации хранилища из certs/ или доверие к нему в системе',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Авторизация не проверялась: предыдущий шаг не пройден или канал недоступен',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Проверка завершилась ошибкой'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Сертификат хранилища не доверен: проверьте сертификат центра сертификации или цепочку',
      ),
    ).toBeInTheDocument()
    expect(getOperation).not.toHaveBeenCalled()
  })

  it('ошибка запуска показывается карточкой; повтор и прерывание', async () => {
    const user = userEvent.setup()
    mockDemoList()
    const check = vi
      .spyOn(api, 'checkStore')
      .mockRejectedValueOnce(
        new ApiError(
          404,
          errorBody('store.not_found', { value: 'corp-nexus' }),
        ),
      )
      .mockResolvedValueOnce(operation('op-check-int', 'interrupted'))
    renderPage()

    const dialog = await startCheck(user)
    expect(
      await within(dialog).findByText('Не удалось запустить проверку'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Хранилище «corp-nexus» не найдено в библиотеке',
      ),
    ).toBeInTheDocument()

    const recheck = within(dialog).getByRole('button', {
      name: 'Проверить снова',
    })
    expect(recheck).toBeEnabled()
    await user.click(recheck)

    await waitFor(() => {
      expect(check).toHaveBeenCalledTimes(2)
    })
    expect(check.mock.calls[1]).toEqual(['corp-nexus'])
    expect(
      await within(dialog).findByText('Проверка прервана — запустите её снова'),
    ).toBeInTheDocument()
    expect(
      within(dialog).queryByText('Не удалось запустить проверку'),
    ).not.toBeInTheDocument()
  })

  it('терминальная операция показывается сразу, «Проверить снова» подаёт новую', async () => {
    const user = userEvent.setup()
    mockDemoList()
    const check = vi
      .spyOn(api, 'checkStore')
      .mockResolvedValueOnce(operation('op-check-a', 'succeeded', allOkSteps()))
      .mockResolvedValueOnce(operation('op-check-b', 'succeeded', allOkSteps()))
    const getOperation = vi.spyOn(api, 'getOperation')
    renderPage()

    const dialog = await startCheck(user)
    expect(
      await within(dialog).findByText('Проверка каталога хранилища'),
    ).toBeInTheDocument()
    expect(getOperation).not.toHaveBeenCalled()
    expect(
      within(dialog).getByRole('link', { name: 'Открыть журнал операции' }),
    ).toHaveAttribute('href', '/operations/op-check-a')

    await user.click(
      within(dialog).getByRole('button', { name: 'Проверить снова' }),
    )
    await waitFor(() => {
      expect(check).toHaveBeenCalledTimes(2)
    })
    await waitFor(() => {
      expect(
        within(dialog).getByRole('link', { name: 'Открыть журнал операции' }),
      ).toHaveAttribute('href', '/operations/op-check-b')
    })
    expect(getOperation).not.toHaveBeenCalled()
  })
})
