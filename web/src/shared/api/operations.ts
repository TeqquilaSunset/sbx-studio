// Операция в кеше запросов: события по WebSocket и ответы HTTP-запросов
// приходят вразнобой. Поздний ответ не должен откатывать состояние назад:
// ответ отмены (статус `cancelling`) приходил после события `interrupted` и
// оставлял в панели «прерывается» до перезагрузки. Побеждает более поздняя
// стадия; запоздалые данные отбрасываются с сохранением прежней ссылки.

import { replaceEqualDeep } from '@tanstack/react-query'

import type { Operation, OperationStatus } from './contracts'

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

/** Терминальный статус: после него операция уже не меняется */
export function isTerminalOperationStatus(status: OperationStatus): boolean {
  return (
    status === 'succeeded' || status === 'failed' || status === 'interrupted'
  )
}

/**
 * Дождаться терминального статуса поданной операции. `read` возвращает свежую
 * операцию по идентификатору (GET /operations/{id}); между опросами — `pollMs`.
 */
export async function waitForTerminalOperation(
  submitted: Operation,
  read: (id: string) => Promise<Operation>,
  pollMs = 400,
): Promise<Operation> {
  let current = submitted
  while (!isTerminalOperationStatus(current.status)) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, pollMs)
    })
    current = await read(current.id)
  }
  return current
}
