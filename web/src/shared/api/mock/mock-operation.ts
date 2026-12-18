// Описание операции заглушки: шаги, задержка и возможная ошибка. Общий тип
// для доменов заглушки (ключи, сертификаты) и движка операций mock-api:
// домен строит описание, mock-api проигрывает шаги по таймеру и кладёт
// операцию в общее хранилище, чтобы её видели панель шагов и журнал.

import type { ErrorBody, Operation, OperationStep, Params } from '../contracts'

export interface MockOperationStepSpec {
  id: string
  /** Код заголовка шага (`step.secret.check` и т. п.) */
  title: string
  /** Итог шага: по умолчанию succeeded; skipped — пропущен, failed — ошибка шага */
  status?: 'succeeded' | 'failed' | 'skipped'
  detail?: Params
}

export interface MockOperationFailure {
  /** Шаг, на котором операция останавливается с ошибкой */
  stepId: string
  error: ErrorBody
}

export interface MockOperationProgressSpec {
  /** Всего единиц передачи (байт): прогресс растёт по мере выполнения шагов */
  total: number
  unit: string
  rate?: number | null
}

export interface MockOperationSpec {
  type: string
  title: { code: string; params?: Params }
  object: string | null
  queueClass?: string | null
  steps: MockOperationStepSpec[]
  failure?: MockOperationFailure
  /** Пауза между шагами, мс */
  delayMs?: number
  /** Прогресс передачи по байтам: заглушка обновляет done по шагам */
  progress?: MockOperationProgressSpec
  /** Операцию можно отменить (кнопка отмены в интерфейсе) */
  cancellable?: boolean
}

export type MockOperationRunner = (spec: MockOperationSpec) => Operation

let immediateSeq = 0

/** Мгновенная операция без таймеров — для модульных проб доменов заглушки */
export function immediateMockOperation(spec: MockOperationSpec): Operation {
  immediateSeq += 1
  const now = new Date().toISOString()
  const failed = spec.failure !== undefined
  const steps: OperationStep[] = spec.steps.map((step) => {
    const isFailure = spec.failure?.stepId === step.id
    return {
      id: step.id,
      title: { code: step.title, params: {} },
      status: isFailure ? 'failed' : (step.status ?? 'succeeded'),
      detail: step.detail ?? {},
      startedAt: now,
      finishedAt: now,
    }
  })
  return {
    id: `op-mock-immediate-${immediateSeq}`,
    type: spec.type,
    status: failed ? 'failed' : 'succeeded',
    title: { code: spec.title.code, params: spec.title.params ?? {} },
    object: spec.object,
    queueClass: spec.queueClass ?? null,
    createdAt: now,
    startedAt: now,
    finishedAt: now,
    steps,
    progress: spec.progress
      ? {
          done: spec.progress.total,
          total: spec.progress.total,
          unit: spec.progress.unit,
          rate: spec.progress.rate ?? null,
        }
      : null,
    cancellable: spec.cancellable ?? false,
    logSize: 0,
    logLines: 0,
    error: spec.failure?.error ?? null,
  }
}
