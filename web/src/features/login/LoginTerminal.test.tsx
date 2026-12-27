// Тесты виджета входа (FR-ONB-04): статусы, вывод и ссылка входа, ввод с
// клавиатуры, отмена и повтор, ошибка API.

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { ApiError, LoginEventBus, api } from '@/shared/api'
import type { EventBridge } from '@/shared/api'
import { BridgeContext } from '@/shared/api/bridge-context'
import type { LoginSessionInfo } from '@/shared/api/contracts'

import { LoginTerminal } from './LoginTerminal'

const STARTED_AT = '2026-12-15T12:00:00.000Z'
const EXPIRES_AT = '2026-12-15T12:05:00.000Z'
const AUTH_URL = 'https://login.docker.com/activate?user_code=XXXX-XXXX'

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

function renderWidget() {
  const loginBus = new LoginEventBus()
  const bridge = { loginBus } as unknown as EventBridge
  render(
    <BridgeContext.Provider value={bridge}>
      <LoginTerminal />
    </BridgeContext.Provider>,
  )
  return { loginBus }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('LoginTerminal', () => {
  it('без сессии показывает «Нет авторизации» и начинает вход', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getLoginSession').mockResolvedValue(null)
    const start = vi.spyOn(api, 'startLogin').mockResolvedValue(session())
    const { loginBus } = renderWidget()

    expect(await screen.findByText('Нет авторизации')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Начать вход' }))
    expect(start).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('Ожидание входа')).toBeInTheDocument()

    // Ссылка входа — обычная ссылка в новой вкладке без утечки referrer
    act(() => {
      loginBus.publish({
        session: session({ authUrl: AUTH_URL }),
        text: '  https://login.docker.com/activate?user_code=XXXX-XXXX\n',
      })
    })
    const link = await screen.findByRole('link', {
      name: 'Открыть страницу входа',
    })
    expect(link).toHaveAttribute('href', AUTH_URL)
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    // Вывод терминала виден построчно
    expect(
      screen.getByText('https://login.docker.com/activate?user_code=XXXX-XXXX'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Отменить' })).toBeVisible()

    // Завершение входа: статус «Авторизован», кнопка отмены исчезает
    act(() => {
      loginBus.publish({
        session: session({
          status: 'authenticated',
          authUrl: AUTH_URL,
          finishedAt: '2026-12-15T12:00:05.000Z',
        }),
      })
    })
    expect(await screen.findByText('Авторизован')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Отменить' }),
    ).not.toBeInTheDocument()
  })

  it('ввод с клавиатуры: автофокус, Enter и Ctrl+C', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getLoginSession').mockResolvedValue(session())
    const input = vi.spyOn(api, 'sendLoginInput').mockResolvedValue(undefined)
    renderWidget()

    expect(await screen.findByText('Ожидание входа')).toBeInTheDocument()
    const field = screen.getByLabelText('Ввод в терминал входа')
    await waitFor(() => expect(field).toHaveFocus())

    await user.type(field, 'status{Enter}')
    expect(input).toHaveBeenCalledWith('login-1', 'status')
    expect(field).toHaveValue('')

    // Ctrl+C — прерывание терминала, Enter в пустом поле — перевод строки
    fireEvent.keyDown(field, { key: 'c', ctrlKey: true })
    expect(input).toHaveBeenCalledWith('login-1', '\u0003')
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(input).toHaveBeenCalledWith('login-1', '\r')
  })

  it('отмена и повтор: статус «Вход отменён», затем новая попытка', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getLoginSession').mockResolvedValue(session())
    const cancel = vi.spyOn(api, 'cancelLogin').mockResolvedValue(
      session({
        status: 'cancelled',
        finishedAt: '2026-12-15T12:00:06.000Z',
      }),
    )
    const start = vi
      .spyOn(api, 'startLogin')
      .mockResolvedValue(session({ id: 'login-2' }))
    renderWidget()

    expect(await screen.findByText('Ожидание входа')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Отменить' }))
    expect(cancel).toHaveBeenCalledWith('login-1')
    expect(await screen.findByText('Вход отменён')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(start).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('Ожидание входа')).toBeInTheDocument()
    expect(screen.getByText('login-2')).toBeInTheDocument()
  })

  it('ошибка старта показывается карточкой с текстом кода', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getLoginSession').mockResolvedValue(null)
    vi.spyOn(api, 'startLogin').mockRejectedValue(
      new ApiError(409, {
        code: 'login.already_running',
        params: { id: 'login-1' },
        technical: 'a login session is already active',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderWidget()

    await user.click(await screen.findByRole('button', { name: 'Начать вход' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Ошибка входа')
    expect(alert).toHaveTextContent('Вход уже идёт')
  })

  it('смена колбэка без смены статуса не уведомляет повторно', async () => {
    vi.spyOn(api, 'getLoginSession').mockResolvedValue(null)
    const loginBus = new LoginEventBus()
    const bridge = { loginBus } as unknown as EventBridge
    const first = vi.fn()
    const second = vi.fn()
    const { rerender } = render(
      <BridgeContext.Provider value={bridge}>
        <LoginTerminal onStatusChange={first} />
      </BridgeContext.Provider>,
    )
    expect(await screen.findByText('Нет авторизации')).toBeInTheDocument()
    act(() => {
      loginBus.publish({ session: session({ status: 'pending' }) })
    })
    expect(first).toHaveBeenLastCalledWith('pending')

    // Новый рендер родителя с новым колбэком, статус прежний — повторного
    // уведомления нет (иначе обработчик запускает рендеры по кругу)
    const callsBefore = first.mock.calls.length
    rerender(
      <BridgeContext.Provider value={bridge}>
        <LoginTerminal onStatusChange={second} />
      </BridgeContext.Provider>,
    )
    expect(first).toHaveBeenCalledTimes(callsBefore)
    expect(second).not.toHaveBeenCalled()

    act(() => {
      loginBus.publish({ session: session({ status: 'authenticated' }) })
    })
    expect(second).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenLastCalledWith('authenticated')
  })

  it('при истёкшем ожидании показывает статус и повтор', async () => {
    vi.spyOn(api, 'getLoginSession').mockResolvedValue(
      session({
        status: 'expired',
        finishedAt: '2026-12-15T12:05:00.000Z',
        error: {
          code: 'login.expired',
          params: {},
          technical: 'login timed out',
          details: [],
          hints: [],
          output: '',
        },
      }),
    )
    renderWidget()

    expect(
      await screen.findByText('Время ожидания истекло'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Повторить' }),
    ).toBeInTheDocument()
  })
})
