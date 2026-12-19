// Ход операции действия над демоном (T-3.6.1, FR-DIA-07): шаги с состоянием
// и итог — общее представление для баннера окружения, строки «Доктора» и
// блока демона на /diagnostics. После завершения здоровье перечитывается.

import { useTranslation } from 'react-i18next'

import { ApiError } from '@/shared/api'
import type { ErrorBody } from '@/shared/api/contracts'
import type { DaemonAction } from '@/shared/api/domains/diagnostics'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { OperationSummary } from '@/features/operations/OperationSummary'

import {
  useDaemonOperation,
  useRefreshAfterDaemonOperation,
} from './use-daemon'

export interface DaemonOperationViewProps {
  operationId: string | null
  action: DaemonAction
  /** Ошибка отправки действия (операция ещё не создана) */
  submitError?: unknown
  className?: string
}

function submitErrorBody(error: unknown): ErrorBody | null {
  return error instanceof ApiError ? error.body : null
}

export function DaemonOperationView({
  operationId,
  action,
  submitError,
  className,
}: DaemonOperationViewProps) {
  const { t } = useTranslation('diagnostics')
  const operation = useDaemonOperation(operationId)
  useRefreshAfterDaemonOperation(operation.data)
  const data = operation.data

  const error = submitErrorBody(submitError)
  if (error !== null) {
    return (
      <ApiErrorCard
        title={t(`daemon.failed${capitalize(action)}`)}
        error={error}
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
          {t(`daemon.running${capitalize(action)}`)}
        </p>
      ) : null}
      <OperationSummary
        className={className}
        operation={data}
        successText={
          data.status === 'succeeded'
            ? t(`daemon.success${capitalize(action)}`)
            : undefined
        }
      />
    </div>
  )
}

/** Ключ словаря строится из действия: Start/Restart/Stop с заглавной */
function capitalize(action: DaemonAction): string {
  return action.charAt(0).toUpperCase() + action.slice(1)
}
