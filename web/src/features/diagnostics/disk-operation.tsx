// Ход операции области «место, скорость, журнал, архив» (пакет 3.6) на
// месте — по образцу DaemonOperationView (T-3.6.1): шаги с состоянием,
// итог, ошибка отправки карточкой. Здесь же — общий блок ошибки «демон
// не работает» с кнопкой запуска демона операцией на месте; после
// запуска «Доктор» перечитывается и с ним запросы области.

import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { ApiError } from '@/shared/api'
import type { ErrorBody } from '@/shared/api/contracts'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { OperationSummary } from '@/features/operations/OperationSummary'
import { Button } from '@/shared/ui/button'

import { DaemonOperationView } from './DaemonOperationView'
import {
  apiErrorBody,
  useDiskOperation,
  useRefreshAfterDiskOperation,
} from './disk-queries'
import { useDaemonAction, useDaemonOperation } from './use-daemon'

/** Тело ошибки отправки: конверт ядра или запасная ошибка API */
function submitErrorBody(error: unknown): ErrorBody {
  if (error instanceof ApiError) return error.body
  return {
    code: 'api.unknown',
    params: {},
    technical: error instanceof Error ? error.message : String(error),
    details: [],
    hints: [],
    output: '',
  }
}

export interface DiskOperationViewProps {
  operationId: string | null
  /** Ошибка отправки операции (операция ещё не создана) */
  submitError?: unknown
  /** Заголовок карточки ошибки отправки */
  failedTitle: ReactNode
  /** Строка «операция идёт»; по умолчанию — failedTitle с многоточием */
  runningText?: ReactNode
  /** Итог успешной операции */
  successText?: ReactNode
  className?: string
}

export function DiskOperationView({
  operationId,
  submitError,
  failedTitle,
  runningText,
  successText,
  className,
}: DiskOperationViewProps) {
  const operation = useDiskOperation(operationId)
  useRefreshAfterDiskOperation(operation.data)
  const data = operation.data

  if (submitError !== undefined && submitError !== null) {
    return (
      <ApiErrorCard
        title={failedTitle}
        error={submitErrorBody(submitError)}
        namespaces={['diagnostics', 'operations', 'common']}
        className={className}
      />
    )
  }
  if (!data || operationId === null) return null

  const running =
    data.status === 'running' ||
    data.status === 'queued' ||
    data.status === 'cancelling'

  return (
    <div className="flex flex-col gap-2">
      {running ? (
        <p className="m-0 text-sm text-fg-muted" role="status">
          {runningText ?? failedTitle}…
        </p>
      ) : null}
      <OperationSummary
        className={className}
        operation={data}
        successText={data.status === 'succeeded' ? successText : undefined}
      />
    </div>
  )
}

/**
 * Блок ошибки «демон sbx не работает» (503 daemon.not_running): текст
 * ошибки и кнопка «Запустить демон» — операция `system.daemon.start`
 * на месте (T-3.6.1); после успеха «Доктор» перечитывается, а с ним
 * и запросы области.
 */
export function DaemonNotRunningBlock({
  title,
  error,
}: {
  title: ReactNode
  error: unknown
}) {
  const { t } = useTranslation('diagnostics')
  const [opId, setOpId] = useState<string | null>(null)
  const submit = useDaemonAction()
  // Опрос операции держит кеш свежим; ход показывается ниже
  useDaemonOperation(opId)

  const body = apiErrorBody(error)
  if (body === null) return null

  return (
    <div className="flex flex-col items-start gap-2">
      <ApiErrorCard
        title={title}
        error={body}
        namespaces={['diagnostics', 'common']}
      />
      <Button
        variant="primary"
        size="sm"
        disabled={submit.isPending}
        onClick={() =>
          submit.mutate('start', {
            onSuccess: (op) => setOpId(op.id),
          })
        }
      >
        {t('health.action.start_daemon')}
      </Button>
      <DaemonOperationView
        operationId={opId}
        action="start"
        submitError={submit.error}
      />
    </div>
  )
}
