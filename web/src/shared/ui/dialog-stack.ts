// Стек открытых модальных окон (FR-NAV-04, D-79, 10.83): «Назад» сначала
// закрывает верхнее окно и остаётся на экране. Каждое модальное окно
// регистрирует функцию закрытия на время открытия; порядок регистрации —
// порядок открытия, верхнее — последнее открытое.

import { useSyncExternalStore } from 'react'

interface StackEntry {
  id: number
  close: () => void
}

let nextId = 1
const stack: StackEntry[] = []
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of [...listeners]) listener()
}

/** Зарегистрировать открытое модальное окно; вернуть функцию снятия */
export function registerDialog(close: () => void): () => void {
  const entry: StackEntry = { id: nextId, close }
  nextId += 1
  stack.push(entry)
  notify()
  return () => {
    const index = stack.findIndex((item) => item.id === entry.id)
    if (index >= 0) {
      stack.splice(index, 1)
      notify()
    }
  }
}

/** Закрыть верхнее открытое окно; false — открытых окон нет */
export function closeTopDialog(): boolean {
  const top = stack[stack.length - 1]
  if (top === undefined) return false
  top.close()
  return true
}

export function hasOpenDialog(): boolean {
  return stack.length > 0
}

export function dialogStackDepth(): number {
  return stack.length
}

export function subscribeDialogStack(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Число открытых модальных окон (для доступности кнопки «Назад») */
export function useDialogStackDepth(): number {
  return useSyncExternalStore(
    subscribeDialogStack,
    () => stack.length,
    () => 0,
  )
}

/** Сброс стека (тесты) */
export function resetDialogStack(): void {
  stack.length = 0
  notify()
}
