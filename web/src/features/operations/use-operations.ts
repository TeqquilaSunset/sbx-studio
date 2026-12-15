// Хуки операций: живое время для таймеров шагов и отмена операции с
// обновлением кеша. Файл без компонентов.

import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'

import { api, applyOperation } from '@/shared/api'

/** Текущее время, обновляющееся раз в секунду, пока нужно */
export function useNowLive(intervalMs: number, active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs, active])
  return now
}

export function useCancelOperation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.cancelOperation(id),
    // Ответ отмены (`cancelling`) может опоздать после события `interrupted`
    onSuccess: (operation) => {
      applyOperation(queryClient, operation)
    },
  })
}
