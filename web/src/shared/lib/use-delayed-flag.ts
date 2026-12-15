// Флаг включается через delay мс — для сообщения о медленной загрузке
// (дольше 2 с — строка «Читаю…», 6.7). Хук без компонентов.

import { useEffect, useState } from 'react'

export function useDelayedFlag(delayMs: number): boolean {
  const [flag, setFlag] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setFlag(true), delayMs)
    return () => clearTimeout(timer)
  }, [delayMs])
  return flag
}
