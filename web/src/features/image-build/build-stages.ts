// Расчёт стадий сборки (SC-10) по шагам операции `image.build`: статус
// стадии — по статусам её шагов; длительность — от самого раннего старта до
// самого позднего финиша, у идущей стадии — до текущего времени. Функции
// без компонентов: их используют экран сборки и тесты.

import type { OperationStep } from '@/shared/api/contracts'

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
