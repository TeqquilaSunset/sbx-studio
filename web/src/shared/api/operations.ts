// Операция в кеше запросов: события по WebSocket и ответы HTTP-запросов
// приходят вразнобой. Поздний ответ не должен откатывать состояние назад:
// ответ отмены (статус `cancelling`) приходил после события `interrupted` и
// оставлял в панели «прерывается» до перезагрузки. Побеждает более поздняя
// стадия; запоздалые данные отбрасываются с сохранением прежней ссылки.

import { replaceEqualDeep } from '@tanstack/react-query'

import type { Operation, OperationStatus } from './contracts'
import { ApiError } from './errors'
import { api } from './index'

const STATUS_STAGE: Record<OperationStatus, number> = {
  queued: 0,
  running: 1,
  cancelling: 2,
  succeeded: 3,
  failed: 3,
  interrupted: 3,
}

/** Более поздняя стадия; запоздалая — прежний объект (та же ссылка) */
export function mergeOperation(
  previous: Operation | undefined,
  incoming: Operation,
): Operation {
  if (previous === undefined || previous.id !== incoming.id) return incoming
  return STATUS_STAGE[incoming.status] < STATUS_STAGE[previous.status]
    ? previous
    : incoming
}

/** Список с сервера задаёт состав; состояние каждой операции не откатывается */
export function mergeOperationLists(
  previous: Operation[] | undefined,
  incoming: Operation[],
): Operation[] {
  if (previous === undefined || previous.length === 0) return incoming
  const byId = new Map(previous.map((item) => [item.id, item]))
  return incoming.map((item) => mergeOperation(byId.get(item.id), item))
}

const isOperation = (value: unknown): value is Operation =>
  typeof value === 'object' &&
  value !== null &&
  'id' in value &&
  'status' in value

// Опция structuralSharing у запроса типизирована через unknown
/** Для `structuralSharing` запроса: слияние с прежними данными, общие ссылки */
export function shareOperation(previous: unknown, next: unknown): unknown {
  if (!isOperation(next)) return next
  return replaceEqualDeep(
    previous,
    mergeOperation(isOperation(previous) ? previous : undefined, next),
  )
}

export function shareOperations(previous: unknown, next: unknown): unknown {
  if (!Array.isArray(next) || !next.every(isOperation)) return next
  const cached =
    Array.isArray(previous) && previous.every(isOperation)
      ? previous
      : undefined
  return replaceEqualDeep(previous, mergeOperationLists(cached, next))
}

/** Активный статус: операция ещё выполняется или отменяется */
export function isActiveOperationStatus(status: OperationStatus): boolean {
  return status === 'queued' || status === 'running' || status === 'cancelling'
}

/** Терминальный статус: после него операция уже не меняется */
export function isTerminalOperationStatus(status: OperationStatus): boolean {
  return (
    status === 'succeeded' || status === 'failed' || status === 'interrupted'
  )
}

/** Интервал опроса операции при ожидании, мс */
export const OPERATION_POLL_MS = 400
/** Предельное время ожидания операции по умолчанию: 15 минут */
export const OPERATION_WAIT_TIMEOUT_MS = 15 * 60 * 1000

export interface WaitForOperationOptions {
  /** Отмена ожидания: запрос прерывается, ожидание отклоняется */
  signal?: AbortSignal
  /** Предельное время ожидания, мс; по умолчанию 15 минут */
  timeoutMs?: number
}

function abortReason(signal: AbortSignal): unknown {
  return (
    signal.reason ?? new DOMException('The operation was aborted', 'AbortError')
  )
}

function waitTimeoutError(id: string, timeoutMs: number): ApiError {
  return new ApiError(504, {
    code: 'operation.wait_timeout',
    params: {},
    technical: `operation ${id} did not finish in ${timeoutMs} ms`,
    details: [],
    hints: [],
    output: '',
  })
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortReason(signal as AbortSignal))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Дождаться терминального статуса операции, поданной объектом или по id:
 * опрос GET /operations/{id} с интервалом OPERATION_POLL_MS. Остановка по
 * signal (abort) и по предельному времени — отказ с кодом operation.wait_timeout.
 */
export async function waitForOperation(
  target: Operation | string,
  options: WaitForOperationOptions = {},
): Promise<Operation> {
  const { signal, timeoutMs = OPERATION_WAIT_TIMEOUT_MS } = options
  if (signal?.aborted) throw abortReason(signal)
  const deadline = Date.now() + Math.max(0, timeoutMs)
  let current =
    typeof target === 'string' ? await api.getOperation(target) : target
  if (signal?.aborted) throw abortReason(signal)
  while (!isTerminalOperationStatus(current.status)) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw waitTimeoutError(current.id, timeoutMs)
    await delay(Math.min(OPERATION_POLL_MS, remaining), signal)
    if (signal?.aborted) throw abortReason(signal)
    current = await api.getOperation(current.id)
    if (signal?.aborted) throw abortReason(signal)
    if (!isTerminalOperationStatus(current.status) && Date.now() >= deadline) {
      throw waitTimeoutError(current.id, timeoutMs)
    }
  }
  return current
}
