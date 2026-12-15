// Хуки операций: живое время для таймеров шагов и отмена операции с
// обновлением кеша. Файл без компонентов.

import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'

import { api, queryKeys } from '@/shared/api'
import type { Operation } from '@/shared/api/contracts'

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
    onSuccess: (operation) => {
      queryClient.setQueryData(queryKeys.operation(operation.id), operation)
      queryClient.setQueryData<Operation[]>(queryKeys.operations, (list) =>
        list?.map((item) => (item.id === operation.id ? operation : item)),
      )
    },
  })
}
