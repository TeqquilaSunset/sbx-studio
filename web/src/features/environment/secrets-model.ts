// Разбор полей формы ключа (FR-SEC-02): хосты и заголовки можно вводить
// через запятую, пробел или с новой строки; итог импорта — из шага verify.

import type { Operation } from '@/shared/api/contracts'

export interface ImportSummary {
  written: number
  skipped: number
  failed: number
}

function summaryCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Итог импорта ключей (FR-SEC-06/08): записано, пропущено и не удалось */
export function importSummary(
  operation: Operation | null,
): ImportSummary | null {
  if (operation === null || operation.status !== 'succeeded') return null
  const verify = operation.steps?.find((step) => step.id === 'verify')
  const detail = (verify?.detail ?? {}) as Record<string, unknown>
  const written = summaryCount(detail.written)
  if (written === null) return null
  return {
    written,
    skipped: summaryCount(detail.skipped) ?? 0,
    failed: summaryCount(detail.failed) ?? 0,
  }
}

export function splitList(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter((part) => part !== '')
}

export const splitHosts = splitList
export const splitHeaders = splitList

/** Глобальная область ключа: пустая строка или global */
export function isGlobalScope(scope: string): boolean {
  return scope === '' || scope === 'global'
}
