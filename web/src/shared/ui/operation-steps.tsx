import { Check, CircleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { formatDuration } from '@/shared/lib/format'
import { cn } from '@/shared/lib/cn'
import { useLanguage } from '@/shared/lib/language'

/*
   Шаги операции (T-1.7.2, 12.9): ожидает, идёт с кольцом акцента, пройден
   со временем, провален. Время — моноширинно с табличными цифрами.
   Состояние дублируется словом для диктора.
*/
export type OperationStepStatus = 'pending' | 'running' | 'done' | 'failed'

export interface OperationStep {
  id: string
  label: ReactNode
  status: OperationStepStatus
  /** Время шага: пройденного — продолжительность, идущего — пока идёт */
  durationSeconds?: number
  detail?: ReactNode
}

export function OperationSteps({
  steps,
  ariaLabel,
  className,
}: {
  steps: readonly OperationStep[]
  ariaLabel: string
  className?: string
}) {
  const { t } = useTranslation('ui')
  const { language } = useLanguage()

  const statusWord: Record<OperationStepStatus, string> = {
    pending: t('steps.statusPending'),
    running: t('steps.statusRunning'),
    done: t('steps.statusDone'),
    failed: t('steps.statusFailed'),
  }

  return (
    <ol aria-label={ariaLabel} className={cn('flex flex-col', className)}>
      {steps.map((step) => (
        <li
          key={step.id}
          aria-current={step.status === 'running' ? 'step' : undefined}
          className={cn(
            'grid min-h-8 grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-3 border-b border-border-subtle py-1 last:border-b-0',
            step.status === 'pending' && 'min-h-7 text-fg-muted',
            step.status === 'failed' && 'font-medium',
          )}
        >
          <span aria-hidden className="flex-none">
            {step.status === 'done' && (
              <span className="flex size-4 items-center justify-center rounded-full bg-success text-surface">
                <Check className="size-3" />
              </span>
            )}
            {step.status === 'failed' && (
              <span className="flex size-4 items-center justify-center rounded-full bg-danger text-surface">
                <CircleAlert className="size-3" />
              </span>
            )}
            {step.status === 'running' && (
              <span className="size-4 animate-spin rounded-full border-2 border-accent border-r-transparent" />
            )}
            {step.status === 'pending' && (
              <span className="block size-4 rounded-full border-[1.5px] border-fg-muted" />
            )}
          </span>
          <span
            className={cn(
              'min-w-0 truncate',
              step.status === 'pending' && 'text-fg-muted',
            )}
          >
            {step.label}
            <span className="sr-only"> — {statusWord[step.status]}</span>
          </span>
          <span className="flex-none font-mono text-fg-muted">
            {step.durationSeconds !== undefined
              ? formatDuration(step.durationSeconds, { lang: language })
              : ''}
          </span>
          {step.detail && (
            <span className="col-span-3 -mt-1 mb-1">{step.detail}</span>
          )}
        </li>
      ))}
    </ol>
  )
}
