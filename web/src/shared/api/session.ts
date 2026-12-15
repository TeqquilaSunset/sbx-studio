// Вход: ядро ставит cookie обменом билета (10.4.1). При старте интерфейс
// читает `#t=<билет>` из адреса, удаляет фрагмент и обменивает билет.

import type { SbxApi } from './client'

/** Вынимает билет из адреса вида `…/#t=abc123` */
export function ticketFromHash(hash: string): string | null {
  const match = /^#t=([^&]+)(?:&|$)/.exec(hash)
  return match?.[1] ?? null
}

/**
 * При старте приложения: если в адресе есть билет — удаляет фрагмент
 * (history.replaceState) и обменивает его на сессию. Отказ (401) не бросается:
 * последующая проверка входа покажет состояние «Нет входа».
 */
export async function restoreSessionFromHash(api: SbxApi): Promise<void> {
  const ticket = ticketFromHash(window.location.hash)
  if (!ticket) return
  window.history.replaceState(
    null,
    '',
    window.location.pathname + window.location.search,
  )
  try {
    await api.exchangeTicket(decodeURIComponent(ticket))
  } catch {
    // Нет входа: состояние покажет проверка сессии
  }
}
