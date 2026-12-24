// Черновики экранных форм (T-3.12.18/20): sessionStorage вкладки и запасная
// карта в памяти; подписчики уведомляются событием sbx-draft-change на window.
// useDraftKeys отдаёт ключи черновиков области для useSyncExternalStore.

import { useSyncExternalStore } from 'react'

const DRAFT_PREFIX = 'sbx.draft.'
const CHANGE_EVENT = 'sbx-draft-change'

/** Доступен ли sessionStorage; проверяется один раз при первом обращении */
let storageAvailable: boolean | null = null
/** Запасное хранилище, когда sessionStorage недоступно или запись не удалась */
const memory = new Map<string, string>()
/** Версия хранилища растёт после каждого изменения — ключ кеша снимков */
let version = 0
/** Снимки useDraftKeys по области, пока версия хранилища не изменилась */
const keySnapshots = new Map<string, { version: number; keys: string[] }>()
/** Слушатели, когда window нет (иной среды, кроме браузера) */
const fallbackListeners = new Set<() => void>()

const EMPTY_KEYS: string[] = []

export function draftStorageKey(scope: string, key: string): string {
  return `${DRAFT_PREFIX}${scope}::${key}`
}

function sessionStorageOrNull(): Storage | null {
  if (storageAvailable === false) return null
  if (storageAvailable === null) {
    try {
      storageAvailable =
        typeof window !== 'undefined' && window.sessionStorage !== undefined
    } catch {
      storageAvailable = false
    }
  }
  if (!storageAvailable) return null
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

function rawGet(storageKey: string): string | null {
  const inMemory = memory.get(storageKey)
  if (inMemory !== undefined) return inMemory
  const storage = sessionStorageOrNull()
  if (!storage) return null
  try {
    return storage.getItem(storageKey)
  } catch {
    return null
  }
}

function rawSet(storageKey: string, raw: string): void {
  const storage = sessionStorageOrNull()
  if (storage) {
    try {
      storage.setItem(storageKey, raw)
      memory.delete(storageKey)
      return
    } catch {
      // запрет записи или переполнение — значение остаётся в памяти
    }
  }
  memory.set(storageKey, raw)
}

/** Удаляет значение отовсюду; true — если запись была */
function rawRemove(storageKey: string): boolean {
  let existed = memory.delete(storageKey)
  const storage = sessionStorageOrNull()
  if (storage) {
    try {
      if (storage.getItem(storageKey) !== null) existed = true
      storage.removeItem(storageKey)
    } catch {
      // при ошибке доступа остаётся только удаление из памяти
    }
  }
  return existed
}

function notify(): void {
  version += 1
  keySnapshots.clear()
  if (
    typeof window !== 'undefined' &&
    typeof window.dispatchEvent === 'function'
  ) {
    window.dispatchEvent(new Event(CHANGE_EVENT))
  } else {
    for (const listener of [...fallbackListeners]) listener()
  }
}

export function readDraft<T>(scope: string, key: string): T | null {
  const storageKey = draftStorageKey(scope, key)
  const raw = rawGet(storageKey)
  if (raw === null) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed)
    ) {
      rawRemove(storageKey)
      return null
    }
    return parsed as T
  } catch {
    rawRemove(storageKey)
    return null
  }
}

export function writeDraft(scope: string, key: string, value: unknown): void {
  const storageKey = draftStorageKey(scope, key)
  rawSet(storageKey, JSON.stringify(value) ?? 'null')
  notify()
}

export function removeDraft(scope: string, key: string): void {
  if (rawRemove(draftStorageKey(scope, key))) {
    notify()
  }
}

export function listDraftKeys(scope: string): string[] {
  const prefix = `${DRAFT_PREFIX}${scope}::`
  const keys = new Set<string>()
  for (const storageKey of memory.keys()) {
    if (storageKey.startsWith(prefix)) {
      keys.add(storageKey.slice(prefix.length))
    }
  }
  const storage = sessionStorageOrNull()
  if (storage) {
    try {
      for (let index = 0; index < storage.length; index += 1) {
        const storageKey = storage.key(index)
        if (storageKey !== null && storageKey.startsWith(prefix)) {
          keys.add(storageKey.slice(prefix.length))
        }
      }
    } catch {
      // при ошибке доступа остаются ключи из памяти
    }
  }
  return [...keys].sort()
}

export function hasDraft(scope: string, key: string): boolean {
  return rawGet(draftStorageKey(scope, key)) !== null
}

export function subscribeDrafts(listener: () => void): () => void {
  if (
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function'
  ) {
    const handler = () => listener()
    window.addEventListener(CHANGE_EVENT, handler)
    return () => {
      window.removeEventListener(CHANGE_EVENT, handler)
    }
  }
  fallbackListeners.add(listener)
  return () => {
    fallbackListeners.delete(listener)
  }
}

function snapshotFor(scope: string): string[] {
  const cached = keySnapshots.get(scope)
  if (cached !== undefined && cached.version === version) {
    return cached.keys
  }
  const keys = listDraftKeys(scope)
  keySnapshots.set(scope, { version, keys })
  return keys
}

function noopSubscribe(): () => void {
  return () => {}
}

export function useDraftKeys(scope: string): string[] {
  const getSnapshot = () => (scope === '' ? EMPTY_KEYS : snapshotFor(scope))
  return useSyncExternalStore(
    scope === '' ? noopSubscribe : subscribeDrafts,
    getSnapshot,
    getSnapshot,
  )
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortValue(item))
  }
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(source).sort()) {
      sorted[key] = sortValue(source[key])
    }
    return sorted
  }
  return value
}

/** Устойчивая сериализация: ключи объектов отсортированы рекурсивно */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortValue(value))
}

/** Сброс кеша и содержимого памяти для тестов */
export function __resetDraftStorageForTests(): void {
  storageAvailable = null
  memory.clear()
  keySnapshots.clear()
  version = 0
  fallbackListeners.clear()
}
