// Тесты оверлея входа в Docker (T-3.14.4, FR-GEN-15): открытие начинает
// новую попытку входа, старая завершённая сессия не продолжает действие,
// успешный вход вызывает onDone один раз, закрытие отменяет незавершённую
// сессию.

import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { LoginEventBus, api } from '@/shared/api'
import type { EventBridge } from '@/shared/api'
import { BridgeContext } from '@/shared/api/bridge-context'
import type { LoginSessionInfo } from '@/shared/api/contracts'

import { LoginOverlay } from './LoginOverlay'

const STARTED_AT = '2026-12-16T10:00:00.000Z'
const EXPIRES_AT = '2026-12-16T10:05:00.000Z'

function session(overrides: Partial<LoginSessionInfo> = {}): LoginSessionInfo {
  return {
    id: 'login-1',
    status: 'pending',
    authUrl: null,
    startedAt: STARTED_AT,
    expiresAt: EXPIRES_AT,
    finishedAt: null,
    error: null,
    tail: [],
    ...overrides,
  }
}

function renderOverlay() {
  const loginBus = new LoginEventBus()
  const bridge = { loginBus } as unknown as EventBridge
  const onDone = vi.fn()
  const onClose = vi.fn()
  render(
    <BridgeContext.Provider value={bridge}>
      <LoginOverlay open onClose={onClose} onDone={onDone} />
    </BridgeContext.Provider>,
  )
  return { loginBus, onDone, onClose }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('LoginOverlay', () => {
  it('открытие начинает вход, успешный вход вызывает onDone один раз', async () => {
    vi.spyOn(api, 'getLoginSession').mockResolvedValue(null)
    const start = vi.spyOn(api, 'startLogin').mockResolvedValue(session())
    vi.spyOn(api, 'sendLoginInput').mockResolvedValue(undefined)
    vi.spyOn(api, 'resizeLogin').mockResolvedValue(undefined)
    const { loginBus, onDone } = renderOverlay()

    expect(
      await screen.findByRole('dialog', { name: 'Вход в Docker' }),
    ).toBeInTheDocument()
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1))
    expect(
      screen.getByText(
        'Войдите в Docker — после входа прерванное действие продолжится автоматически.',
      ),
    ).toBeInTheDocument()

    act(() => {
      loginBus.publish({
        session: session({
          status: 'authenticated',
          finishedAt: '2026-12-16T10:00:05.000Z',
        }),
      })
    })
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
  })

  it('уже идущая сессия переиспользуется без нового старта', async () => {
    vi.spyOn(api, 'getLoginSession').mockResolvedValue(session())
    const start = vi.spyOn(api, 'startLogin').mockResolvedValue(session())
    vi.spyOn(api, 'sendLoginInput').mockResolvedValue(undefined)
    vi.spyOn(api, 'resizeLogin').mockResolvedValue(undefined)
    const { loginBus, onDone } = renderOverlay()

    expect(await screen.findByText('Ожидание входа')).toBeInTheDocument()
    expect(start).not.toHaveBeenCalled()
    act(() => {
      loginBus.publish({
        session: session({
          status: 'authenticated',
          finishedAt: '2026-12-16T10:00:05.000Z',
        }),
      })
    })
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
  })

  it('старая завершённая сессия не продолжает действие: начинается новый вход', async () => {
    vi.spyOn(api, 'getLoginSession').mockResolvedValue(
      session({
        id: 'login-old',
        status: 'authenticated',
        finishedAt: '2026-12-15T10:00:05.000Z',
      }),
    )
    const start = vi
      .spyOn(api, 'startLogin')
      .mockResolvedValue(session({ id: 'login-new' }))
    vi.spyOn(api, 'sendLoginInput').mockResolvedValue(undefined)
    vi.spyOn(api, 'resizeLogin').mockResolvedValue(undefined)
    const { loginBus, onDone } = renderOverlay()

    await waitFor(() => expect(start).toHaveBeenCalledTimes(1))
    expect(onDone).not.toHaveBeenCalled()
    expect(await screen.findByText('login-new')).toBeInTheDocument()
    act(() => {
      loginBus.publish({
        session: session({
          id: 'login-new',
          status: 'authenticated',
          finishedAt: '2026-12-16T10:00:05.000Z',
        }),
      })
    })
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
  })

  it('закрытие отменяет незавершённую сессию и вызывает onClose', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getLoginSession').mockResolvedValue(session())
    vi.spyOn(api, 'sendLoginInput').mockResolvedValue(undefined)
    vi.spyOn(api, 'resizeLogin').mockResolvedValue(undefined)
    const cancel = vi
      .spyOn(api, 'cancelLogin')
      .mockResolvedValue(session({ status: 'cancelled' }))
    const { onClose, onDone } = renderOverlay()

    expect(await screen.findByText('Ожидание входа')).toBeInTheDocument()
    const cancelButtons = screen.getAllByRole('button', { name: 'Отменить' })
    await user.click(cancelButtons[cancelButtons.length - 1] as HTMLElement)
    await waitFor(() => expect(cancel).toHaveBeenCalledWith('login-1'))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onDone).not.toHaveBeenCalled()
  })
})
