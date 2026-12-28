// Тесты переключателя системных уведомлений о запросах доступа (T-3.2.1,
// FR-NET-08): включение запрашивает разрешение браузера и сохраняет
// настройку только при «granted»; отказ, отсутствие поддержки API и
// недоступное ядро — пояснение без сохранения.

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { api, queryKeys } from '@/shared/api'
import type { Settings } from '@/shared/api/contracts'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

import { ApprovalNotificationsToggle } from './ApprovalNotificationsToggle'

type FakeNotificationStatic = {
  permission: NotificationPermission
  requestPermission: () => Promise<NotificationPermission>
}

function stubNotification(
  permission: NotificationPermission,
  requestResult: NotificationPermission,
): FakeNotificationStatic {
  const stub: FakeNotificationStatic = {
    permission,
    requestPermission: vi.fn(() => Promise.resolve(requestResult)),
  }
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    writable: true,
    value: stub,
  })
  return stub
}

function removeStub() {
  delete (window as unknown as { Notification?: unknown }).Notification
}

async function renderToggle(overrides: Partial<Settings> = {}) {
  const base = await api.getSettings()
  const initial: Settings = { ...base, ...overrides }
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  queryClient.setQueryData(queryKeys.settings, initial)
  render(
    <QueryClientProvider client={queryClient}>
      <ApprovalNotificationsToggle />
    </QueryClientProvider>,
  )
  const patch = vi
    .spyOn(api, 'patchSettings')
    .mockImplementation(async (changes) => {
      const next = queryClient.getQueryData<Settings>(queryKeys.settings)
      return { ...(next ?? initial), ...changes } as Settings
    })
  return { patch, stubs: { initial } }
}

function toggle() {
  return screen.getByRole('switch', {
    name: 'Системные уведомления о запросах доступа',
  })
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  removeStub()
  vi.restoreAllMocks()
})

describe('ApprovalNotificationsToggle (T-3.2.1)', () => {
  it('включение с данным разрешением запрашивает permission и сохраняет настройку', async () => {
    const user = userEvent.setup()
    const stub = stubNotification('default', 'granted')
    const { patch } = await renderToggle({
      approvalSystemNotifications: false,
    })

    expect(toggle()).toHaveAttribute('aria-checked', 'false')
    await user.click(toggle())

    expect(stub.requestPermission).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(patch).toHaveBeenCalledWith({
        approvalSystemNotifications: true,
      })
    })
    await waitFor(() => {
      expect(toggle()).toHaveAttribute('aria-checked', 'true')
    })
  })

  it('разрешение не дано — настройка не сохраняется, показано пояснение', async () => {
    const user = userEvent.setup()
    stubNotification('default', 'denied')
    const { patch } = await renderToggle({
      approvalSystemNotifications: false,
    })

    await user.click(toggle())

    await waitFor(() => {
      expect(
        screen.getByText(
          'Браузер не дал разрешение на уведомления — включите их в настройках браузера и попробуйте снова',
        ),
      ).toBeInTheDocument()
    })
    expect(patch).not.toHaveBeenCalled()
    expect(toggle()).toHaveAttribute('aria-checked', 'false')
    // После отказа переключатель выключен, повторный клик не нужен
    expect(toggle()).toBeDisabled()
  })

  it('браузер заранее запретил уведомления — переключатель выключен с пояснением', async () => {
    stubNotification('denied', 'denied')
    await renderToggle({ approvalSystemNotifications: false })

    expect(toggle()).toBeDisabled()
    expect(
      screen.getByText(
        'Браузер не дал разрешение на уведомления — включите их в настройках браузера и попробуйте снова',
      ),
    ).toBeInTheDocument()
  })

  it('без API уведомлений — пояснение и выключенный переключатель', async () => {
    await renderToggle({ approvalSystemNotifications: false })

    expect(toggle()).toBeDisabled()
    expect(
      screen.getByText('Системные уведомления не поддерживаются этим окном'),
    ).toBeInTheDocument()
  })

  it('ядро не отвечает — пояснение и выключенный переключатель', async () => {
    // API уведомлений есть: пояснение именно про ядро, а не про поддержку
    stubNotification('default', 'default')
    vi.spyOn(api, 'getSettings').mockRejectedValue(new Error('core down'))
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    render(
      <QueryClientProvider client={queryClient}>
        <ApprovalNotificationsToggle />
      </QueryClientProvider>,
    )

    // Чтение настроек падает: пояснение про ядро, переключатель выключен
    await waitFor(() => {
      expect(
        screen.getByText('Настройка недоступна: ядро не отвечает'),
      ).toBeInTheDocument()
    })
    expect(toggle()).toBeDisabled()
  })

  it('выключение сохраняет настройку выключенной', async () => {
    const user = userEvent.setup()
    stubNotification('granted', 'granted')
    const { patch } = await renderToggle({
      approvalSystemNotifications: true,
    })

    expect(toggle()).toHaveAttribute('aria-checked', 'true')
    await user.click(toggle())

    await waitFor(() => {
      expect(patch).toHaveBeenCalledWith({
        approvalSystemNotifications: false,
      })
    })
    expect(toggle()).toHaveAttribute('aria-checked', 'false')
  })

  it('сбой сохранения показывает уведомление с причиной', async () => {
    const user = userEvent.setup()
    stubNotification('granted', 'granted')
    const { patch } = await renderToggle({
      approvalSystemNotifications: true,
    })
    patch.mockRejectedValueOnce(new Error('network down'))

    await user.click(toggle())

    expect(
      await screen.findByText('Не удалось сохранить настройку уведомлений'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
  })
})
