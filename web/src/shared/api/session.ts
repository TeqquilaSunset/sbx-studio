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
 * Возвращает true, когда билет был обменян успешно.
 */
export async function restoreSessionFromHash(api: SbxApi): Promise<boolean> {
  const ticket = ticketFromHash(window.location.hash)
  if (!ticket) return false
  window.history.replaceState(
    null,
    '',
    window.location.pathname + window.location.search,
  )
  try {
    await api.exchangeTicket(decodeURIComponent(ticket))
    return true
  } catch {
    // Нет входа: состояние покажет проверка сессии
    return false
  }
}

// Идущий обмен билета: повторный вызов (StrictMode) ждёт тот же обмен,
// а не видит уже пустой фрагмент адреса (T-3.13.106)
let pendingRestore: Promise<boolean> | null = null

/** Обмен билета из адреса с ожиданием уже идущего обмена */
export function restoreSessionOnce(api: SbxApi): Promise<boolean> {
  if (pendingRestore === null) {
    pendingRestore = restoreSessionFromHash(api).finally(() => {
      pendingRestore = null
    })
  }
  return pendingRestore
}
