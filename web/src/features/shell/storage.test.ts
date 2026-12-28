// Тесты безопасного локального хранения каркаса: при запрете хранения
// чтение отдаёт null, запись не бросает (T-3.13.106).

import { afterEach, describe, expect, it, vi } from 'vitest'

import { readStorage, writeStorage } from './storage'

afterEach(() => {
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('storage', () => {
  it('читает и пишет при доступном хранилище', () => {
    writeStorage('sbx.test', 'value')
    expect(readStorage('sbx.test')).toBe('value')
  })

  it('при запрете чтения возвращает null', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage denied')
    })
    expect(readStorage('sbx.test')).toBeNull()
  })

  it('при запрете записи не бросает', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage denied')
    })
    expect(() => writeStorage('sbx.test', 'value')).not.toThrow()
  })
})
