// Тесты вкладки «Сертификаты» песочницы: добавленные образом и «до удаления
// песочницы», пометка и ссылка «Включить в образ», установка операцией
// cert.install с предупреждением о недоверенном издателе и пояснением о
// пропущенном перезапуске сервера агента, удаление с подтверждением,
// остановленная песочница и демо-режим без действий.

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
import type {
  CertificateView,
  Operation,
  SandboxCertificates,
  SystemStatus,
} from '@/shared/api/contracts'

import { SandboxCertificatesTab } from './SandboxCertificatesTab'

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

function certView(name: string): CertificateView {
  return {
    name,
    chain: [
      {
        subject: `CN=${name}`,
        issuer: `CN=${name}`,
        notBefore: '2026-01-01T00:00:00.000Z',
        notAfter: '2028-09-20T00:00:00.000Z',
        fingerprint: 'aa'.repeat(32),
        kind: 'root',
        serial: '01',
        daysLeft: 900,
        expiresSoon: false,
        expired: false,
      },
    ],
    firstNotBefore: '2026-01-01T00:00:00.000Z',
    lastNotAfter: '2028-09-20T00:00:00.000Z',
    daysLeft: 900,
    expiresSoon: false,
    expired: false,
    usedBy: { images: [], providers: [] },
    problem: null,
  }
}

const LIST: SandboxCertificates = {
  builtin: [
    {
      name: 'builtin-ca',
      temporary: false,
      inImage: true,
      certificate: certView('builtin-ca'),
    },
  ],
  manual: [
    {
      name: 'manual-ca',
      temporary: true,
      inImage: false,
      certificate: certView('manual-ca'),
    },
  ],
  installedCount: 2,
}

function installOperation(
  name: string,
  sandbox: string,
  issuerTrusted: boolean,
): Operation {
  const now = '2026-12-16T10:00:00.000Z'
  return {
    id: 'op-cert-install',
    type: 'cert.install',
    status: 'succeeded',
    title: {
      code: 'op.cert.install',
      params: { name, sandbox },
    },
    object: sandbox,
    queueClass: `sandbox:${sandbox}`,
    createdAt: now,
    startedAt: now,
    finishedAt: now,
    steps: [
      {
        id: 'check',
        title: { code: 'step.cert.check', params: {} },
        status: 'succeeded',
        detail: {},
        startedAt: now,
        finishedAt: now,
      },
      {
        id: 'install',
        title: { code: 'step.cert.install', params: {} },
        status: 'succeeded',
        detail: {},
        startedAt: now,
        finishedAt: now,
      },
      {
        id: 'verify',
        title: { code: 'step.cert.verify', params: {} },
        status: 'succeeded',
        detail: { inStore: true, issuerTrusted },
        startedAt: now,
        finishedAt: now,
      },
      {
        id: 'restart',
        title: { code: 'step.cert.restart', params: {} },
        status: 'skipped',
        detail: { reason: 'agent_restart_unverified' },
        startedAt: now,
        finishedAt: now,
      },
    ],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function uninstallOperation(name: string, sandbox: string): Operation {
  const base = installOperation(name, sandbox, true)
  return {
    ...base,
    id: 'op-cert-uninstall',
    type: 'cert.uninstall',
    title: {
      code: 'op.cert.uninstall',
      params: { name, sandbox },
    },
    steps: base.steps
      ?.slice(0, 3)
      .map((step) => (step.id === 'verify' ? { ...step, id: 'verify' } : step)),
  }
}

function renderTab(props: {
  state?: string
  imageId?: string | null
  sandbox?: string
}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <SandboxCertificatesTab
          sandbox={props.sandbox ?? 'dotnet10'}
          state={props.state ?? 'running'}
          imageId={props.imageId ?? 'dotnet10'}
        />
      </QueryClientProvider>
    ),
  })
  const routes = [
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/images',
      validateSearch: (search: Record<string, unknown>): { image?: string } =>
        typeof search['image'] === 'string' ? { image: search['image'] } : {},
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/operations/$id',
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
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('SandboxCertificatesTab', () => {
  it('делит сертификаты на добавленные образом и до удаления песочницы', async () => {
    vi.spyOn(api, 'sandboxCertificates').mockResolvedValue(LIST)
    renderTab({})

    expect(
      await screen.findByRole('heading', { name: 'Добавленные образом' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'До удаления песочницы' }),
    ).toBeInTheDocument()
    expect(screen.getByText('builtin-ca')).toBeInTheDocument()
    expect(screen.getByText('manual-ca')).toBeInTheDocument()
    expect(screen.getByText('из образа')).toBeInTheDocument()
    expect(screen.getByText('до удаления песочницы')).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Включить в образ' }),
    ).toHaveAttribute('href', '/images?image=dotnet10')
    expect(
      screen.getByRole('button', { name: 'Установить сертификат' }),
    ).toBeEnabled()
    // Удалить можно только установленный вручную
    expect(screen.getAllByRole('button', { name: 'Удалить' })).toHaveLength(1)
  })

  it('устанавливает сертификат операцией и показывает предупреждения шагов', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'sandboxCertificates').mockResolvedValue(LIST)
    vi.spyOn(api, 'listCertificates').mockResolvedValue([certView('new-ca')])
    const install = vi
      .spyOn(api, 'installCertificate')
      .mockResolvedValue(installOperation('new-ca', 'dotnet10', false))
    renderTab({})

    await user.click(
      await screen.findByRole('button', { name: 'Установить сертификат' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Установка сертификата в песочницу dotnet10',
    })
    expect(
      within(dialog).getByText(/После этого сервер агента перезапустится/),
    ).toBeInTheDocument()
    expect(
      await within(dialog).findByLabelText('Сертификат библиотеки'),
    ).toHaveValue('new-ca')
    await user.click(within(dialog).getByRole('button', { name: 'Установить' }))

    await waitFor(() =>
      expect(install).toHaveBeenCalledWith('dotnet10', 'new-ca'),
    )
    expect(
      await screen.findByText(
        'Сертификат new-ca установлен в песочницу dotnet10',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText(/издатель ещё не доверен/)).toBeInTheDocument()
    expect(
      screen.getByText(/Сервер агента не перезапускался/),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Установка сертификата new-ca в песочницу dotnet10'),
    ).toBeInTheDocument()
  })

  it('удаляет сертификат песочницы с подтверждением', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'sandboxCertificates').mockResolvedValue(LIST)
    const uninstall = vi
      .spyOn(api, 'uninstallCertificate')
      .mockResolvedValue(uninstallOperation('manual-ca', 'dotnet10'))
    renderTab({})

    await user.click(await screen.findByRole('button', { name: 'Удалить' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Удалить сертификат manual-ca из песочницы dotnet10?',
    })
    expect(
      within(dialog).getByText(/После этого сервер агента перезапустится/),
    ).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))
    await waitFor(() =>
      expect(uninstall).toHaveBeenCalledWith('dotnet10', 'manual-ca'),
    )
    expect(
      await screen.findByText(
        'Сертификат manual-ca удалён из песочницы dotnet10',
      ),
    ).toBeInTheDocument()
  })

  it('остановленная песочница: пояснение, действия скрыты', async () => {
    vi.spyOn(api, 'sandboxCertificates').mockResolvedValue(LIST)
    renderTab({ state: 'stopped' })

    expect(
      await screen.findByText(
        /Песочница dotnet10 остановлена — установка и удаление сертификатов недоступны/,
      ),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Установить сертификат' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Удалить' }),
    ).not.toBeInTheDocument()
    // Списки сертификатов по-прежнему видны
    expect(await screen.findByText('builtin-ca')).toBeInTheDocument()
  })

  it('в демо-режиме действия скрыты с пояснением', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status({ demo: true }))
    vi.spyOn(api, 'sandboxCertificates').mockResolvedValue(LIST)
    renderTab({})

    expect(
      await screen.findByText(/Демо-режим: установка и удаление сертификатов/),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Установить сертификат' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Удалить' }),
    ).not.toBeInTheDocument()
  })
})
