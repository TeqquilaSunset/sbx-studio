// Статус — точка и слово, никогда только цвет (12.5, 12.8)

import { useTranslation } from 'react-i18next'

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

export function StatusChip({ status }: { status: OperationStatus }) {
  const { t } = useTranslation('operations')
  return (
    <span className="sbx-chip" data-tone={operationTone[status]}>
      <span
        className="sbx-dot"
        data-tone={operationTone[status]}
        aria-hidden="true"
      />
      {t(`status.${status}`)}
    </span>
  )
}

export function StepChip({ status }: { status: StepStatus }) {
  const { t } = useTranslation('operations')
  return (
    <span className="sbx-chip" data-tone={stepTone[status]}>
      <span
        className="sbx-dot"
        data-tone={stepTone[status]}
        aria-hidden="true"
      />
      {t(`stepStatus.${status}`)}
    </span>
  )
}
