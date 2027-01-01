// История посещений вкладки (FR-NAV-02, D-79, 10.83): кольцевой список
// записей истории (адрес + человекочитаемое название страницы) только в
// памяти вкладки — не в настройках ядра. Нужна для подсказок «Назад» и
// «Вперёд», ссылки возврата «Назад: …» и списка последних страниц.
// Записи нумеруются номером истории TanStack (`state.__TSR_index`): замена
// (вкладка, фильтр) правит текущую запись, переход добавляет и убирает
// «вперёд», возврат и переход по истории двигают указатель.

import { useSyncExternalStore } from 'react'

import type { NavItem } from './nav'
import { pageTitleFor, type SearchInput } from './breadcrumbs'
import { isTrailSuppressed } from './trail-state'

/** Действие истории: новое, замена, возврат, вперёд, переход по номеру */
export type TrailAction = 'push' | 'replace' | 'back' | 'forward' | 'go'

/** Адрес, который записывается в историю посещений */
export interface TrailLocationInput {
  /** Номер записи истории TanStack (state.__TSR_index) */
  index: number
  /** Ключ записи истории (меняется при replace) */
  key?: string
  /** Адрес с параметрами */
  href: string
  pathname: string
  /** Строка параметров с ведущим «?» (или пусто) */
  search?: string
}

/** Запись истории без вычисляемого названия */
export interface TrailRecord {
  index: number
  key: string
  href: string
  pathname: string
  search: string
}

/** Запись истории с человекочитаемым названием страницы */
export interface TrailEntry extends TrailRecord {
  title: string
}

/** Сколько последних записей держит кольцо */
export const MAX_TRAIL_RECORDS = 40
/** Сколько последних страниц показывает меню */
export const RECENT_PAGES_LIMIT = 12

let records: TrailRecord[] = []
let currentIndex = 0
let maxIndex = -1
let version = 0
const listeners = new Set<() => void>()

export interface NavigationSnapshot {
  version: number
  canGoBack: boolean
  canGoForward: boolean
  currentIndex: number
  current: TrailRecord | null
  /** Непосредственно предыдущая запись (куда ведёт «Назад») */
  previous: TrailRecord | null
  /** Предыдущая запись с другим адресом (для «Назад: …» на странице) */
  previousDifferent: TrailRecord | null
  /** Следующая запись (куда ведёт «Вперёд») */
  next: TrailRecord | null
  /** Последние страницы до текущей, новые сверху, без текущей */
  recent: readonly TrailRecord[]
}

let snapshot: NavigationSnapshot = {
  version: 0,
  canGoBack: false,
  canGoForward: false,
  currentIndex: 0,
  current: null,
  previous: null,
  previousDifferent: null,
  next: null,
  recent: [],
}

function sortRecords(list: TrailRecord[]): TrailRecord[] {
  return [...list].sort((left, right) => left.index - right.index)
}

function trimRing(list: TrailRecord[]): TrailRecord[] {
  return list.length > MAX_TRAIL_RECORDS
    ? list.slice(list.length - MAX_TRAIL_RECORDS)
    : list
}

function recompute(): void {
  const current = records.find((item) => item.index === currentIndex) ?? null
  const earlier = records
    .filter((item) => item.index < currentIndex)
    .sort((left, right) => right.index - left.index)
  const previous = earlier[0] ?? null
  const previousDifferent =
    earlier.find((item) => item.href !== current?.href) ?? null
  const later = records
    .filter((item) => item.index > currentIndex)
    .sort((left, right) => left.index - right.index)
  const next = later[0] ?? null
  version += 1
  snapshot = {
    version,
    canGoBack: currentIndex > 0,
    canGoForward: currentIndex < maxIndex,
    currentIndex,
    current,
    previous,
    previousDifferent,
    next,
    recent: earlier.slice(0, RECENT_PAGES_LIMIT),
  }
  for (const listener of [...listeners]) listener()
}

function notify(): void {
  recompute()
}

/** Записать адрес в историю посещений по действию истории */
export function record(
  location: TrailLocationInput,
  action: TrailAction,
): void {
  const next: TrailRecord = {
    index: location.index,
    key: location.key ?? '',
    href: location.href,
    pathname: location.pathname,
    search: location.search ?? '',
  }
  if (action === 'push') {
    // Новый переход после возврата убирает записи «вперёд»
    records = records.filter((item) => item.index < next.index)
    records.push(next)
    maxIndex = next.index
  } else if (action === 'replace') {
    const found = records.findIndex((item) => item.index === next.index)
    if (found >= 0) records[found] = next
    else records.push(next)
    if (next.index > maxIndex) maxIndex = next.index
  } else {
    // Возврат, вперёд и переход по номеру: запись уже есть в истории
    const found = records.findIndex((item) => item.index === next.index)
    if (found >= 0) records[found] = { ...records[found], ...next }
    else records.push(next)
    if (next.index > maxIndex) maxIndex = next.index
  }
  records = trimRing(sortRecords(records))
  currentIndex = next.index
  notify()
}

/** Сбросить историю посещений (новый маршрутизатор, тесты) */
export function resetHistoryTrail(): void {
  records = []
  currentIndex = 0
  maxIndex = -1
  recompute()
}

/** Человекочитаемое название страницы по адресу и параметрам */
export function titleFor(
  pathname: string,
  search?: SearchInput,
  items?: readonly NavItem[],
): string {
  return pageTitleFor(pathname, search, items, isTrailSuppressed(pathname))
}

/** Записи истории по возрастанию номера, с названием страницы */
export function entries(): TrailEntry[] {
  return records.map((item) => ({
    ...item,
    title: titleFor(item.pathname, item.search),
  }))
}

/** Последние страницы до текущей, новые сверху, без текущей */
export function recentEntries(limit = RECENT_PAGES_LIMIT): TrailEntry[] {
  return snapshot.recent.slice(0, limit).map((item) => ({
    ...item,
    title: titleFor(item.pathname, item.search),
  }))
}

/** Текущее состояние истории для компонентов */
export function getNavigationSnapshot(): NavigationSnapshot {
  return snapshot
}

export function subscribeNavigation(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useNavigationHistory(): NavigationSnapshot {
  return useSyncExternalStore(
    subscribeNavigation,
    getNavigationSnapshot,
    getNavigationSnapshot,
  )
}
