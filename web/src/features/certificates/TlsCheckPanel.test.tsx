// Тесты блока «Проверка TLS»: выбор провайдера, запуск операции
// cert.tls_check, вердикты ok / fix_sandbox с установкой сертификата /
// fix_host с инструкцией и без кнопок установки, остановленная песочница.

import { render, screen, waitFor } from '@testing-library/react'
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
import type {
  Operation,
  OperationStep,
  ProviderView,
  SystemStatus,
} from '@/shared/api/contracts'

import { TlsCheckPanel } from './TlsCheckPanel'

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

const PROVIDERS: ProviderView[] = [
  {
    name: 'corp',
    title: 'Corp',
    endpoint: 'https://ai.example.local/v1',
    local: false,
    secretEnv: null,
    keyPresent: null,
    defaultModel: null,
    models: [],
    images: [],
    certificates: ['corp-root-ca'],
  },
  {
    name: 'local',
    title: 'Local',
    endpoint: '',
    local: true,
    secretEnv: null,
    keyPresent: null,
    defaultModel: null,
    models: [],
    images: [],
    certificates: [],
  },
]

function step(
  id: string,
  status: OperationStep['status'],
  detail: OperationStep['detail'] = {},
): OperationStep {
  return {
    id,
    title: { code: `step.tls.${id}`, params: {} },
    status,
    detail,
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt: '2026-12-16T10:00:00.000Z',
  }
}

function tlsOperation(verdictDetail: Record<string, unknown>): Operation {
  const verdict = String(verdictDetail.verdict)
  const failed = verdict !== 'ok'
  const now = '2026-12-16T10:00:00.000Z'
  return {
    id: 'op-tls-1',
    type: 'cert.tls_check',
    status: 'succeeded',
    title: {
      code: 'op.cert.tls_check',
      params: { provider: 'corp', sandbox: 'demo' },
    },
    object: 'demo',
    queueClass: null,
    createdAt: now,
    startedAt: now,
    finishedAt: now,
    steps: [
      step('check', 'succeeded', {
        provider: 'corp',
        endpoint: 'https://ai.example.local/v1',
        host: 'ai.example.local',
        port: 443,
        scheme: 'https',
      }),
      step('resolve', 'succeeded', {
        resolved: true,
        addresses: ['192.0.2.19'],
      }),
      step('host', 'succeeded', {
        ok: true,
        trusted: true,
        subject: 'CN=ai.example.local',
        issuer: 'CN=Corp CA',
        notAfter: '2027-02-12T00:00:00.000Z',
        fingerprint: 'aa'.repeat(32),
        daysLeft: 58,
      }),
      step('rule', 'succeeded', {
        granted: true,
        resource: 'ai.example.local:443',
        source: 'rule',
      }),
      step(
        'sandbox',
        verdict === 'fix_sandbox' ? 'failed' : 'succeeded',
        verdict === 'fix_sandbox'
          ? {
              ok: false,
              reason: 'issuer_untrusted',
              verifyCode: 20,
              message: 'unable to get local issuer certificate (20)',
            }
          : { ok: true, httpCode: 200 },
      ),
      step('chain', 'succeeded', {
        proxy: 'gateway.docker.internal:3128',
        directIssuer: 'CN=ai.example.local',
        proxyIssuer: 'CN=ai.example.local',
        same: true,
      }),
      step(
        'agent',
        verdict === 'fix_sandbox' ? 'failed' : 'succeeded',
        verdict === 'fix_sandbox'
          ? {
              ok: false,
              reason: 'issuer_untrusted',
              code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
              message: 'unable to get local issuer certificate',
            }
          : { ok: true, httpCode: 200 },
      ),
      step(
        'verdict',
        failed ? 'failed' : 'succeeded',
        verdictDetail as OperationStep['detail'],
      ),
    ],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function installOperation(name: string, sandbox: string): Operation {
  const now = '2026-12-16T10:00:00.000Z'
  return {
    id: 'op-install-1',
    type: 'cert.install',
    status: 'succeeded',
    title: { code: 'op.cert.install', params: { name, sandbox } },
    object: sandbox,
    queueClass: null,
    createdAt: now,
    startedAt: now,
    finishedAt: now,
    steps: [
      step('check', 'succeeded'),
      step('install', 'succeeded'),
      step('verify', 'succeeded'),
      step('restart', 'skipped'),
    ],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function renderPanel(state = 'running') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <TlsCheckPanel sandbox="demo" state={state} />
      </QueryClientProvider>
    ),
  })
  const routes = [
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/operations/$id',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/environment/certificates',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/sandboxes/$name',
      validateSearch: (search: Record<string, unknown>): { tab?: string } =>
        typeof search['tab'] === 'string' ? { tab: search['tab'] } : {},
      component: () => null,
    }),
  ]
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return { client }
}

beforeEach(() => {
  vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
  vi.spyOn(api, 'listProviders').mockResolvedValue(PROVIDERS)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('TlsCheckPanel', () => {
  it('запускает проверку и показывает вердикт ok', async () => {
    const user = userEvent.setup()
    const tlsCheck = vi.spyOn(api, 'tlsCheck').mockResolvedValue(
      tlsOperation({
        verdict: 'ok',
        chainVerifiedAt: 'sandbox',
        hostTrusted: true,
        sandboxOk: true,
        ruleGranted: true,
        certificate: null,
      }),
    )
    renderPanel()

    expect(
      await screen.findByRole('heading', {
        name: 'Проверка TLS: провайдер corp · ai.example.local:443 · песочница demo',
      }),
    ).toBeInTheDocument()
    expect(screen.getByTestId('tls-check-panel')).toHaveAccessibleName(
      'Проверка TLS: провайдер corp · ai.example.local:443 · песочница demo',
    )
    const select = screen.getByLabelText('Провайдер')
    expect(select).toHaveValue('corp')
    // Провайдер без адреса в выборе отсутствует
    expect(screen.getAllByRole('option')).toHaveLength(1)
    expect(
      screen.queryByRole('option', { name: /^local/ }),
    ).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Запустить' }))

    await waitFor(() => expect(tlsCheck).toHaveBeenCalledWith('demo', 'corp'))
    expect(
      await screen.findByText(/Проверка прошла: имя разрешается/),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Цепочка сертификатов проверяется в песочнице/),
    ).toBeInTheDocument()
    expect(screen.getByText('Разрешение имени на хосте')).toBeInTheDocument()
    expect(screen.getByText('Адреса: 192.0.2.19')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /Установить/ }),
    ).not.toBeInTheDocument()
  })

  it('fix_sandbox: кнопка установки видна и вызывает cert.install', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'tlsCheck').mockResolvedValue(
      tlsOperation({
        verdict: 'fix_sandbox',
        chainVerifiedAt: 'sandbox',
        hostTrusted: true,
        sandboxOk: false,
        ruleGranted: true,
        certificate: 'corp-root-ca',
      }),
    )
    const install = vi
      .spyOn(api, 'installCertificate')
      .mockResolvedValue(installOperation('corp-root-ca', 'demo'))
    renderPanel()

    await user.click(await screen.findByRole('button', { name: 'Запустить' }))
    expect(
      await screen.findByText(/Запрос из песочницы не прошёл проверку цепочки/),
    ).toBeInTheDocument()
    const button = screen.getByRole('button', {
      name: 'Установить corp-root-ca в песочницу',
    })
    await user.click(button)

    await waitFor(() =>
      expect(install).toHaveBeenCalledWith('demo', 'corp-root-ca'),
    )
    expect(
      await screen.findByText(
        'Сертификат corp-root-ca установлен в песочницу. Повторите проверку.',
      ),
    ).toBeInTheDocument()
  })

  it('fix_host: инструкция ручной установки, кнопок установки нет', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'tlsCheck').mockResolvedValue(
      tlsOperation({
        verdict: 'fix_host',
        chainVerifiedAt: 'host',
        hostTrusted: false,
        sandboxOk: true,
        ruleGranted: true,
        certificate: null,
      }),
    )
    renderPanel()

    await user.click(await screen.findByRole('button', { name: 'Запустить' }))

    expect(
      await screen.findByText(/Проверка цепочки проходит на хосте/),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Приложение не изменяет хранилище сертификатов/),
    ).toBeInTheDocument()
    expect(
      screen.getByText('certutil -addstore -f Root <файл>.pem'),
    ).toBeInTheDocument()
    expect(screen.getByText(/certmgr\.msc/)).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /Установить/ }),
    ).not.toBeInTheDocument()
  })

  it('fix_host с сертификатом: инструкция для хоста и кнопка установки в песочницу', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'tlsCheck').mockResolvedValue(
      tlsOperation({
        verdict: 'fix_host',
        chainVerifiedAt: 'host',
        hostTrusted: false,
        sandboxOk: false,
        ruleGranted: true,
        certificate: 'corp-root-ca',
      }),
    )
    renderPanel()

    await user.click(await screen.findByRole('button', { name: 'Запустить' }))

    expect(
      await screen.findByText(/Проверка цепочки проходит на хосте/),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/В песочнице центр «corp-root-ca» тоже не доверен/),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', {
        name: 'Установить corp-root-ca в песочницу',
      }),
    ).toBeInTheDocument()
  })

  it('в демо-режиме установка сертификата из итога выключена с пояснением', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status({ demo: true }))
    vi.spyOn(api, 'tlsCheck').mockResolvedValue(
      tlsOperation({
        verdict: 'fix_sandbox',
        chainVerifiedAt: 'sandbox',
        hostTrusted: true,
        sandboxOk: false,
        ruleGranted: true,
        certificate: 'corp-root-ca',
      }),
    )
    const install = vi.spyOn(api, 'installCertificate')
    renderPanel()

    await user.click(await screen.findByRole('button', { name: 'Запустить' }))
    expect(
      await screen.findByText(/Запрос из песочницы не прошёл проверку цепочки/),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', {
        name: 'Установить corp-root-ca в песочницу',
      }),
    ).toBeDisabled()
    expect(
      screen.getByText(
        'Демо-режим: установка и удаление сертификатов недоступны — данные приходят из записей демо.',
      ),
    ).toBeInTheDocument()
    expect(install).not.toHaveBeenCalled()
  })

  it('остановленная песочница: кнопка запуска заблокирована', async () => {
    renderPanel('stopped')

    expect(
      await screen.findByText(
        /Песочница demo остановлена — проверка TLS недоступна/,
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Запустить' })).toBeDisabled()
    expect(await screen.findByLabelText('Провайдер')).toBeDisabled()
  })
})
