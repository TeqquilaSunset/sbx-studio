// Тесты хука сессии входа (FR-ONB-04): начальное состояние, старт, вывод по
// событиям темы login, ввод, размер, отмена и ошибки API.

import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError, LoginEventBus, api } from '@/shared/api'
import type { EventBridge } from '@/shared/api'
import { BridgeContext } from '@/shared/api/bridge-context'
import type { LoginSessionInfo } from '@/shared/api/contracts'

import { useLoginSession } from './use-login-session'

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

function setup() {
  const loginBus = new LoginEventBus()
  const bridge = { loginBus } as unknown as EventBridge
  const wrapper = ({ children }: { children: ReactNode }) => (
    <BridgeContext.Provider value={bridge}>{children}</BridgeContext.Provider>
  )
  return { loginBus, wrapper }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useLoginSession', () => {
  it('загружает последнюю сессию и восстанавливает хвост вывода', async () => {
    vi.spyOn(api, 'getLoginSession').mockResolvedValue(
      session({ tail: ['old line', 'next line'] }),
    )
    const { wrapper } = setup()

    const { result } = renderHook(() => useLoginSession(), { wrapper })
    expect(result.current.loading).toBe(true)

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.session?.id).toBe('login-1')
    expect(result.current.output).toBe('old line\nnext line')
    expect(result.current.lines).toEqual(['old line', 'next line'])
  })

  it('старт создаёт сессию, события дописывают вывод и меняют статус', async () => {
    vi.spyOn(api, 'getLoginSession').mockResolvedValue(null)
    const start = vi.spyOn(api, 'startLogin').mockResolvedValue(session())
    const { loginBus, wrapper } = setup()

    const { result } = renderHook(() => useLoginSession(), { wrapper })
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.session).toBeNull()

    await act(async () => {
      await result.current.start()
    })
    expect(start).toHaveBeenCalledTimes(1)
    expect(result.current.session?.status).toBe('pending')
    expect(result.current.action).toBe('idle')

    act(() => {
      loginBus.publish({
        session: session({ authUrl: AUTH_URL }),
        text: '  line one\r\n  line two\r\n',
      })
    })
    expect(result.current.session?.authUrl).toBe(AUTH_URL)
    expect(result.current.lines).toEqual(['  line one', '  line two'])

    const finished = session({
      status: 'authenticated',
      authUrl: AUTH_URL,
      finishedAt: '2026-12-15T12:00:03.000Z',
    })
    act(() => {
      loginBus.publish({ session: finished })
    })
    expect(result.current.session?.status).toBe('authenticated')
    expect(result.current.lines).toEqual(['  line one', '  line two'])
  })

  it('ввод, Ctrl+C, размер и отмена уходят в API сессии', async () => {
    vi.spyOn(api, 'getLoginSession').mockResolvedValue(session())
    const input = vi.spyOn(api, 'sendLoginInput').mockResolvedValue(undefined)
    const resize = vi.spyOn(api, 'resizeLogin').mockResolvedValue(undefined)
    const cancel = vi.spyOn(api, 'cancelLogin').mockResolvedValue(
      session({
        status: 'cancelled',
        finishedAt: '2026-12-15T12:00:04.000Z',
      }),
    )
    const { wrapper } = setup()

    const { result } = renderHook(() => useLoginSession(), { wrapper })
    await waitFor(() => expect(result.current.session?.status).toBe('pending'))

    await act(async () => {
      await result.current.sendInput('who')
      await result.current.sendInput('\u0003')
      await result.current.resize(120, 40)
    })
    expect(input).toHaveBeenNthCalledWith(1, 'login-1', 'who')
    expect(input).toHaveBeenNthCalledWith(2, 'login-1', '\u0003')
    expect(resize).toHaveBeenCalledWith('login-1', 120, 40)

    await act(async () => {
      await result.current.cancel()
    })
    expect(cancel).toHaveBeenCalledWith('login-1')
    expect(result.current.session?.status).toBe('cancelled')
    expect(result.current.error).toBeNull()

    // После отмены ввод не уходит в завершённую сессию.
    await act(async () => {
      await result.current.sendInput('late')
    })
    expect(input).toHaveBeenCalledTimes(2)
  })

  it('повторный старт при активной сессии: код ошибки и показ текущей сессии', async () => {
    const active = session({ id: 'login-active', tail: ['running'] })
    vi.spyOn(api, 'getLoginSession')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(active)
    vi.spyOn(api, 'startLogin').mockRejectedValue(
      new ApiError(409, {
        code: 'login.already_running',
        params: { id: active.id },
        technical: 'a login session is already active',
        details: [],
        hints: [],
        output: '',
      }),
    )
    const { wrapper } = setup()

    const { result } = renderHook(() => useLoginSession(), { wrapper })
    await waitFor(() => expect(result.current.loading).toBe(false))

    await act(async () => {
      await result.current.start()
    })
    expect(result.current.error?.code).toBe('login.already_running')
    expect(result.current.session?.id).toBe('login-active')
    expect(result.current.lines).toEqual(['running'])
  })

  it('ошибка загрузки начального состояния попадает в error', async () => {
    vi.spyOn(api, 'getLoginSession').mockRejectedValue(
      new ApiError(500, {
        code: 'internal.error',
        params: {},
        technical: 'boom',
        details: [],
        hints: [],
        output: '',
      }),
    )
    const { wrapper } = setup()

    const { result } = renderHook(() => useLoginSession(), { wrapper })
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.error?.code).toBe('internal.error')
  })
})
