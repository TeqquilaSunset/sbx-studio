// Полоса стадий сборки (SC-10): четыре стадии макета поверх шагов операции
// `image.build` — рендер, сборка, проверки, шаблон. Статус стадии — по
// статусам её шагов; длительность — от самого раннего старта до самого
// позднего финиша, у идущей стадии — до текущего времени.

import { Check, CircleAlert, Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import type { OperationStep } from '@/shared/api/contracts'
import { formatDuration } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { cn } from '@/shared/lib/cn'

export type BuildStageId = 'render' | 'build' | 'checks' | 'template'

export type BuildStageStatus = 'pending' | 'running' | 'done' | 'failed'

export interface BuildStageView {
  id: BuildStageId
  status: BuildStageStatus
  /** Длительность стадии, с; null — ещё не измерялась */
  durationSeconds: number | null
}

/** Шаги операции, из которых складывается каждая стадия макета */
export const STAGE_STEPS: Record<BuildStageId, readonly string[]> = {
  render: ['builder', 'load', 'resolve', 'render', 'assets', 'write', 'verify'],
  build: ['build'],
  checks: ['checks'],
  template: ['template'],
}

const STAGE_ORDER: readonly BuildStageId[] = [
  'render',
  'build',
  'checks',
  'template',
]

const parseTime = (value: string | null | undefined): number | null => {
  if (value === null || value === undefined) return null
  const time = new Date(value).getTime()
  return Number.isFinite(time) ? time : null
}

/** Статусы и длительности четырёх стадий по шагам операции */
export function computeBuildStages(
  steps: readonly OperationStep[],
  nowMs: number,
): BuildStageView[] {
  const byId = new Map(steps.map((step) => [step.id, step]))
  return STAGE_ORDER.map((id) => {
    const stageSteps = STAGE_STEPS[id]
      .map((stepId) => byId.get(stepId))
      .filter((step): step is OperationStep => step !== undefined)
    if (stageSteps.length === 0) {
      return { id, status: 'pending', durationSeconds: null }
    }
    if (stageSteps.some((step) => step.status === 'failed')) {
      return {
        id,
        status: 'failed',
        durationSeconds: stageDuration(stageSteps, 'failed', nowMs),
      }
    }
    if (stageSteps.some((step) => step.status === 'running')) {
      return {
        id,
        status: 'running',
        durationSeconds: stageDuration(stageSteps, 'running', nowMs),
      }
    }
    if (
      stageSteps.every(
        (step) => step.status === 'succeeded' || step.status === 'skipped',
      )
    ) {
      return {
        id,
        status: 'done',
        durationSeconds: stageDuration(stageSteps, 'done', nowMs),
      }
    }
    return { id, status: 'pending', durationSeconds: null }
  })
}

function stageDuration(
  steps: readonly OperationStep[],
  status: BuildStageStatus,
  nowMs: number,
): number | null {
  const starts = steps
    .map((step) => parseTime(step.startedAt))
    .filter((time): time is number => time !== null)
  if (starts.length === 0) return null
  const earliest = Math.min(...starts)
  let end: number | null = null
  if (status === 'running') {
    end = nowMs
  } else {
    const finishes = steps
      .map((step) => parseTime(step.finishedAt))
      .filter((time): time is number => time !== null)
    if (finishes.length > 0) end = Math.max(...finishes)
  }
  if (end === null) return null
  return Math.max(0, (end - earliest) / 1000)
}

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
