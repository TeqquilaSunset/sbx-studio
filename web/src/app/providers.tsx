import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'

import '@/app/i18n-namespaces'
import { BridgeProvider } from '@/shared/api/bridge'

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        refetchOnWindowFocus: false,
        staleTime: 5_000,
      },
    },
  })
}

/** Провайдеры приложения: кеш запросов и мост событий */
export function AppProviders({ children }: { children: ReactNode }) {
  const [queryClient] = useState(createQueryClient)
  return (
    <QueryClientProvider client={queryClient}>
      <BridgeProvider>{children}</BridgeProvider>
    </QueryClientProvider>
  )
}
