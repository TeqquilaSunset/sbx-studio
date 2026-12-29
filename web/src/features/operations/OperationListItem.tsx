// Пункт списка операций (панель и страница списка): значок операции,
// заголовок, текущий шаг с таймером, кольцо прогресса с числами, статус,
// отмена (12.10).

import { useTranslation } from 'react-i18next'

import { toErrorBody } from '@/shared/api'
import type { Operation } from '@/shared/api/contracts'

import { formatClock, formatNumber } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { messageText } from '@/features/shell/message-text'

import { CancelErrorNotice } from './CancelErrorNotice'
import { OperationMark } from './OperationMark'
import { StatusChip } from './status'
import {
  useCancelOperation,
  useNowLive,
  useRepeatOperation,
} from './use-operations'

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
  const repeat = useRepeatOperation()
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
    progress && progress.total ? (progress.done ?? 0) / progress.total : null
  const canCancel =
    operation.cancellable &&
    (operation.status === 'running' || operation.status === 'queued')
  const failure =
    operation.status === 'failed' && operation.error ? operation.error : null
  const repeatable =
    failure !== null &&
    operation.params != null &&
    operation.type !== 'sandbox.remove'
  const repeatError = repeat.error ? toErrorBody(repeat.error) : null

  return (
    <div className="sbx-op-item" data-operation-id={operation.id}>
      <OperationMark status={operation.status} ratio={live ? ratio : null} />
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
        {failure !== null ? (
          <div className="flex min-w-0 flex-col gap-1 pt-1">
            <p className="m-0 text-sm text-danger">
              {messageText(i18n, {
                code: failure.code,
                params: failure.params,
              })}
            </p>
            {failure.technical ? (
              <details className="min-w-0 text-xs">
                <summary className="sbx-muted cursor-pointer">
                  {t('failure.technical')}
                </summary>
                <p className="sbx-mono m-0 mt-1 break-words text-fg-muted">
                  {failure.technical}
                </p>
              </details>
            ) : null}
            {onOpen !== undefined || repeatable ? (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {onOpen !== undefined ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => onOpen(operation.id)}
                  >
                    {t('failure.open')}
                  </Button>
                ) : null}
                {repeatable ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={repeat.isPending}
                    onClick={() => repeat.mutate({ id: operation.id })}
                  >
                    {repeat.isPending ? t('repeat.busy') : t('repeat.button')}
                  </Button>
                ) : null}
              </div>
            ) : null}
            {repeatError !== null ? (
              <p role="alert" className="m-0 text-sm text-danger">
                {messageText(i18n, {
                  code: repeatError.code,
                  params: repeatError.params,
                })}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="flex flex-col items-end gap-2">
        <StatusChip status={operation.status} />
        {canCancel ? (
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
        {cancel.error ? (
          <CancelErrorNotice
            error={cancel.error}
            onDismiss={() => cancel.reset()}
            className="max-w-[320px]"
          />
        ) : null}
      </div>
    </div>
  )
}
