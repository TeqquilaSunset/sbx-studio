// Тесты входа по билету (10.4.1): чтение #t=, удаление фрагмента, обмен

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  ticketFromHash,
  restoreSessionFromHash,
  restoreSessionOnce,
} from './session'
import type { SbxApi } from './client'

afterEach(() => {
  window.location.hash = ''
  vi.restoreAllMocks()
})

describe('ticketFromHash', () => {
  it('вынимает билет из фрагмента', () => {
    expect(ticketFromHash('#t=abc123')).toBe('abc123')
    expect(ticketFromHash('#t=abc123&extra=1')).toBe('abc123')
  })

  it('возвращает null без билета', () => {
    expect(ticketFromHash('')).toBeNull()
    expect(ticketFromHash('#operations')).toBeNull()
    expect(ticketFromHash('#t=')).toBeNull()
  })
})

describe('restoreSessionFromHash', () => {
  it('обменивает билет и удаляет фрагмент из адреса', async () => {
    window.location.hash = '#t=ticket-42'
    const exchange = vi.fn()
    const api = { exchangeTicket: exchange } as unknown as SbxApi

    await restoreSessionFromHash(api)

    expect(exchange).toHaveBeenCalledWith('ticket-42')
    expect(window.location.hash).toBe('')
    expect(window.location.pathname).toBe('/')
  })

  it('без билета обмен не вызывается', async () => {
    const exchange = vi.fn()
    const api = { exchangeTicket: exchange } as unknown as SbxApi

    await restoreSessionFromHash(api)

    expect(exchange).not.toHaveBeenCalled()
  })

  it('отказ обмена не бросает: проверка сессии покажет «Нет входа»', async () => {
    window.location.hash = '#t=bad'
    const exchange = vi.fn().mockRejectedValue(new Error('401'))
    const api = { exchangeTicket: exchange } as unknown as SbxApi

    // Успех обмена сигнализируется значением: true — обменян, false — отказ
    await expect(restoreSessionFromHash(api)).resolves.toBe(false)
    expect(window.location.hash).toBe('')
  })

  it('успешный обмен возвращает true', async () => {
    window.location.hash = '#t=ok'
    const exchange = vi.fn().mockResolvedValue(undefined)
    const api = { exchangeTicket: exchange } as unknown as SbxApi

    await expect(restoreSessionFromHash(api)).resolves.toBe(true)
  })
})

describe('restoreSessionOnce', () => {
  it('повторный вызов ждёт уже идущий обмен, а не теряет билет', async () => {
    window.location.hash = '#t=once'
    let finish: (() => void) | undefined
    const exchange = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const api = { exchangeTicket: exchange } as unknown as SbxApi

    const first = restoreSessionOnce(api)
    const second = restoreSessionOnce(api)
    expect(exchange).toHaveBeenCalledTimes(1)
    finish?.()

    await expect(Promise.all([first, second])).resolves.toEqual([true, true])
  })
})
