// Тесты слияния операции в кеш: события и ответы запросов приходят вразнобой,
// поздний ответ не откатывает состояние назад. Дефект найден сквозным
// сценарием против настоящего ядра: ответ отмены (`cancelling`) приходил
// после события `interrupted`, и панель оставалась на «прерывается».

import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { applyOperation, queryKeys } from './events'
import { ApiError } from './errors'
import { api } from './index'
import {
  isActiveOperationStatus,
  isTerminalOperationStatus,
  mergeOperation,
  mergeOperationLists,
  OPERATION_POLL_MS,
  shareOperation,
  shareOperations,
  waitForOperation,
} from './operations'
import type { Operation, OperationStatus } from './contracts'

const operation = (id: string, status: OperationStatus): Operation => ({
  id,
  type: 'image.render',
  status,
  title: { code: 'op.image.render', params: { name: id } },
  object: null,
  queueClass: 'build',
  createdAt: '2026-12-15T10:00:00.000Z',
  startedAt: '2026-12-15T10:00:01.000Z',
  finishedAt: null,
  steps: [],
  progress: null,
  cancellable: false,
  logSize: 0,
  logLines: 0,
  error: null,
})

describe('статусы операции (СИСТ-4)', () => {
  it('активные статусы — queued, running, cancelling', () => {
    for (const status of ['queued', 'running', 'cancelling'] as const) {
      expect(isActiveOperationStatus(status)).toBe(true)
      expect(isTerminalOperationStatus(status)).toBe(false)
    }
  })

  it('все три терминальных статуса не активны', () => {
    for (const status of ['succeeded', 'failed', 'interrupted'] as const) {
      expect(isActiveOperationStatus(status)).toBe(false)
      expect(isTerminalOperationStatus(status)).toBe(true)
    }
  })
})

describe('mergeOperation', () => {
  it('запоздалый ответ отмены не откатывает прерванную операцию', () => {
    const interrupted = operation('op-1', 'interrupted')
    expect(mergeOperation(interrupted, operation('op-1', 'cancelling'))).toBe(
      interrupted,
    )
  })

  it('более поздняя стадия заменяет прежнюю; та же стадия от ответа — принимается', () => {
    const running = operation('op-1', 'running')
    const cancelling = operation('op-1', 'cancelling')
    expect(mergeOperation(running, cancelling)).toBe(cancelling)
    const response = { ...cancelling, logLines: 5 }
    expect(mergeOperation(cancelling, response)).toBe(response)
  })

  it('без прежней операции и для другой операции приходит новая', () => {
    const fresh = operation('op-2', 'queued')
    expect(mergeOperation(undefined, fresh)).toBe(fresh)
    expect(mergeOperation(operation('op-1', 'interrupted'), fresh)).toBe(fresh)
  })
})

describe('applyOperation', () => {
  function setup() {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    queryClient.setQueryData(queryKeys.operations, [
      operation('op-1', 'running'),
    ])
    return queryClient
  }
  const list = (queryClient: QueryClient) =>
    queryClient.getQueryData<Operation[]>(queryKeys.operations)
  const detail = (queryClient: QueryClient, id: string) =>
    queryClient.getQueryData<Operation>(queryKeys.operation(id))

  it('события двигают состояние вперёд, поздний ответ не откатывает', () => {
    const queryClient = setup()
    applyOperation(queryClient, operation('op-1', 'cancelling'))
    expect(list(queryClient)?.[0]?.status).toBe('cancelling')
    applyOperation(queryClient, operation('op-1', 'interrupted'))
    expect(list(queryClient)?.[0]?.status).toBe('interrupted')
    expect(detail(queryClient, 'op-1')?.status).toBe('interrupted')

    // Ответ отмены опоздал: ни список, ни карточка не откатываются
    applyOperation(queryClient, operation('op-1', 'cancelling'))
    expect(list(queryClient)?.[0]?.status).toBe('interrupted')
    expect(detail(queryClient, 'op-1')?.status).toBe('interrupted')
  })

  it('новая операция встаёт в начало списка и в кеш карточки', () => {
    const queryClient = setup()
    const submitted = operation('op-2', 'queued')
    applyOperation(queryClient, submitted)
    expect(list(queryClient)?.map((item) => item.id)).toEqual(['op-2', 'op-1'])
    expect(detail(queryClient, 'op-2')).toBe(submitted)
  })
})

describe('слияние с ответом запроса (structuralSharing)', () => {
  it('список с сервера задаёт состав, состояние не откатывается', () => {
    const previous = [
      operation('op-1', 'interrupted'),
      operation('op-2', 'succeeded'),
    ]
    // Сервер уже вытеснил op-2, а по op-1 ответ устарел
    const next = [operation('op-1', 'cancelling'), operation('op-3', 'running')]
    const merged = mergeOperationLists(previous, next)
    expect(merged.map((item) => [item.id, item.status])).toEqual([
      ['op-1', 'interrupted'],
      ['op-3', 'running'],
    ])
    expect(merged[0]).toBe(previous[0])
    expect(mergeOperationLists(undefined, next)).toBe(next)
  })

  it('карточка: устаревший ответ опроса сохраняет прерванное состояние', () => {
    const interrupted = operation('op-1', 'interrupted')
    expect(shareOperation(interrupted, operation('op-1', 'cancelling'))).toBe(
      interrupted,
    )
    expect(shareOperation(undefined, interrupted)).toBe(interrupted)
    // Равная стадия (другой терминальный статус) принимается: состояние исправимо
    expect(shareOperation(interrupted, operation('op-1', 'succeeded'))).toEqual(
      operation('op-1', 'succeeded'),
    )
    // Не операция — данные запроса возвращаются как есть
    expect(shareOperation(interrupted, null)).toBeNull()
    expect(shareOperations([interrupted], [])).toEqual([])
  })
})

describe('waitForOperation (T-3.13.120)', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('терминальную операцию возвращает сразу, не опрашивая ядро', async () => {
    const getOperation = vi.spyOn(api, 'getOperation')
    const done = operation('op-1', 'succeeded')
    await expect(waitForOperation(done)).resolves.toBe(done)
    expect(getOperation).not.toHaveBeenCalled()
  })

  it('операцию по id читает из ядра и ждёт терминальный статус', async () => {
    const getOperation = vi
      .spyOn(api, 'getOperation')
      .mockResolvedValueOnce(operation('op-1', 'running'))
      .mockResolvedValueOnce(operation('op-1', 'succeeded'))
    vi.useFakeTimers()
    const promise = waitForOperation('op-1')
    await vi.advanceTimersByTimeAsync(OPERATION_POLL_MS * 2)
    await expect(promise).resolves.toMatchObject({ status: 'succeeded' })
    expect(getOperation).toHaveBeenCalledTimes(2)
  })

  it('превышение предельного времени — отказ с кодом operation.wait_timeout', async () => {
    vi.spyOn(api, 'getOperation').mockResolvedValue(
      operation('op-1', 'running'),
    )
    vi.useFakeTimers()
    const promise = waitForOperation(operation('op-1', 'running'), {
      timeoutMs: 1000,
    })
    const assertion = expect(promise).rejects.toSatisfy(
      (caught: unknown) =>
        caught instanceof ApiError &&
        caught.status === 504 &&
        caught.body.code === 'operation.wait_timeout',
    )
    await vi.advanceTimersByTimeAsync(1000)
    await assertion
  })

  it('отмена по AbortSignal прекращает ожидание и опрос', async () => {
    const getOperation = vi
      .spyOn(api, 'getOperation')
      .mockResolvedValue(operation('op-1', 'running'))
    const controller = new AbortController()
    const reason = new Error('stop waiting')
    const promise = waitForOperation(operation('op-1', 'running'), {
      signal: controller.signal,
    })
    controller.abort(reason)
    await expect(promise).rejects.toBe(reason)
    expect(getOperation).not.toHaveBeenCalled()

    const alreadyAborted = new AbortController()
    alreadyAborted.abort(reason)
    await expect(
      waitForOperation(operation('op-1', 'running'), {
        signal: alreadyAborted.signal,
      }),
    ).rejects.toBe(reason)
    expect(getOperation).not.toHaveBeenCalled()
  })
})
