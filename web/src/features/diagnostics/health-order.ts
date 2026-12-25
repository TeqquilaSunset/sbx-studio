// Порядок строк «Доктора» (T-3.12.32): сбой → предупреждение → неизвестно →
// не проверялось → в норме; внутри группы — порядок ядра (устойчиво).

import type { HealthCheck } from '@/shared/api/domains/diagnostics'

const RANK: Record<HealthCheck['status'], number> = {
  fail: 0,
  warn: 1,
  unknown: 2,
  skipped: 3,
  ok: 4,
}

export function checksBySeverity(checks: HealthCheck[]): HealthCheck[] {
  return checks
    .map((check, index) => ({ check, index }))
    .sort(
      (a, b) =>
        RANK[a.check.status] - RANK[b.check.status] || a.index - b.index,
    )
    .map(({ check }) => check)
}
