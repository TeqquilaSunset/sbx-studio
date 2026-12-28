// Шаг мастера «SSH-доступ к песочницам» (FR-ONB-10, SC-23): необязательный
// шаг. Состояние — настроено, не настроено или неизвестно; настройка —
// операция `system.ssh_setup`, отмена — `system.ssh_remove` с подтверждением.
// После успеха живые факты шага перечитываются.

import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckCircle2 } from 'lucide-react'

import { isActiveOperationStatus } from '@/shared/api'
import type { ErrorBody, OnboardingStepView } from '@/shared/api/contracts'
import type { OnboardingStepId } from '@/shared/api/domains/onboarding'
import { OperationSummary } from '@/features/operations/OperationSummary'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { StatusBadge } from '@/shared/ui/status-badge'

import { readSshData, toErrorBody } from './model'
import { StepErrorCard } from './StepErrorCard'
import {
  useOnboardingOperation,
  useRefreshOnboardingEnvironment,
  useRemoveOnboardingSsh,
  useSetupOnboardingSsh,
} from './use-onboarding'

export interface SshStepProps {
  step: OnboardingStepView
  onDone: (stepId: OnboardingStepId) => void
}

type SshAction = 'setup' | 'remove'

export function SshStep({ step, onDone }: SshStepProps) {
  const { t } = useTranslation('onboarding')
  const { configured } = readSshData(step.data)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [operationId, setOperationId] = useState<string | null>(null)
  const [action, setAction] = useState<SshAction>('setup')
  const [refreshError, setRefreshError] = useState<ErrorBody | null>(null)
  const setup = useSetupOnboardingSsh()
  const remove = useRemoveOnboardingSsh()
  const { mutateAsync: refreshEnvironment } = useRefreshOnboardingEnvironment()
  const operation = useOnboardingOperation(operationId)
  const handledRef = useRef<string | null>(null)

  const currentOperation = operation.data
  const refreshAfter = useCallback(
    (wasSetup: boolean) => {
      setRefreshError(null)
      // Сначала перечитываем живые факты, затем отмечаем шаг выполненным:
      // ответ отметки шага несёт уже свежие факты и не перекроет их старыми.
      void refreshEnvironment()
        .then(() => {
          if (wasSetup) onDone('ssh')
        })
        .catch((error: unknown) => {
          setRefreshError(toErrorBody(error))
        })
    },
    [onDone, refreshEnvironment],
  )
  useEffect(() => {
    if (!currentOperation || currentOperation.id !== operationId) return
    if (currentOperation.status !== 'succeeded') return
    if (handledRef.current === currentOperation.id) return
    handledRef.current = currentOperation.id
    refreshAfter(action === 'setup')
  }, [currentOperation, operationId, action, refreshAfter])

  const submitErrorSource = action === 'remove' ? remove.error : setup.error
  const submitError = submitErrorSource ? toErrorBody(submitErrorSource) : null
  const operationQueryError = operation.isError
    ? toErrorBody(operation.error)
    : null
  const submitPending = setup.isPending || remove.isPending
  const running =
    submitPending ||
    (currentOperation !== undefined &&
      isActiveOperationStatus(currentOperation.status))

  const startSetup = () => {
    setAction('setup')
    setOperationId(null)
    setup.mutate(undefined, { onSuccess: (op) => setOperationId(op.id) })
  }

  const startRemove = () => {
    setConfirmOpen(false)
    setAction('remove')
    setOperationId(null)
    remove.mutate(undefined, { onSuccess: (op) => setOperationId(op.id) })
  }

  const successText =
    currentOperation?.status === 'succeeded'
      ? t(action === 'remove' ? 'ssh.successRemove' : 'ssh.successSetup')
      : undefined

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2" role="status">
        <StatusBadge tone="neutral" variant="pill">
          {t('ssh.optional')}
        </StatusBadge>
        <span className="sbx-muted text-sm">{t('ssh.stateLabel')}</span>
        <StatusBadge
          tone={configured === true ? 'success' : 'neutral'}
          variant="pill"
        >
          {configured === true
            ? t('ssh.configured')
            : configured === false
              ? t('ssh.notConfigured')
              : t('ssh.unknown')}
        </StatusBadge>
      </div>
      <p className="m-0 max-w-2xl text-md">{t('ssh.intro')}</p>
      <p className="sbx-muted m-0 max-w-2xl text-sm">{t('ssh.what')}</p>
      <p className="m-0 text-sm">{t('ssh.connect')}</p>
      <p className="sbx-muted m-0 text-sm">{t('ssh.experimental')}</p>
      {configured === true ? (
        <>
          <p
            className="m-0 flex items-center gap-2 text-md text-success"
            role="status"
          >
            <CheckCircle2 size={16} aria-hidden />
            {t('ssh.ok')}
          </p>
          <div>
            <Button
              variant="secondary"
              disabled={running}
              loading={remove.isPending}
              onClick={() => setConfirmOpen(true)}
            >
              {t('actions.removeSsh')}
            </Button>
          </div>
        </>
      ) : (
        <div>
          <Button
            variant="primary"
            disabled={running}
            loading={setup.isPending}
            onClick={startSetup}
          >
            {t('actions.setupSsh')}
          </Button>
        </div>
      )}
      {running ? (
        <p className="m-0 text-sm text-fg-muted" role="status">
          {t(action === 'remove' ? 'ssh.runningRemove' : 'ssh.runningSetup')}
        </p>
      ) : null}
      {submitError ? (
        <StepErrorCard
          title={t(
            action === 'remove' ? 'ssh.failedRemove' : 'ssh.failedSetup',
          )}
          error={submitError}
          onRetry={action === 'remove' ? startRemove : startSetup}
        />
      ) : null}
      {operationQueryError ? (
        <StepErrorCard
          title={t(
            action === 'remove' ? 'ssh.failedRemove' : 'ssh.failedSetup',
          )}
          error={operationQueryError}
          onRetry={() => void operation.refetch()}
        />
      ) : null}
      {refreshError ? (
        <StepErrorCard
          title={t('ssh.refreshFailed')}
          error={refreshError}
          onRetry={() => refreshAfter(action === 'setup')}
        />
      ) : null}
      {currentOperation ? (
        <OperationSummary
          operation={currentOperation}
          successText={successText}
        />
      ) : null}
      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={startRemove}
        title={t('ssh.confirmTitle')}
        description={t('ssh.confirmText')}
        consequences={[t('ssh.confirmConsequence')]}
        keeps={[t('ssh.confirmKeep')]}
        confirmLabel={t('ssh.confirm')}
        cancelLabel={t('actions.cancel')}
      />
    </div>
  )
}
