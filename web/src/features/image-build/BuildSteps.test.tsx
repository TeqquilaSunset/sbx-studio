// Тесты полосы стадий сборки: статусы и длительности стадий по шагам
// операции image.build (T-2.3.11, SC-10).

import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import type { OperationStep, StepStatus } from '@/shared/api/contracts'

import { computeBuildStages } from './build-stages'
import { BuildSteps } from './BuildSteps'

const iso = (offsetMs: number) =>
  new Date(1_700_000_000_000 + offsetMs).toISOString()

function step(
  id: string,
  status: StepStatus,
  startMs: number | null = null,
  finishMs: number | null = null,
): OperationStep {
  return {
    id,
    title: { code: `step.${id}`, params: {} },
    status,
    detail: {},
    startedAt: startMs === null ? null : iso(startMs),
    finishedAt: finishMs === null ? null : iso(finishMs),
  }
}

describe('computeBuildStages', () => {
  it('выполненные и пропущенные шаги дают выполненные стадии с длительностью', () => {
    const stages = computeBuildStages(
      [
        step('builder', 'skipped', 0, 0),
        step('load', 'succeeded', 0, 1000),
        step('write', 'succeeded', 1000, 4000),
        step('build', 'succeeded', 4000, 5000),
        step('checks', 'skipped'),
        step('template', 'succeeded', 5000, 6500),
      ],
      100_000,
    )
    expect(stages.map((stage) => [stage.id, stage.status])).toEqual([
      ['render', 'done'],
      ['build', 'done'],
      ['checks', 'done'],
      ['template', 'done'],
    ])
    expect(stages[0]?.durationSeconds).toBe(4)
    expect(stages[1]?.durationSeconds).toBe(1)
    expect(stages[2]?.durationSeconds).toBeNull()
    expect(stages[3]?.durationSeconds).toBe(1.5)
  })

  it('провал любого шага делает стадию проваленной', () => {
    const stages = computeBuildStages(
      [
        step('load', 'succeeded', 0, 1000),
        step('write', 'failed', 1000, 3000),
        step('build', 'succeeded', 3000, 4000),
      ],
      10_000,
    )
    expect(stages[0]).toEqual({
      id: 'render',
      status: 'failed',
      durationSeconds: 3,
    })
  })

  it('идущая стадия считается до текущего времени, отсутствующие шаги ждут', () => {
    const stages = computeBuildStages(
      [
        step('load', 'succeeded', 0, 1000),
        step('render', 'running', 1000, null),
        step('template', 'pending'),
      ],
      1_700_000_000_000 + 13_000,
    )
    expect(stages[0]).toEqual({
      id: 'render',
      status: 'running',
      durationSeconds: 13,
    })
    expect(stages[1]).toEqual({
      id: 'build',
      status: 'pending',
      durationSeconds: null,
    })
    expect(stages[2]).toEqual({
      id: 'checks',
      status: 'pending',
      durationSeconds: null,
    })
    expect(stages[3]).toEqual({
      id: 'template',
      status: 'pending',
      durationSeconds: null,
    })
  })
})

describe('BuildSteps', () => {
  it('показывает четыре стадии макета с названиями и статусами', () => {
    const { container } = render(
      <BuildSteps
        steps={[
          step('load', 'succeeded', 0, 38_000),
          step('build', 'running', 38_000, null),
        ]}
        nowMs={1_700_000_000_000 + 92_000}
      />,
    )

    expect(screen.getByText('Рендер')).toBeInTheDocument()
    expect(screen.getByText('Сборка')).toBeInTheDocument()
    expect(screen.getByText('Проверки')).toBeInTheDocument()
    expect(screen.getByText('Шаблон')).toBeInTheDocument()
    expect(container.querySelector('[data-stage-id="render"]')).toHaveAttribute(
      'data-status',
      'done',
    )
    expect(container.querySelector('[data-stage-id="build"]')).toHaveAttribute(
      'data-status',
      'running',
    )
    expect(container.querySelector('[data-stage-id="checks"]')).toHaveAttribute(
      'data-status',
      'pending',
    )
    expect(screen.getByText(/38\sс/)).toBeInTheDocument()
    expect(screen.getByText(/54\sс/)).toBeInTheDocument()
  })
})
