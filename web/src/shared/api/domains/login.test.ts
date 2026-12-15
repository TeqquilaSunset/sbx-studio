// Тесты домена входа: заглушка (VITE_API_MODE=mock) — сессия, транскрипт,
// события темы login, конфликт старта, ввод, размер и отмена.

import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../errors'
import type { LoginEventData } from '../contracts'
import { createMockLoginApi } from './login'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('createMockLoginApi', () => {
  it('проигрывает транскрипт, отдаёт ссылку и завершает вход успехом', async () => {
    vi.useFakeTimers()
    const events: LoginEventData[] = []
    const login = createMockLoginApi({
      emit: (data) => events.push(data),
      lineDelayMs: 10,
    })

    expect(await login.getLoginSession()).toBeNull()
    const started = await login.startLogin()
    expect(started.status).toBe('pending')

    await vi.advanceTimersByTimeAsync(200)
    const texts = events.filter((e) => e.text).map((e) => e.text)
    expect(texts.join('')).toContain('Your browser will now be opened to:')
    expect(texts.join('')).toContain(
      'https://login.docker.com/activate?user_code=XXXX-XXXX',
    )
    const current = await login.getLoginSession()
    expect(current?.status).toBe('authenticated')
    expect(current?.authUrl).toBe(
      'https://login.docker.com/activate?user_code=XXXX-XXXX',
    )
    expect((current?.tail ?? []).length).toBeGreaterThan(0)
    expect(events.at(-1)?.session.status).toBe('authenticated')
  })

  it('повторный старт при активной сессии — 409 login.already_running', async () => {
    const login = createMockLoginApi({ lineDelayMs: 60_000 })
    const first = await login.startLogin()
    await expect(login.startLogin()).rejects.toMatchObject({
      status: 409,
      body: { code: 'login.already_running', params: { id: first.id } },
    })
    await login.cancelLogin(first.id)
  })

  it('ввод, размер и отмена проверяют состояние сессии', async () => {
    const events: LoginEventData[] = []
    const login = createMockLoginApi({
      emit: (data) => events.push(data),
      lineDelayMs: 60_000,
    })
    const started = await login.startLogin()

    await login.sendLoginInput(started.id, 'who')
    await login.resizeLogin(started.id, 120, 40)
    await login.sendLoginInput(started.id, '\u0003')
    expect((await login.getLoginSession())?.status).toBe('cancelled')

    await expect(login.sendLoginInput(started.id, 'late')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.body.code === 'login.not_active',
    )
    await expect(login.sendLoginInput('login-absent', 'x')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'login.not_found',
    )
  })

  it('после отмены можно начать вход заново', async () => {
    const login = createMockLoginApi({ lineDelayMs: 60_000 })
    const first = await login.startLogin()
    const cancelled = await login.cancelLogin(first.id)
    expect(cancelled.status).toBe('cancelled')
    const second = await login.startLogin()
    expect(second.id).not.toBe(first.id)
    expect(second.status).toBe('pending')
    await login.cancelLogin(second.id)
  })
})
