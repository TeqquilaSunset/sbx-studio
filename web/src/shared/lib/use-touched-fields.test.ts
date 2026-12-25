// Ошибки поля — после ввода в него или после попытки отправки (T-3.12.34)

import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { useTouchedFields } from './use-touched-fields'

describe('useTouchedFields', () => {
  it('на только что открытой форме ошибку не показывает', () => {
    const { result } = renderHook(() => useTouchedFields())
    expect(result.current.showError('title')).toBe(false)
  })

  it('после касания поля — показывает только у него', () => {
    const { result } = renderHook(() => useTouchedFields())
    act(() => result.current.touch('title'))
    expect(result.current.showError('title')).toBe(true)
    expect(result.current.showError('image')).toBe(false)
  })

  it('после попытки отправки — у всех полей', () => {
    const { result } = renderHook(() => useTouchedFields())
    act(() => result.current.markSubmitted())
    expect(result.current.showError('title')).toBe(true)
    expect(result.current.showError('image')).toBe(true)
  })

  it('сброс возвращает исходное состояние', () => {
    const { result } = renderHook(() => useTouchedFields())
    act(() => {
      result.current.touch('title')
      result.current.markSubmitted()
    })
    act(() => result.current.reset())
    expect(result.current.showError('title')).toBe(false)
    expect(result.current.showError('image')).toBe(false)
  })

  it('повторное касание того же поля не меняет состояние', () => {
    const { result } = renderHook(() => useTouchedFields())
    const first = result.current
    act(() => result.current.touch('title'))
    const afterFirst = result.current.showError
    act(() => result.current.touch('title'))
    expect(result.current.showError).toBe(afterFirst)
    expect(first.showError('title')).toBe(false)
  })
})
