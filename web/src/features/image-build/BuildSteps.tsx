// Полоса стадий сборки (SC-10): четыре стадии макета поверх шагов операции
// `image.build`; расчёт статусов и длительностей — в build-stages.ts.

import { Check, CircleAlert, Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import type { OperationStep } from '@/shared/api/contracts'
import { computeBuildStages } from './build-stages'
import { formatDuration } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { cn } from '@/shared/lib/cn'

export function BuildSteps({
  steps,
  nowMs,
  className,
}: {
  steps: readonly OperationStep[]
  nowMs: number
  className?: string
}) {
  const { t } = useTranslation('build')
  const locale = useLocale()
  const stages = computeBuildStages(steps, nowMs)

  return (
    <ol
      aria-label={t('steps.aria')}
      className={cn(
        'm-0 grid list-none grid-cols-2 gap-2 p-0 md:grid-cols-4',
        className,
      )}
    >
      {stages.map((stage) => (
        <li
          key={stage.id}
          data-stage-id={stage.id}
          data-status={stage.status}
          aria-current={stage.status === 'running' ? 'step' : undefined}
          className={cn(
            'flex items-center gap-2 rounded-sm border border-border-subtle bg-surface-2 px-3 py-2 text-sm',
            stage.status === 'pending' && 'text-fg-muted',
            stage.status === 'failed' && 'border-danger font-medium',
          )}
        >
          <span
            aria-hidden
            className="flex size-4 flex-none items-center justify-center"
          >
            {stage.status === 'done' ? (
              <span className="flex size-4 items-center justify-center rounded-full bg-success text-surface">
                <Check className="size-3" />
              </span>
            ) : null}
            {stage.status === 'failed' ? (
              <span className="flex size-4 items-center justify-center rounded-full bg-danger text-surface">
                <CircleAlert className="size-3" />
              </span>
            ) : null}
            {stage.status === 'running' ? (
              <Loader2 className="size-4 animate-spin text-accent" />
            ) : null}
            {stage.status === 'pending' ? (
              <span className="block size-4 rounded-full border-[1.5px] border-fg-muted" />
            ) : null}
          </span>
          <span className="min-w-0 flex-1 truncate">
            {t(`stages.${stage.id}`)}
            <span className="sr-only">
              {' '}
              — {t(`steps.status.${stage.status}`)}
            </span>
          </span>
          {stage.durationSeconds !== null ? (
            <span className="sbx-mono flex-none text-fg-muted">
              {formatDuration(stage.durationSeconds, { lang: locale })}
            </span>
          ) : null}
        </li>
      ))}
    </ol>
  )
}
