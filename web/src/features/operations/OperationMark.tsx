// Значок операции слева от названия: кольцо — идущей операции, значок
// результата — законченной (12.8, T-3.12.13). Размер кольца 28×28, чтобы
// строка списка не прыгала при смене статуса.

import { Check, Octagon, X } from 'lucide-react'

import type { OperationStatus } from '@/shared/api/contracts'

import { ProgressRing } from './ProgressRing'
import { operationTone } from './tones'

const ICON_SIZE = 16
const ICON_STROKE = 1.5

export function OperationMark({
  status,
  ratio,
}: {
  status: OperationStatus
  /** Доля выполнения идущей операции; null — доля неизвестна */
  ratio?: number | null
}) {
  const live = status === 'running' || status === 'cancelling'
  return (
    <span
      className="sbx-op-mark"
      data-tone={operationTone[status]}
      data-status={status}
      aria-hidden="true"
    >
      {live ? (
        <ProgressRing ratio={ratio ?? null} indeterminate={ratio == null} />
      ) : status === 'queued' ? (
        <ProgressRing ratio={null} />
      ) : status === 'succeeded' ? (
        <Check size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      ) : status === 'failed' ? (
        <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      ) : (
        <Octagon
          size={ICON_SIZE}
          strokeWidth={ICON_STROKE}
          aria-hidden="true"
        />
      )}
    </span>
  )
}
