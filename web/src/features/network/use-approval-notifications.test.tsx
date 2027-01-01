// Тесты системных уведомлений о новых запросах доступа (FR-NET-08,
// T-3.14.28): уведомление только для нового идентификатора и только с
// разрешением; в тексте — песочница и адрес запроса, без содержимого
// запроса (NFR-SEC-06); клик показывает главное окно (трей) и ведёт на
// /network.

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { act, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { queryKeys, type Settings } from '@/shared/api'
import type { ApprovalView } from '@/shared/api/contracts'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

import { useApprovalNotifications } from './use-approval-notifications'

const FIRST: ApprovalView = {
  id: 'network:demo-1',
  sandbox: 'demo-tls',
  title: 'api.example.com:443',
  detail: 'approval required by policy "default deny"',
  options: [
    { id: 'allow', label: 'Allow' },
    { id: 'dismiss', label: 'Dismiss' },
  ],
}

const SECOND: ApprovalView = {
  id: 'network:demo-2',
  sandbox: 'demo-oc',
  title: 'blocked.example.com:443',
  detail: 'approval required by policy "default deny"',
  options: [
    { id: 'allow', label: 'Allow' },
    { id: 'dismiss', label: 'Dismiss' },
  ],
}

interface NotificationCall {
  title: string
  options: { body?: string; tag?: string }
  onclick: (() => void) | null
}

const created: NotificationCall[] = []

class FakeNotification {
  static permission: NotificationPermission = 'granted'
  onclick: (() => void) | null = null

  constructor(
    public title: string,
    public options: { body?: string; tag?: string },
  ) {
    created.push(this)
  }
}

function Probe() {
  useApprovalNotifications(true)
  return null
}

function renderHookInRouter(client: QueryClient) {
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <Probe />
        <Outlet />
      </>
    ),
  })
  const networkRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/network',
    component: () => <p>network</p>,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([networkRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

beforeEach(() => {
  created.length = 0
  resetMockSettings()
  FakeNotification.permission = 'granted'
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    writable: true,
    value: FakeNotification,
  })
})

afterEach(async () => {
  await i18n.changeLanguage('ru')
  vi.restoreAllMocks()
  delete (window as unknown as { sbxDesktop?: unknown }).sbxDesktop
  delete (window as unknown as { Notification?: unknown }).Notification
})

describe('useApprovalNotifications (FR-NET-08, T-3.14.28)', () => {
  it('новый запрос даёт уведомление с песочницей и адресом, без содержимого запроса', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const settings = {
      approvalSystemNotifications: true,
    } as Settings
    client.setQueryData(queryKeys.settings, settings)
    client.setQueryData(queryKeys.approvals, [FIRST])

    renderHookInRouter(client)
    // Первый снимок — только запоминаем идентификаторы
    await waitFor(() => expect(created).toHaveLength(0))

    act(() => {
      client.setQueryData(queryKeys.approvals, [FIRST, SECOND])
    })

    await waitFor(() => expect(created).toHaveLength(1))
    const notification = created[0]
    expect(notification?.title).toBe('Ожидает разрешения: demo-oc')
    expect(notification?.options.body).toBe('blocked.example.com:443')
    expect(notification?.options.tag).toBe('network:demo-2')
    // Подробности запроса (причина политики и прочее) в текст не попадают
    expect(notification?.options.body).not.toContain('default deny')
    expect(notification?.title).not.toContain('default deny')

    // Повторный снимок того же списка уведомление не повторяет
    act(() => {
      client.setQueryData(queryKeys.approvals, [FIRST, SECOND])
    })
    await waitFor(() => expect(created).toHaveLength(1))
  })

  it('клик открывает главное окно (если окно в трее) и ведёт на /network?tab=access', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    client.setQueryData(queryKeys.settings, {
      approvalSystemNotifications: true,
    } as Settings)
    client.setQueryData(queryKeys.approvals, [FIRST])
    const showMainWindow = vi.fn()
    ;(
      window as unknown as { sbxDesktop?: { showMainWindow?: () => void } }
    ).sbxDesktop = { showMainWindow }

    const router = renderHookInRouter(client)
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))

    act(() => {
      client.setQueryData(queryKeys.approvals, [FIRST, SECOND])
    })
    await waitFor(() => expect(created).toHaveLength(1))

    act(() => {
      created[0]?.onclick?.()
    })
    expect(showMainWindow).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(router.state.location.pathname).toBe('/network'))
    expect(router.state.location.search).toEqual({ tab: 'access' })
  })

  it('без разрешения на уведомления уведомление не показывается', async () => {
    FakeNotification.permission = 'denied'
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    client.setQueryData(queryKeys.settings, {
      approvalSystemNotifications: true,
    } as Settings)
    client.setQueryData(queryKeys.approvals, [FIRST])

    renderHookInRouter(client)
    await waitFor(() => expect(created).toHaveLength(0))
    act(() => {
      client.setQueryData(queryKeys.approvals, [FIRST, SECOND])
    })
    await waitFor(() => expect(created).toHaveLength(0))
  })
})
