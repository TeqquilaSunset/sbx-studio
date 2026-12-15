// Карточка операции с шагами и журналом (T-1.7.6). Полная доводка экрана —
// WP-1.8 (T-1.8.4); здесь — механизм: сведения, ошибка, шаги, журнал.

import { Link, useParams } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { useOperation } from '@/shared/api/queries'
import { ApiError } from '@/shared/api/client'

import { formatDateTime, formatClock, formatSize } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { ErrorCard, ErrorState, LoadingState } from '@/features/shell/states'
import {
  messageText,
  paramsText,
  queueLabel,
} from '@/features/shell/message-text'
import { StatusChip, StepChip } from '@/features/operations/status'
import { LogViewer } from '@/features/operations/LogViewer'

export function OperationDetailPage() {
  const { id } = useParams({ from: '/operations/$id' })
  const { t, i18n } = useTranslation('operations')
  const locale = useLocale()
  const operation = useOperation(id)

  if (operation.isPending) {
    return <LoadingState label={t('detail.log')} />
  }
  if (operation.isError) {
    if (operation.error instanceof ApiError && operation.error.status === 404) {
      return (
        <div className="flex flex-col gap-3">
          <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
            {t('detail.notFound')}
          </h1>
          <Link to="/operations" className="sbx-nav-item">
            {t('detail.back')}
          </Link>
        </div>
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

  return (
    <article className="flex flex-col gap-4">
      <header className="flex flex-col gap-2">
        <div className="flex items-center gap-3">
          <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
            {messageText(i18n, item.title)}
          </h1>
          <StatusChip status={item.status} />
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

      {(item.steps ?? []).length > 0 ? (
        <section aria-label={t('detail.steps')} className="flex flex-col gap-2">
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
  )
}
