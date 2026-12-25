// Тесты хранилища черновиков (T-3.12.18/20): sessionStorage вкладки,
// запасная память при недоступном хранилище, уведомления подписчиков,
// ключи области и устойчивая сериализация.

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  __resetDraftStorageForTests,
  draftStorageKey,
  hasDraft,
  listDraftKeys,
  readDraft,
  removeDraft,
  stableStringify,
  subscribeDrafts,
  useDraftKeys,
  writeDraft,
} from './draft-store'

beforeEach(() => {
  __resetDraftStorageForTests()
  window.sessionStorage.clear()
})

describe('draft-store', () => {
  it('записанный черновик читается обратно, удалённый — null', () => {
    expect(draftStorageKey('lib-a', 'form:new')).toBe(
      'sbx.draft.lib-a::form:new',
    )
    expect(hasDraft('lib-a', 'form:new')).toBe(false)
    writeDraft('lib-a', 'form:new', { title: 'Демо', count: 2 })
    expect(hasDraft('lib-a', 'form:new')).toBe(true)
    expect(
      window.sessionStorage.getItem('sbx.draft.lib-a::form:new'),
    ).not.toBeNull()
    expect(readDraft('lib-a', 'form:new')).toEqual({ title: 'Демо', count: 2 })
    removeDraft('lib-a', 'form:new')
    expect(hasDraft('lib-a', 'form:new')).toBe(false)
    expect(readDraft('lib-a', 'form:new')).toBeNull()
  })

  it('listDraftKeys возвращает ключи только своей области по алфавиту', () => {
    writeDraft('alpha', 'b', {})
    writeDraft('alpha', 'a', {})
    writeDraft('beta', 'c', {})
    writeDraft('alpha-other', 'z', {})
    expect(listDraftKeys('alpha')).toEqual(['a', 'b'])
    expect(listDraftKeys('beta')).toEqual(['c'])
    expect(listDraftKeys('gamma')).toEqual([])
  })

  it('испорченная запись: readDraft даёт null и удаляет запись', () => {
    const storageKey = draftStorageKey('lib-a', 'form:new')
    window.sessionStorage.setItem(storageKey, '{не json')
    expect(readDraft('lib-a', 'form:new')).toBeNull()
    expect(window.sessionStorage.getItem(storageKey)).toBeNull()

    window.sessionStorage.setItem(storageKey, '42')
    expect(readDraft('lib-a', 'form:new')).toBeNull()
    expect(window.sessionStorage.getItem(storageKey)).toBeNull()
  })

  it('подписчик получает уведомление на запись и удаление, после отписки — нет', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeDrafts(listener)
    writeDraft('lib-a', 'form:new', { title: 'А' })
    expect(listener).toHaveBeenCalledTimes(1)
    removeDraft('lib-a', 'form:new')
    expect(listener).toHaveBeenCalledTimes(2)
    unsubscribe()
    writeDraft('lib-a', 'form:new', { title: 'Б' })
    removeDraft('lib-a', 'form:new')
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('недоступный sessionStorage: запись и чтение работают через память', () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'sessionStorage')
    try {
      Object.defineProperty(window, 'sessionStorage', {
        configurable: true,
        get() {
          throw new Error('доступ запрещён')
        },
      })
      __resetDraftStorageForTests()
      writeDraft('lib-a', 'form:new', { title: 'В памяти' })
      expect(readDraft('lib-a', 'form:new')).toEqual({ title: 'В памяти' })
      expect(listDraftKeys('lib-a')).toEqual(['form:new'])
      expect(hasDraft('lib-a', 'form:new')).toBe(true)
      removeDraft('lib-a', 'form:new')
      expect(readDraft('lib-a', 'form:new')).toBeNull()
      expect(listDraftKeys('lib-a')).toEqual([])
    } finally {
      if (descriptor) {
        Object.defineProperty(window, 'sessionStorage', descriptor)
      } else {
        delete (window as unknown as { sessionStorage?: Storage })
          .sessionStorage
      }
      __resetDraftStorageForTests()
    }
  })

  it('stableStringify не зависит от порядка ключей, в том числе вложенных', () => {
    const first = stableStringify({
      b: 2,
      a: { d: 4, c: [{ z: 1, y: 2 }] },
    })
    const second = stableStringify({
      a: { c: [{ y: 2, z: 1 }], d: 4 },
      b: 2,
    })
    expect(first).toBe(second)
    expect(stableStringify({ a: 1 })).not.toBe(stableStringify({ a: 2 }))
  })
})

describe('useDraftKeys', () => {
  it('пустая область — [], черновики не читаются', () => {
    writeDraft('lib-a', 'form:new', { title: 'А' })
    const { result } = renderHook(() => useDraftKeys(''))
    expect(result.current).toEqual([])
  })

  it('обновляет список при записи и удалении, массив стабилен без изменений', () => {
    const { result, rerender, unmount } = renderHook(
      ({ scope }: { scope: string }) => useDraftKeys(scope),
      { initialProps: { scope: 'lib-a' } },
    )
    expect(result.current).toEqual([])
    act(() => {
      writeDraft('lib-a', 'form:new', { title: 'А' })
    })
    expect(result.current).toEqual(['form:new'])
    const first = result.current
    rerender({ scope: 'lib-a' })
    expect(result.current).toBe(first)
    act(() => {
      removeDraft('lib-a', 'form:new')
    })
    expect(result.current).toEqual([])
    unmount()
  })
})
