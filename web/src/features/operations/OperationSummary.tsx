// Панель шагов и результата операции (FR-GEN-01/02): заголовок по коду,
// статус, шаги с подписями из словаря и пояснениями известных случаев
// (сертификат: издатель ещё не доверен; перезапуск сервера агента пропущен).
// Ошибка операции показывается общей карточкой из трёх частей.

import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { TriangleAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import type { Operation, OperationStep } from '@/shared/api/contracts'
import { messageText } from '@/features/shell/message-text'
import { ErrorCard } from '@/features/shell/states'
import { StatusChip, StepChip } from '@/features/operations/status'

export interface OperationSummaryProps {
  operation: Operation
  /** Итог успешной операции: одна фраза с результатом */
  successText?: ReactNode
  /** Дополнительное пояснение шага (например, предупреждение экрана) */
  stepNote?: (step: OperationStep) => ReactNode
  className?: string
}

export function OperationSummary({
  operation,
  successText,
  stepNote,
  className,
}: OperationSummaryProps) {
  const { t, i18n } = useTranslation(['operations', 'certificates'])
  const steps = operation.steps ?? []

  const defaultNote = (step: OperationStep): ReactNode => {
    if (step.id === 'verify' && step.detail?.issuerTrusted === false) {
      return (
        <span className="inline-flex items-start gap-1.5 text-warning">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 flex-none" />
          <span>{t('certificates:sandboxTab.issuerNotTrusted')}</span>
        </span>
      )
    }
    if (
      step.id === 'restart' &&
      step.detail?.reason === 'agent_restart_unverified'
    ) {
      return t('certificates:sandboxTab.restartSkipped')
    }
    return null
  }

  return (
    <section
      aria-label={messageText(i18n, operation.title)}
      className={
        className ??
        'flex max-w-3xl flex-col gap-2 rounded-sm border border-border p-3'
      }
    >
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">
          {messageText(i18n, operation.title)}
        </span>
        <StatusChip status={operation.status} />
        <Link
          to="/operations/$id"
          params={{ id: operation.id }}
          className="text-sm underline underline-offset-2 hover:text-fg-muted"
        >
          {t('operations:detail.errorOpenLog')}
        </Link>
      </div>
      {steps.length > 0 ? (
        <ol
          aria-label={t('operations:detail.steps')}
          className="m-0 flex list-none flex-col gap-1 p-0"
        >
          {steps.map((step) => {
            const note = stepNote?.(step) ?? defaultNote(step)
            return (
              <li key={step.id} className="flex flex-col gap-1 text-sm">
                <span className="flex flex-wrap items-center gap-2">
                  <StepChip status={step.status} />
                  <span>{messageText(i18n, step.title)}</span>
                </span>
                {note ? (
                  <span className="text-sm text-fg-muted">{note}</span>
                ) : null}
              </li>
            )
          })}
        </ol>
      ) : null}
      {operation.status === 'failed' && operation.error ? (
        <ErrorCard error={operation.error} />
      ) : null}
      {operation.status === 'succeeded' && successText ? (
        <p role="status" className="m-0 text-sm text-success">
          {successText}
        </p>
      ) : null}
    </section>
  )
}
