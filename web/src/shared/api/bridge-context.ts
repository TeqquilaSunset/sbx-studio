// Мост событий: контекст и хуки. Единственное соединение на приложение
// живёт в singleton; провайдер (bridge.tsx) подключает его, компоненты
// берут шину строк журнала и состояние соединения отсюда. Файл без
// компонентов — react-refresh перестраивает компоненты отдельно.

import { createContext, useContext, useSyncExternalStore } from 'react'
import type { QueryClient } from '@tanstack/react-query'

import { wireEvents } from './events'
import type { EventBridge } from './events'
import type { EventConnectionState } from './client'
import { api } from './index'

// Соединение одно на приложение; модульная переменная переживает
// двойной рендер StrictMode без повторного открытия сокета
let singletonBridge: EventBridge | null = null

/** Мост для текущего приложения (единственный на процесс) */
export function getBridge(queryClient: QueryClient): EventBridge {
  if (!singletonBridge) {
    singletonBridge = wireEvents(api, queryClient)
  }
  return singletonBridge
}

/** Контекст открыт для особых случаев (тесты, вложенные приложения) */
export const BridgeContext = createContext<EventBridge | null>(null)

export function useBridge(): EventBridge {
  const bridge = useContext(BridgeContext)
  if (!bridge) {
    throw new Error('useBridge: нет BridgeProvider — мост событий не подключён')
  }
  return bridge
}

function useConnectionSnapshot() {
  const { connectionStore } = useBridge()
  return useSyncExternalStore(
    connectionStore.subscribe,
    connectionStore.getState,
    connectionStore.getState,
  )
}

export function useConnectionState(): EventConnectionState {
  return useConnectionSnapshot().state
}

/** Соединение потеряно уже после того, как было установлено */
export function useIsConnectionLost(): boolean {
  const snapshot = useConnectionSnapshot()
  return snapshot.everConnected && snapshot.state !== 'open'
}
