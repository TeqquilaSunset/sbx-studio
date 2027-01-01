// Признак ошибки запуска «нужен ключ до создания песочницы» (T-3.14.8,
// FR-PRF-16): код provider.key_missing и подсказка provider.hint.add_key.
// Подсказка recreate_sandbox — прежний случай уже созданной песочницы без
// переменной ключа: панель «Нужен ключ» на неё не показывается.

import type { ErrorBody } from '@/shared/api/contracts'

export interface KeyNeededContext {
  provider: string
  env: string
}

/** Провайдер и переменная из ошибки запуска; null — ошибка не про ключ до запуска. */
export function keyNeededOf(
  error: ErrorBody | null | undefined,
): KeyNeededContext | null {
  if (error === null || error === undefined) return null
  if (error.code !== 'provider.key_missing') return null
  if (!(error.hints ?? []).includes('provider.hint.add_key')) return null
  const provider =
    typeof error.params?.provider === 'string' ? error.params.provider : ''
  const env = typeof error.params?.env === 'string' ? error.params.env : ''
  if (provider === '' || env === '') return null
  return { provider, env }
}
