// Тесты реестра состояний экранных форм (T-3.12.18/20): карта заменяется при
// изменении, остаётся той же без изменений, хуки обновляются на запись и очистку.

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import {
  clearFormState,
  getFormStates,
  setFormState,
  useAnyDirtyForm,
  useFormStates,
} from './form-state'

beforeEach(() => {
  for (const key of [...getFormStates().keys()]) {
    clearFormState(key)
  }
})

describe('form-state', () => {
  it('setFormState хранит состояние и заменяет карту только при изменении', () => {
    const empty = getFormStates()
    setFormState('image-new', { dirty: true, saving: false })
    expect(getFormStates().get('image-new')).toEqual({
      dirty: true,
      saving: false,
    })
    expect(getFormStates()).not.toBe(empty)

    const current = getFormStates()
    setFormState('image-new', { dirty: true, saving: false })
    expect(getFormStates()).toBe(current)
    expect(current.get('image-new')).toEqual({ dirty: true, saving: false })

    setFormState('image-new', { dirty: true, saving: true })
    expect(getFormStates()).not.toBe(current)
    expect(getFormStates().get('image-new')).toEqual({
      dirty: true,
      saving: true,
    })

    const saved = getFormStates()
    clearFormState('image-new')
    expect(getFormStates()).not.toBe(saved)
    expect(getFormStates().has('image-new')).toBe(false)
    const cleared = getFormStates()
    clearFormState('image-new')
    expect(getFormStates()).toBe(cleared)
  })

  it('useFormStates обновляется при изменении и очистке', () => {
    const { result } = renderHook(() => useFormStates())
    expect(result.current.size).toBe(0)
    act(() => {
      setFormState('image-new', { dirty: true, saving: false })
    })
    expect(result.current.get('image-new')).toEqual({
      dirty: true,
      saving: false,
    })
    act(() => {
      clearFormState('image-new')
    })
    expect(result.current.has('image-new')).toBe(false)
  })

  it('useAnyDirtyForm — true, пока есть хотя бы одна несохранённая форма', () => {
    const { result } = renderHook(() => useAnyDirtyForm())
    expect(result.current).toBe(false)
    act(() => {
      setFormState('image-new', { dirty: true, saving: false })
    })
    expect(result.current).toBe(true)
    act(() => {
      setFormState('image-new', { dirty: false, saving: true })
    })
    expect(result.current).toBe(false)
    act(() => {
      setFormState('image-new', { dirty: true, saving: false })
      setFormState('profile', { dirty: true, saving: false })
    })
    act(() => {
      clearFormState('image-new')
    })
    expect(result.current).toBe(true)
    act(() => {
      clearFormState('profile')
    })
    expect(result.current).toBe(false)
  })
})
