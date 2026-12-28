// Поиск, фильтр статуса и постраничный вывод списка операций (T-3.13.107).
// Значения фильтра — по статусам модели Operation; состояние хранится в адресе.

import type { Operation } from '@/shared/api/contracts'

export const OPERATIONS_PAGE_SIZE = 50
export const OPERATIONS_MAX_LIMIT = 1000

export const OPERATION_STATUS_FILTERS = [
  'all',
  'active',
  'failed',
  'interrupted',
  'succeeded',
] as const

export type OperationStatusFilter = (typeof OPERATION_STATUS_FILTERS)[number]

/** Значение `?status=`: неизвестное считается «Все» */
export function parseOperationStatusFilter(
  value: unknown,
): OperationStatusFilter {
  return typeof value === 'string' &&
    (OPERATION_STATUS_FILTERS as readonly string[]).includes(value)
    ? (value as OperationStatusFilter)
    : 'all'
}

export function operationMatchesStatus(
  operation: Operation,
  filter: OperationStatusFilter,
): boolean {
  switch (filter) {
    case 'all':
      return true
    case 'active':
      return (
        operation.status === 'queued' ||
        operation.status === 'running' ||
        operation.status === 'cancelling'
      )
    case 'failed':
      return operation.status === 'failed'
    case 'interrupted':
      return operation.status === 'interrupted'
    case 'succeeded':
      return operation.status === 'succeeded'
  }
}

/** Поиск по типу, объекту и идентификатору операции */
export function operationMatchesQuery(
  operation: Operation,
  query: string,
): boolean {
  const needle = query.trim().toLowerCase()
  if (needle === '') return true
  return [operation.type, operation.object ?? '', operation.id]
    .join(' ')
    .toLowerCase()
    .includes(needle)
}
