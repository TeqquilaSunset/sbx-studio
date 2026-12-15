// Тоны статусов операций и шагов (12.8): точка и слово, никогда только цвет.
// Константы без компонентов — их используют чипы статусов и списки.

import type { OperationStatus, StepStatus } from '@/shared/api/contracts'

export type Tone = 'success' | 'warning' | 'danger' | 'accent' | 'muted'

export const operationTone: Record<OperationStatus, Tone> = {
  queued: 'muted',
  running: 'accent',
  cancelling: 'warning',
  succeeded: 'success',
  failed: 'danger',
  interrupted: 'warning',
}

export const stepTone: Record<StepStatus, Tone> = {
  pending: 'muted',
  running: 'accent',
  succeeded: 'success',
  failed: 'danger',
  skipped: 'muted',
}
