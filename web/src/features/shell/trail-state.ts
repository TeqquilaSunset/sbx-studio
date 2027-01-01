// Подавление хвоста пути в верхней строке, пока показано состояние «не
// найдено»: имя несуществующего объекта в хлебной крошке не показывается
// (T-3.13.106). Файл без компонентов — react-refresh перестраивает
// компоненты отдельно.

import { useSyncExternalStore } from 'react'

const listeners = new Set<() => void>()
const suppressed = new Map<string, number>()

function notify(): void {
  for (const listener of [...listeners]) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Показать (true) или скрыть (false) хвост пути для адреса */
export function setTrailSuppressed(path: string, value: boolean): void {
  const count = suppressed.get(path) ?? 0
  if (value) {
    suppressed.set(path, count + 1)
  } else if (count <= 1) {
    if (!suppressed.delete(path)) return
  } else {
    suppressed.set(path, count - 1)
  }
  notify()
}

/** true — имя объекта для адреса сейчас скрыто (без подписки) */
export function isTrailSuppressed(path: string): boolean {
  return suppressed.has(path)
}

/** true — хвост пути для адреса сейчас скрыт */
export function useTrailSuppressed(path: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => suppressed.has(path),
    () => false,
  )
}
