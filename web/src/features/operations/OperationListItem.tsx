// Пункт списка операций (панель и страница списка): заголовок, текущий шаг
// с таймером, кольцо прогресса с числами, статус, отмена (12.10).

import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { api, queryKeys } from '@/shared/api'
import type { Operation } from '@/shared/api/contracts'

import { formatClock, formatNumber } from '@/shared/lib/format'
import { messageText } from '@/features/shell/states'

import { ProgressRing } from './ProgressRing'
import { StatusChip } from './status'

/** Текущее время, обновляющееся раз в секунду, пока нужно */
export function useNowLive(intervalMs: number, active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs, active])
  return now
}

export function useCancelOperation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.cancelOperation(id),
    onSuccess: (operation) => {
      queryClient.setQueryData(queryKeys.operation(operation.id), operation)
      queryClient.setQueryData<Operation[]>(queryKeys.operations, (list) =>
        list?.map((item) => (item.id === operation.id ? operation : item)),
      )
    },
  })
}

export function OperationListItem({
  operation,
  onOpen,
}: {
  operation: Operation
  /** Открыть журнал операции; если не задан — список только показывает */
  onOpen?: (id: string) => void
}) {
  const { t, i18n } = useTranslation('operations')
  const cancel = useCancelOperation()
  const title = messageText(i18n, operation.title)
  const live =
    operation.status === 'running' || operation.status === 'cancelling'
  const now = useNowLive(1_000, live)

  const currentStep = (operation.steps ?? []).find(
    (step) => step.status === 'running',
  )
  const stepDuration =
    currentStep !== undefined && currentStep.startedAt != null
      ? formatClock((now - new Date(currentStep.startedAt).getTime()) / 1000)
      : null
  const totalDuration =
    operation.startedAt != null && live
      ? formatClock((now - new Date(operation.startedAt).getTime()) / 1000)
      : operation.startedAt != null && operation.finishedAt != null
        ? formatClock(
            (new Date(operation.finishedAt).getTime() -
              new Date(operation.startedAt).getTime()) /
              1000,
          )
        : null

  const progress = operation.progress
  const ratio =
    progress && progress.total
      ? (progress.done ?? 0) / progress.total
      : null

  return (
    <div className="sbx-op-item" data-operation-id={operation.id}>
      <span style={{ color: 'var(--accent, #1a56b8)' }} aria-hidden="true">
        <ProgressRing
          ratio={live ? ratio : null}
          indeterminate={live && ratio === null}
        />
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        {onOpen ? (
          <button
            type="button"
            className="sbx-op-title sbx-btn-reset"
            onClick={() => onOpen(operation.id)}
            aria-label={t('openLog', { name: title })}
          >
            {title}
          </button>
        ) : (
          <span className="sbx-op-title">{title}</span>
        )}
        {operation.object ? (
          <span className="sbx-op-sub sbx-mono sbx-muted">
            {operation.object}
          </span>
        ) : null}
        {currentStep !== undefined && currentStep.startedAt != null ? (
          <span className="sbx-op-sub sbx-muted">
            {messageText(i18n, currentStep.title)}
            {stepDuration ? (
              <span className="sbx-mono"> · {stepDuration}</span>
            ) : null}
          </span>
        ) : null}
        {progress ? (
          <span className="sbx-op-sub sbx-mono">
            {formatNumber(progress.done ?? 0, { lang: i18n.language })}/
            {formatNumber(progress.total ?? 0, { lang: i18n.language })}{' '}
            {progress.unit}
            {progress.rate != null
              ? ` · ${formatNumber(progress.rate, { lang: i18n.language, maximumFractionDigits: 1 })} ${t('log.rateUnit', { unit: progress.unit ?? '' })}`
              : ''}
          </span>
        ) : null}
        {totalDuration ? (
          <span className="sbx-op-sub sbx-subtle sbx-mono">
            {totalDuration}
          </span>
        ) : null}
      </div>
      <div className="flex flex-col items-end gap-2">
        <StatusChip status={operation.status} />
        {operation.cancellable && operation.status === 'running' ? (
          <button
            type="button"
            className="sbx-btn sbx-btn--danger"
            onClick={() => cancel.mutate(operation.id)}
            disabled={cancel.isPending && cancel.variables === operation.id}
            aria-label={t('cancelAria', { name: title })}
          >
            {cancel.isPending && cancel.variables === operation.id
              ? t('cancelBusy')
              : t('cancel')}
          </button>
        ) : null}
      </div>
    </div>
  )
}
