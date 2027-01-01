// Карточка операции с шагами и журналом (T-1.7.6). Полная доводка экрана —
// WP-1.8 (T-1.8.4); здесь — механизм: сведения, ошибка, шаги, журнал.

import { useState } from 'react'
import { useNavigate, useParams } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { isTerminalOperationStatus, toErrorBody } from '@/shared/api'
import { useOperation } from '@/shared/api/queries'
import { ApiError } from '@/shared/api/client'

import { formatDateTime, formatClock, formatSize } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { useBackAction } from '@/features/shell/use-back-action'
import {
  ErrorCard,
  ErrorState,
  LoadingState,
  NotFoundState,
} from '@/features/shell/states'
import {
  messageText,
  paramsText,
  queueLabel,
} from '@/features/shell/message-text'
import { StatusChip, StepChip } from '@/features/operations/status'
import { LogViewer } from '@/features/operations/LogViewer'
import { CancelErrorNotice } from '@/features/operations/CancelErrorNotice'
import {
  useCancelOperation,
  useRepeatOperation,
} from '@/features/operations/use-operations'

export function OperationDetailPage() {
  const { id } = useParams({ from: '/operations/$id' })
  const { t, i18n } = useTranslation('operations')
  const locale = useLocale()
  const operation = useOperation(id)
  const navigate = useNavigate()
  const repeat = useRepeatOperation()
  const cancel = useCancelOperation()
  const backAction = useBackAction({
    to: '/operations',
    label: t('detail.back'),
  })
  const [confirmRemove, setConfirmRemove] = useState(false)

  if (operation.isPending) {
    return <LoadingState label={t('detail.log')} />
  }
  if (operation.isError) {
    if (operation.error instanceof ApiError && operation.error.status === 404) {
      return (
        <NotFoundState
          title={t('detail.notFound')}
          action={
            <Button variant="secondary" onClick={backAction.go}>
              {backAction.label}
            </Button>
          }
        />
      )
    }
    return (
      <ErrorState
        error={operation.error}
        retry={() => void operation.refetch()}
      />
    )
  }

  const item = operation.data
  const duration =
    item.startedAt != null
      ? formatClock(
          (new Date(item.finishedAt ?? new Date().toISOString()).getTime() -
            new Date(item.startedAt).getTime()) /
            1000,
        )
      : null
  const terminal = isTerminalOperationStatus(item.status)
  const canRepeat = terminal && item.params != null
  const canCancel =
    item.cancellable && (item.status === 'running' || item.status === 'queued')
  const repeatError = repeat.error ? toErrorBody(repeat.error) : null

  const submitRepeat = (confirmName?: string) => {
    repeat.mutate(
      { id: item.id, confirmName },
      {
        onSuccess: (next) => {
          setConfirmRemove(false)
          void navigate({ to: '/operations/$id', params: { id: next.id } })
        },
      },
    )
  }

  const onRepeat = () => {
    if (item.type === 'sandbox.remove') {
      setConfirmRemove(true)
      return
    }
    submitRepeat()
  }

  return (
    <>
      <article className="flex flex-col gap-4">
        <header className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
              {messageText(i18n, item.title)}
            </h1>
            <StatusChip status={item.status} />
            {item.status === 'cancelling' ? (
              <span role="status" className="sbx-muted text-sm">
                {t('detail.cancelling')}
              </span>
            ) : null}
            {canCancel || canRepeat ? (
              <div className="ml-auto flex items-center gap-2">
                {canCancel ? (
                  <Button
                    variant="destructive"
                    loading={cancel.isPending && cancel.variables === item.id}
                    onClick={() => cancel.mutate(item.id)}
                  >
                    {cancel.isPending && cancel.variables === item.id
                      ? t('cancelBusy')
                      : t('cancel')}
                  </Button>
                ) : null}
                {canRepeat ? (
                  <Button
                    variant="secondary"
                    loading={repeat.isPending}
                    onClick={onRepeat}
                  >
                    {repeat.isPending ? t('repeat.busy') : t('repeat.button')}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            {item.object ? (
              <>
                <dt className="sbx-muted">{t('detail.object')}</dt>
                <dd className="sbx-mono m-0">{item.object}</dd>
              </>
            ) : null}
            {item.queueClass ? (
              <>
                <dt className="sbx-muted">{t('detail.queue')}</dt>
                <dd className="m-0">{queueLabel(i18n, item.queueClass)}</dd>
              </>
            ) : null}
            {item.startedAt ? (
              <>
                <dt className="sbx-muted">{t('detail.started')}</dt>
                <dd className="sbx-mono m-0">
                  {formatDateTime(new Date(item.startedAt), { lang: locale })}
                </dd>
              </>
            ) : null}
            {item.finishedAt ? (
              <>
                <dt className="sbx-muted">{t('detail.finished')}</dt>
                <dd className="sbx-mono m-0">
                  {formatDateTime(new Date(item.finishedAt), { lang: locale })}
                </dd>
              </>
            ) : null}
            {duration !== null ? (
              <>
                <dt className="sbx-muted">{t('detail.duration')}</dt>
                <dd className="sbx-mono m-0">{duration}</dd>
              </>
            ) : null}
            {item.logSize > 0 ? (
              <>
                <dt className="sbx-muted">{t('log.download')}</dt>
                <dd className="sbx-mono m-0">
                  {formatSize(item.logSize, { lang: locale })}
                </dd>
              </>
            ) : null}
          </dl>
        </header>

        {item.error ? (
          <ErrorCard error={item.error} logLink={{ href: '#operation-log' }} />
        ) : null}
        {repeatError ? <ErrorCard error={repeatError} /> : null}
        {cancel.error ? (
          <CancelErrorNotice
            error={cancel.error}
            onDismiss={() => cancel.reset()}
          />
        ) : null}

        {(item.steps ?? []).length > 0 ? (
          <section
            aria-label={t('detail.steps')}
            className="flex flex-col gap-2"
          >
            <h2 className="m-0 text-sm font-medium">{t('detail.steps')}</h2>
            <ol className="m-0 flex list-none flex-col gap-1 p-0">
              {(item.steps ?? []).map((step) => (
                <li key={step.id} className="flex items-center gap-2 text-sm">
                  <StepChip status={step.status} />
                  <span>{messageText(i18n, step.title)}</span>
                  {step.startedAt != null && step.finishedAt != null ? (
                    <span className="sbx-mono sbx-subtle">
                      {formatClock(
                        (new Date(step.finishedAt).getTime() -
                          new Date(step.startedAt).getTime()) /
                          1000,
                      )}
                    </span>
                  ) : null}
                  {step.detail && Object.keys(step.detail).length > 0 ? (
                    <span className="sbx-muted">{paramsText(step.detail)}</span>
                  ) : null}
                </li>
              ))}
            </ol>
          </section>
        ) : null}

        <section
          id="operation-log"
          aria-label={t('detail.log')}
          className="flex scroll-mt-4 flex-col gap-2"
        >
          <h2 className="m-0 text-sm font-medium">{t('detail.log')}</h2>
          <LogViewer operationId={id} />
        </section>
      </article>
      <ConfirmDialog
        open={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        onConfirm={() => submitRepeat(item.object ?? '')}
        title={t('repeat.removeTitle', { name: item.object ?? '' })}
        description={t('repeat.removeText', { name: item.object ?? '' })}
        destructive
        requireName={item.object ?? ''}
        nameLabel={t('repeat.confirmNameLabel')}
        consequences={[
          t('repeat.removeConsequence', { name: item.object ?? '' }),
        ]}
        confirmLabel={t('repeat.confirm')}
      />
    </>
  )
}
