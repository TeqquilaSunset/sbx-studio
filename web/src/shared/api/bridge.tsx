// Мост событий: провайдер единственного соединения на приложение. Живёт всё
// время работы приложения; хуки и контекст — в bridge-context.ts.

import type { ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { getBridge, BridgeContext } from './bridge-context'

export function BridgeProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const bridge = getBridge(queryClient)
  return (
    <BridgeContext.Provider value={bridge}>{children}</BridgeContext.Provider>
  )
}
