// Прогресс операций хранилищ (T-3.1.12): шаги с переводом заголовков из
// operations/common (незнакомый id шага показывается как есть), прогресс по
// байтам со скоростью и кнопка отмены через общий API отмены операции.

import { useTranslation } from 'react-i18next'

import type {
  Operation,
  OperationProgress,
  OperationStep,
} from '@/shared/api/contracts'
import { StepChip } from '@/features/operations/status'
import { CancelErrorNotice } from '@/features/operations/CancelErrorNotice'
import { useCancelOperation } from '@/features/operations/use-operations'
import { formatNumber, formatSize } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { Progress } from '@/shared/ui/progress'

import { storeStepTitle } from './step-title'

/** Полоса прогресса операции: байты со скоростью или единицы */
export function StoreProgressView({
  progress,
}: {
  progress: OperationProgress
}) {
  const { t, i18n } = useTranslation('stores')
  const lang = i18n.language
  const done = progress.done ?? 0
  const total = progress.total ?? null
  const hasTotal = total !== null && total > 0
  const rate = progress.rate ?? null
  let label: string
  if (progress.unit === 'bytes') {
    const doneText = formatSize(done, { lang })
    const totalText =
      hasTotal && total !== null ? formatSize(total, { lang }) : '—'
    if (rate === 0) {
      label = t('progress.stalled', { done: doneText, total: totalText })
    } else if (rate !== null) {
      label = t('progress.bytesRate', {
        done: doneText,
        total: totalText,
        rate: formatSize(rate, { lang }),
      })
    } else {
      label = t('progress.bytes', { done: doneText, total: totalText })
    }
  } else {
    const doneText = formatNumber(done, { lang })
    const totalText = total !== null ? formatNumber(total, { lang }) : '—'
    const unit = progress.unit ?? ''
    if (rate !== null) {
      label = t('progress.unitsRate', {
        done: doneText,
        total: totalText,
        unit,
        rate: formatNumber(rate, { lang, maximumFractionDigits: 1 }),
      })
    } else {
      label = t('progress.units', {
        done: doneText,
        total: totalText,
        unit,
      })
    }
  }
  return (
    <Progress
      value={hasTotal && total !== null ? Math.min(done, total) : undefined}
      max={hasTotal && total !== null ? total : 100}
      label={label}
      ariaLabel={t('progress.aria')}
    />
  )
}

/** Шаги операции хранилища с чипами статуса */
export function StoreStepsList({
  steps,
  ariaLabel,
}: {
  steps: readonly OperationStep[]
  ariaLabel: string
}) {
  const { i18n } = useTranslation(['stores', 'common'])
  if (steps.length === 0) return null
  return (
    <ol
      aria-label={ariaLabel}
      className="m-0 flex list-none flex-col gap-2 p-0"
    >
      {steps.map((step) => (
        <li
          key={step.id}
          data-step-id={step.id}
          className="flex items-center gap-2 rounded-xs border border-border p-2 text-sm"
        >
          <StepChip status={step.status} />
          <span className="font-medium text-fg">
            {storeStepTitle(step, i18n)}
          </span>
        </li>
      ))}
    </ol>
  )
}

/** Прогресс, шаги и отмена выполняющейся операции хранилища */
export function StoreOperationProgress({
  operation,
  stepsLabel,
}: {
  operation: Operation
  stepsLabel: string
}) {
  const { t } = useTranslation(['stores', 'operations'])
  const cancel = useCancelOperation()
  const steps = operation.steps ?? []
  const running = operation.status === 'running'
  return (
    <div className="flex flex-col gap-3">
      <StoreStepsList steps={steps} ariaLabel={stepsLabel} />
      {operation.status === 'running' || operation.status === 'cancelling' ? (
        operation.progress ? (
          <StoreProgressView progress={operation.progress} />
        ) : null
      ) : null}
      {operation.cancellable && running ? (
        <div className="flex items-center">
          <Button
            variant="destructive"
            size="sm"
            loading={cancel.isPending}
            onClick={() => cancel.mutate(operation.id)}
          >
            {cancel.isPending
              ? t('operations:cancelBusy')
              : t('operations:cancel')}
          </Button>
        </div>
      ) : null}
      {cancel.error ? (
        <CancelErrorNotice
          error={cancel.error}
          onDismiss={() => cancel.reset()}
        />
      ) : null}
    </div>
  )
}
