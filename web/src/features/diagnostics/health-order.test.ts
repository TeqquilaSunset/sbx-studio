// Тесты порядка строк «Доктора» (T-3.12.32): ранги статусов и устойчивость
// внутри группы — порядок ядра сохраняется.

import { describe, expect, it } from 'vitest'

import type { HealthCheck } from '@/shared/api/domains/diagnostics'

import { checksBySeverity } from './health-order'

function check(id: string, status: HealthCheck['status']): HealthCheck {
  return {
    id,
    status,
    detail: { code: 'health.check.unknown', params: {} },
    problem: null,
    action: null,
    diagnoseId: null,
  }
}

describe('checksBySeverity (T-3.12.32)', () => {
  it('ставит сбой, предупреждение, неизвестно, не проверялось и в норме по порядку', () => {
    const input = [
      check('ok-1', 'ok'),
      check('skipped-1', 'skipped'),
      check('unknown-1', 'unknown'),
      check('warn-1', 'warn'),
      check('fail-1', 'fail'),
    ]
    expect(checksBySeverity(input).map((item) => item.id)).toEqual([
      'fail-1',
      'warn-1',
      'unknown-1',
      'skipped-1',
      'ok-1',
    ])
  })

  it('внутри одного статуса сохраняет порядок ядра и не меняет входной список', () => {
    const input = [
      check('builder', 'unknown'),
      check('sbx-path', 'ok'),
      check('registry', 'unknown'),
      check('approvals', 'warn'),
      check('proxy', 'unknown'),
      check('daemon', 'ok'),
    ]
    const snapshot = input.map((item) => item.id)
    expect(checksBySeverity(input).map((item) => item.id)).toEqual([
      'approvals',
      'builder',
      'registry',
      'proxy',
      'sbx-path',
      'daemon',
    ])
    expect(input.map((item) => item.id)).toEqual(snapshot)
  })
})
