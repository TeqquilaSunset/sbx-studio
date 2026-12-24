// Реестр состояний экранных форм для каркаса (T-3.12.18/20): точка у пункта
// меню и пометка в заголовке читают его, формы пишут; уход несохранённой
// формы (clearFormState) — событие для уведомления. Файл без компонентов —
// react-refresh перестраивает компоненты отдельно.

import { useSyncExternalStore } from 'react'

export interface FormState {
  /** Есть несохранённые изменения */
  dirty: boolean
  /** Идёт сохранение */
  saving: boolean
}

const listeners = new Set<() => void>()
const dirtyLeftListeners = new Set<(formKey: string) => void>()

/** Карта заменяется новой при каждом изменении — снимок для useSyncExternalStore */
let states: ReadonlyMap<string, FormState> = new Map()

function notify(): void {
  for (const listener of [...listeners]) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function setFormState(formKey: string, state: FormState): void {
  const previous = states.get(formKey)
  if (
    previous !== undefined &&
    previous.dirty === state.dirty &&
    previous.saving === state.saving
  ) {
    return
  }
  const next = new Map(states)
  next.set(formKey, { dirty: state.dirty, saving: state.saving })
  states = next
  notify()
}

export function clearFormState(formKey: string): void {
  const previous = states.get(formKey)
  if (previous === undefined) return
  const next = new Map(states)
  next.delete(formKey)
  states = next
  notify()
  if (previous.dirty) {
    for (const listener of [...dirtyLeftListeners]) listener(formKey)
  }
}

/** Подписка на размонтирование формы с несохранёнными изменениями (T-3.12.20) */
export function subscribeDirtyLeft(
  listener: (formKey: string) => void,
): () => void {
  dirtyLeftListeners.add(listener)
  return () => {
    dirtyLeftListeners.delete(listener)
  }
}

export function getFormStates(): ReadonlyMap<string, FormState> {
  return states
}

export function useFormStates(): ReadonlyMap<string, FormState> {
  return useSyncExternalStore(subscribe, getFormStates, getFormStates)
}

function anyDirty(): boolean {
  for (const state of states.values()) {
    if (state.dirty) return true
  }
  return false
}

export function useAnyDirtyForm(): boolean {
  return useSyncExternalStore(subscribe, anyDirty, anyDirty)
}
