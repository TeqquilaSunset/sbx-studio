// Слежение за историей маршрутизатора (FR-NAV-03/04, D-79, 10.83): пишет
// записи в историю посещений (history-trail), запоминает положение прокрутки
// области содержания на уходящей записи истории и восстанавливает его
// только при переходе «Назад»/«Вперёд» (popstate, GO), а при новом переходе
// и замене сбрасывает содержание наверх, как раньше.
//
// Подключается в createAppRouter; действия «Назад»/«Вперёд» общие для кнопок
// верхней строки и события из оболочки приложения (T-3.14.23).

import type { HistoryLocation, RouterHistory } from '@tanstack/react-router'

import { closeTopDialog } from '@/shared/ui/dialog-stack'

import {
  getNavigationSnapshot,
  record,
  resetHistoryTrail,
  type TrailAction,
} from './history-trail'

interface RenderedEvent {
  toLocation: {
    hash?: string
    pathname?: string
  }
}

interface TrackableRouter {
  history: RouterHistory
  subscribe: (
    eventType: 'onRendered',
    fn: (event: RenderedEvent) => void,
  ) => () => void
}

type PendingScroll = { kind: 'restore'; top: number } | { kind: 'reset' }

let detach: (() => void) | null = null
let pending: PendingScroll | null = null
let lastLocation: RouterHistory['location'] | null = null
const scrollByIndex = new Map<number, number>()

function actionKind(type: string): TrailAction {
  switch (type) {
    case 'PUSH':
      return 'push'
    case 'REPLACE':
      return 'replace'
    case 'BACK':
      return 'back'
    case 'FORWARD':
      return 'forward'
    default:
      return 'go'
  }
}

function locationState(location: HistoryLocation): Record<string, unknown> {
  return (location.state ?? {}) as unknown as Record<string, unknown>
}

function locationIndex(location: HistoryLocation): number {
  const raw = locationState(location).__TSR_index
  return typeof raw === 'number' ? raw : 0
}

function locationKey(location: HistoryLocation): string {
  const state = locationState(location)
  const key = state.key ?? state.__TSR_key
  return typeof key === 'string' ? key : ''
}

/** Подключить слежение к маршрутизатору (новый экземпляр заменяет старое) */
export function attachNavigationTracker(router: TrackableRouter): () => void {
  detach?.()
  pending = null
  scrollByIndex.clear()
  resetHistoryTrail()

  const initial = router.history.location
  lastLocation = initial
  record(
    {
      index: locationIndex(initial),
      key: locationKey(initial),
      href: initial.href,
      pathname: initial.pathname,
      search: initial.search,
    },
    'replace',
  )

  const unsubscribeHistory = router.history.subscribe(
    ({ location, action }) => {
      const previous = lastLocation
      const main = document.getElementById('sbx-main')
      const nextIndex = locationIndex(location)
      const type = actionKind(action.type)

      if (previous !== null && main !== null) {
        scrollByIndex.set(locationIndex(previous), main.scrollTop)
      }
      record(
        {
          index: nextIndex,
          key: locationKey(location),
          href: location.href,
          pathname: location.pathname,
          search: location.search,
        },
        type,
      )

      if (type === 'back' || type === 'forward' || type === 'go') {
        pending = { kind: 'restore', top: scrollByIndex.get(nextIndex) ?? 0 }
      } else {
        if (type === 'push') {
          // Новый переход после возврата убирает записи «вперёд»
          for (const index of [...scrollByIndex.keys()]) {
            if (index > nextIndex) scrollByIndex.delete(index)
          }
        }
        pending = { kind: 'reset' }
      }
      lastLocation = location
    },
  )

  const unsubscribeRendered = router.subscribe('onRendered', (event) => {
    if (pending === null) return
    const action = pending
    pending = null
    const main = document.getElementById('sbx-main')
    if (main === null) return
    if (action.kind === 'reset') {
      // Якорь прокручивает к себе сам (см. прокрутку якорей в каркасе)
      if ((event.toLocation.hash ?? '') === '') main.scrollTop = 0
      return
    }
    main.scrollTop = action.top
  })

  detach = () => {
    unsubscribeHistory()
    unsubscribeRendered()
  }
  return detach
}

/** «Назад»: при открытом диалоге закрывает верхнее окно, иначе — по истории */
export function navigateBack(history: RouterHistory): void {
  if (closeTopDialog()) return
  if (getNavigationSnapshot().canGoBack) history.back()
}

/** «Вперёд»: по истории, если впереди есть запись */
export function navigateForward(history: RouterHistory): void {
  if (getNavigationSnapshot().canGoForward) history.forward()
}
