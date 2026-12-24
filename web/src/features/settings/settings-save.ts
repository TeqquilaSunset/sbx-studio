// Реестр сохранений разделов настроек (T-3.12.40): разделы с явным
// сохранением регистрируют правки и действие, страница показывает общую
// кнопку «Сохранить». Контекст и хуки — без компонентов (react-refresh);
// провайдер — в settings-save-context.tsx.

import {
  createContext,
  useContext,
  useEffect,
  useSyncExternalStore,
} from 'react'

export interface SettingsSaveRegistration {
  /** В разделе есть несохранённые правки */
  dirty: boolean
  /** Сохранить раздел; ошибки раздел показывает сам (SaveErrorCard) */
  save: () => Promise<unknown>
}

interface SaveStore {
  entries: Map<string, SettingsSaveRegistration>
  version: number
  listeners: Set<() => void>
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => number
  put: (key: string, registration: SettingsSaveRegistration) => void
  remove: (key: string) => void
}

export function createSaveStore(): SaveStore {
  const store: SaveStore = {
    entries: new Map(),
    version: 0,
    listeners: new Set(),
    subscribe(listener) {
      store.listeners.add(listener)
      return () => {
        store.listeners.delete(listener)
      }
    },
    getSnapshot() {
      return store.version
    },
    put(key, registration) {
      const previous = store.entries.get(key)
      store.entries.set(key, registration)
      // Уведомление нужно только при смене признака правок: saveAll читает
      // свежие замыкания save из карты в момент вызова
      if (previous === undefined) {
        if (registration.dirty) bump(store)
        return
      }
      if (previous.dirty !== registration.dirty) bump(store)
    },
    remove(key) {
      const previous = store.entries.get(key)
      if (previous === undefined) return
      store.entries.delete(key)
      if (previous.dirty) bump(store)
    },
  }
  return store
}

function bump(store: SaveStore): void {
  store.version += 1
  for (const listener of [...store.listeners]) listener()
}

export interface SettingsSaveContextValue {
  store: SaveStore
  saving: boolean
  saveAll: () => Promise<void>
}

export const SettingsSaveContext =
  createContext<SettingsSaveContextValue | null>(null)

export function useSaveContext(hook: string): SettingsSaveContextValue {
  const value = useContext(SettingsSaveContext)
  if (!value) {
    throw new Error(`${hook} используется вне SettingsSaveProvider`)
  }
  return value
}

/** Раздел регистрируется на всё время монтирования */
export function useRegisterSettingsSave(
  key: string,
  registration: SettingsSaveRegistration,
): void {
  const { store } = useSaveContext('useRegisterSettingsSave')

  // Запись обновляется после каждого рендера: save должен видеть свежий
  // черновик раздела, а уведомление уходит только при смене dirty
  useEffect(() => {
    store.put(key, registration)
  })

  useEffect(() => {
    return () => {
      store.remove(key)
    }
  }, [store, key])
}

/** Сводка по зарегистрированным разделам и общее сохранение */
export function useSettingsSaves(): {
  dirty: boolean
  saving: boolean
  saveAll: () => Promise<void>
} {
  const { store, saving, saveAll } = useSaveContext('useSettingsSaves')
  useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  let dirty = false
  for (const entry of store.entries.values()) {
    if (entry.dirty) {
      dirty = true
      break
    }
  }
  return { dirty, saving, saveAll }
}
