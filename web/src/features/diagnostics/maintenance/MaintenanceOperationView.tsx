// Ход операции обслуживания (T-3.6.5, T-3.6.8, T-3.6.6): статус, шаги с
// итогом; после обновления — новые версии из detail шага verify; ошибка
// подачи `daemon.not_running` у обновления — карточка с кнопкой запуска
// демона (образец T-3.6.1) и ходом этой операции.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ApiError } from '@/shared/api'
import type { ErrorBody, Operation } from '@/shared/api/contracts'
import { DaemonOperationView } from '@/features/diagnostics/DaemonOperationView'
import { useDaemonAction } from '@/features/diagnostics/use-daemon'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { OperationSummary } from '@/features/operations/OperationSummary'
import { Button } from '@/shared/ui/button'

import {
  useMaintenanceOperation,
  useRefreshAfterMaintenanceOperation,
  type MaintenanceAction,
} from './use-maintenance'

export interface MaintenanceOperationViewProps {
  operationId: string | null
  action: MaintenanceAction
  /** Ошибка отправки действия (операция ещё не создана) */
  submitError?: unknown
  className?: string
}

function submitErrorBody(error: unknown): ErrorBody | null {
  return error instanceof ApiError ? error.body : null
}

/** Версии sbx из detail шага verify операции system.update */
function updateVersions(operation: Operation): {
  clientVersion: string
  serverVersion: string
} | null {
  const verify = operation.steps?.find((step) => step.id === 'verify')
  const client = verify?.detail?.clientVersion
  const server = verify?.detail?.serverVersion
  if (typeof client !== 'string' || typeof server !== 'string') return null
  return { clientVersion: client, serverVersion: server }
}

/** Ошибка подачи обновления без работающего демона: карточка с запуском */
function UpdateDaemonDown({
  error,
  title,
}: {
  error: ErrorBody
  title: string
}) {
  const { t } = useTranslation('diagnostics')
  const start = useDaemonAction()
  const [startId, setStartId] = useState<string | null>(null)
  return (
    <div className="flex flex-col gap-2">
      <ApiErrorCard
        title={title}
        error={error}
        namespaces={['diagnostics', 'operations', 'common']}
      />
      <p className="sbx-muted m-0 text-md">
        {t('maintenance.update.startDaemonHint')}
      </p>
      <div>
        <Button
          variant="primary"
          size="sm"
          disabled={start.isPending}
          onClick={() => {
            start.mutate('start', {
              onSuccess: (operation) => setStartId(operation.id),
            })
          }}
        >
          {t('health.action.start_daemon')}
        </Button>
      </div>
      {startId !== null ? (
        <DaemonOperationView
          operationId={startId}
          action="start"
          submitError={start.error}
        />
      ) : null}
    </div>
  )
}

export function MaintenanceOperationView({
  operationId,
  action,
  submitError,
  className,
}: MaintenanceOperationViewProps) {
  const { t } = useTranslation('diagnostics')
  const operation = useMaintenanceOperation(operationId)
  useRefreshAfterMaintenanceOperation(operation.data)
  const data = operation.data

  const error = submitErrorBody(submitError)
  if (error !== null) {
    const title = t(`maintenance.${action}.failed`)
    if (action === 'update' && error.code === 'daemon.not_running') {
      return <UpdateDaemonDown error={error} title={title} />
    }
    return (
      <ApiErrorCard
        title={title}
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

  const succeeded = data.status === 'succeeded'
  const versions =
    action === 'update' && succeeded ? updateVersions(data) : null

  return (
    <div className="flex flex-col gap-2">
      {running ? (
        <p className="m-0 text-sm text-fg-muted" role="status">
          {t(`maintenance.${action}.running`)}
        </p>
      ) : null}
      <OperationSummary
        className={className}
        operation={data}
        successText={succeeded ? t(`maintenance.${action}.success`) : undefined}
      />
      {versions !== null ? (
        <p role="status" className="m-0 text-sm text-success">
          {t('maintenance.update.successVersions', versions)}
        </p>
      ) : null}
    </div>
  )
}
