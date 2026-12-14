// Мост событий: единственное соединение потока событий на приложение.
// Провайдер живёт всё время работы приложения; компоненты берут шину строк
// журнала и состояние соединения из контекста.

import {
  createContext,
  useContext,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'

import { api, wireEvents } from './index'
import type { EventBridge } from './events'
import type { EventConnectionState } from './client'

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

// Контекст открыт для особых случаев (тесты, вложенные приложения)
export const BridgeContext = createContext<EventBridge | null>(null)

export function BridgeProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const bridge = getBridge(queryClient)
  return (
    <BridgeContext.Provider value={bridge}>{children}</BridgeContext.Provider>
  )
}

export function useBridge(): EventBridge {
  const bridge = useContext(BridgeContext)
  if (!bridge) {
    throw new Error('useBridge: нет BridgeProvider — мост событий не подключён')
  }
  return bridge
}

export function useConnectionState(): EventConnectionState {
  const { connectionStore } = useBridge()
  const snapshot = useSyncExternalStore(
    connectionStore.subscribe,
    connectionStore.getState,
    connectionStore.getState,
  )
  return snapshot.state
}

/** Соединение потеряно уже после того, как было установлено */
export function useIsConnectionLost(): boolean {
  const { connectionStore } = useBridge()
  const snapshot = useSyncExternalStore(
    connectionStore.subscribe,
    connectionStore.getState,
    connectionStore.getState,
  )
  return snapshot.everConnected && snapshot.state !== 'open'
}
