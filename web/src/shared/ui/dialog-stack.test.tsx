// Тесты стека модальных окон (FR-NAV-04, T-3.14.24): «Назад» сначала
// закрывает верхнее окно; окна закрываются в обратном порядке открытия.

import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'

import { Dialog } from './dialog'
import {
  closeTopDialog,
  dialogStackDepth,
  hasOpenDialog,
  registerDialog,
  resetDialogStack,
} from './dialog-stack'

afterEach(() => {
  resetDialogStack()
})

describe('dialog-stack (T-3.14.24)', () => {
  it('закрывает верхнее окно первым, затем нижнее; пустой стек — false', () => {
    const first = vi.fn()
    const second = vi.fn()
    const removeFirst = registerDialog(first)
    const removeSecond = registerDialog(second)
    expect(dialogStackDepth()).toBe(2)
    expect(hasOpenDialog()).toBe(true)

    expect(closeTopDialog()).toBe(true)
    expect(second).toHaveBeenCalledTimes(1)
    expect(first).not.toHaveBeenCalled()
    // Закрытое окно снимается со стека при размонтировании/смене open
    removeSecond()

    expect(closeTopDialog()).toBe(true)
    expect(first).toHaveBeenCalledTimes(1)
    removeFirst()
    expect(closeTopDialog()).toBe(false)

    expect(dialogStackDepth()).toBe(0)
  })

  it('снятие окна из середины не трогает верхнее', () => {
    const first = vi.fn()
    const second = vi.fn()
    const removeFirst = registerDialog(first)
    const removeSecond = registerDialog(second)
    removeFirst()
    expect(closeTopDialog()).toBe(true)
    expect(second).toHaveBeenCalledTimes(1)
    removeSecond()
    expect(dialogStackDepth()).toBe(0)
  })

  it('Dialog компонент регистрируется на время открытия и закрывается «Назад»', () => {
    const onClose = vi.fn()
    render(
      <Dialog open onClose={onClose} title="Тестовое окно">
        Содержимое
      </Dialog>,
    )
    expect(screen.getByRole('dialog', { name: 'Тестовое окно' })).toBeVisible()
    expect(dialogStackDepth()).toBe(1)

    act(() => {
      closeTopDialog()
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
