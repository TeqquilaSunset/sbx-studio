// Вкладка «Провайдер» карточки песочницы (SC-06, FR-PRV-04, T-2.7.13):
// активный провайдер и провайдер образа, ключ песочницы, выбор кандидата
// и переключение операцией provider.switch без пересборки (сервер агента
// подхватывает конфигурацию сам), возврат к провайдеру образа ({name: null});
// смена — действие второго класса, идёт после подтверждения диалогом.
// Остановленная песочница не поднимается; агент не opencode и сломанная
// конфигурация объясняются; в демо действия скрыты с пояснением.

import { useState, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { TriangleAlert } from 'lucide-react'

import { ApiError, api, applyOperation } from '@/shared/api'
import type {
  ErrorBody,
  Operation,
  OperationStep,
} from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import { useSandboxOperation } from '@/features/sandboxes/use-sandboxes-actions'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { OperationSummary } from '@/features/operations/OperationSummary'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { ErrorCard, LoadingState } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Field } from '@/shared/ui/field'
import { Select } from '@/shared/ui/select'

import {
  providerListKey,
  sandboxProviderKey,
  useProviderCards,
  useSandboxProvider,
} from './use-providers'

const ISSUE_NAMESPACES = ['providers', 'common']

function toErrorBody(error: unknown): ErrorBody {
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

export interface SandboxProviderTabProps {
  sandbox: string
  state: string
}

export function SandboxProviderTab({
  sandbox,
  state,
}: SandboxProviderTabProps) {
  const { t } = useTranslation(['providers', 'common'])
  const queryClient = useQueryClient()
  const demo = useSystemStatus().data?.demo === true
  const stopped = state !== '' && state !== 'running'
  const query = useSandboxProvider(sandbox)
  const providerCards = useProviderCards()

  const [chosen, setChosen] = useState('')
  const [operation, setOperation] = useState<Operation | null>(null)
  const [action, setAction] = useState<{ name: string | null } | null>(null)
  const [actionError, setActionError] = useState<ErrorBody | null>(null)
  // Смена провайдера — действие второго класса (NFR-SEC-09): сначала подтверждение.
  const [confirmTarget, setConfirmTarget] = useState<{
    name: string | null
  } | null>(null)

  const tracked = useSandboxOperation(operation, () => {
    void queryClient.invalidateQueries({
      queryKey: sandboxProviderKey(sandbox),
    })
    void queryClient.invalidateQueries({ queryKey: providerListKey })
  })

  const mutation = useMutation({
    mutationFn: (name: string | null) => api.switchProvider(sandbox, name),
    onSuccess: (next, name) => {
      applyOperation(queryClient, next)
      setOperation(next)
      setAction({ name })
      setActionError(null)
    },
    onError: (error, name) => {
      setOperation(null)
      setAction({ name })
      setActionError(toErrorBody(error))
    },
  })

  if (query.isPending) {
    return <LoadingState label={t('sandboxTab.loading')} />
  }
  if (query.isError) {
    if (
      query.error instanceof ApiError &&
      query.error.status === 503 &&
      query.error.body.code === 'system.no_sbx'
    ) {
      return <EnvironmentNotice kind="no_sbx" />
    }
    if (query.error instanceof ApiError) {
      return (
        <div className="flex flex-col items-start gap-2">
          <ErrorCard error={query.error.body} />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void query.refetch()}
          >
            {t('common:actions.retry')}
          </Button>
        </div>
      )
    }
    return (
      <div className="flex flex-col items-start gap-2">
        <p role="alert" className="m-0 text-sm text-danger">
          {t('sandboxTab.loadFailed')}
        </p>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void query.refetch()}
        >
          {t('common:actions.retry')}
        </Button>
      </div>
    )
  }

  const data = query.data
  const candidates = data.candidates ?? []
  const current = data.current ?? null
  const image = data.image ?? null
  const keyEnv = data.keyEnv ?? null
  const cards = providerCards.data ?? []
  const defaultChoice =
    candidates.find((name) => name !== current) ?? candidates[0] ?? ''
  const choice = candidates.includes(chosen) ? chosen : defaultChoice
  const selectedCard = cards.find((card) => card.name === choice)
  const selectedSecretEnv = selectedCard?.secretEnv ?? null
  const keyWarning = selectedSecretEnv !== null && selectedSecretEnv !== keyEnv
  const canShowControls = !demo && data.agentSupported
  const busy = mutation.isPending || tracked.active
  const controlsDisabled = stopped || busy
  const currentOperation = tracked.current ?? operation
  const successText =
    currentOperation?.status === 'succeeded' && action !== null
      ? action.name === null
        ? t('sandboxTab.switchSuccessImage', { sandbox })
        : t('sandboxTab.switchSuccess', {
            name: action.name,
            sandbox,
          })
      : undefined

  const stepNote = (step: OperationStep): ReactNode => {
    if (step.id === 'check' && step.detail?.changed === false) {
      return t('sandboxTab.steps.unchanged')
    }
    if (step.id === 'config' && step.detail?.removed === true) {
      return t('sandboxTab.steps.removed')
    }
    if (step.id === 'verify' && typeof step.detail?.reason === 'string') {
      if (step.detail.reason === 'no_provider') {
        return t('sandboxTab.steps.verifyNoProvider')
      }
      if (step.detail.reason === 'no_models') {
        return t('sandboxTab.steps.verifyNoModels')
      }
    }
    return null
  }

  const activeText =
    current !== null ? (
      <span className="sbx-mono">{current}</span>
    ) : image !== null ? (
      <span>{t('sandboxTab.activeImageProvider', { name: image })}</span>
    ) : (
      <span className="sbx-muted">{t('sandboxTab.activeNone')}</span>
    )

  const revertDisabled =
    !canShowControls ||
    controlsDisabled ||
    (current === null && !data.configBroken)

  const runSwitch = () => {
    const target = confirmTarget
    setConfirmTarget(null)
    if (target === null) return
    setActionError(null)
    mutation.mutate(target.name)
  }

  const confirmDescription =
    confirmTarget !== null && confirmTarget.name !== null
      ? t('sandboxTab.confirmSwitch', { name: confirmTarget.name })
      : image !== null
        ? t('sandboxTab.confirmRevert', { name: image })
        : t('sandboxTab.confirmRevertNone')

  const confirmConsequences =
    confirmTarget === null
      ? []
      : [
          sandbox.trim() !== ''
            ? t('sandboxTab.confirmSandbox', { sandbox })
            : t('sandboxTab.confirmGeneric'),
          ...(confirmTarget.name !== null &&
          keyWarning &&
          selectedSecretEnv !== null
            ? [
                t('sandboxTab.keyWarning', {
                  provider: confirmTarget.name,
                  env: selectedSecretEnv,
                  sandbox,
                }),
              ]
            : []),
        ]

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-lg font-medium">{t('sandboxTab.title')}</h2>
        <p className="sbx-muted m-0 max-w-[70ch] text-sm">
          {t('sandboxTab.intro')}
        </p>
      </div>

      {stopped ? (
        <p role="status" className="sbx-muted m-0 max-w-[70ch] text-md">
          {t('sandboxTab.stopped', { name: sandbox })}
        </p>
      ) : null}
      {demo ? (
        <p role="status" className="sbx-muted m-0 max-w-[70ch] text-md">
          {t('sandboxTab.demo')}
        </p>
      ) : null}
      {!data.agentSupported ? (
        <p role="status" className="sbx-muted m-0 max-w-[70ch] text-md">
          {t('sandboxTab.agentUnsupported', { sandbox })}
        </p>
      ) : null}
      {data.configBroken ? (
        <div
          role="status"
          className="flex max-w-[70ch] items-start gap-2 rounded-xs border border-warning bg-surface px-3 py-2 text-sm text-warning"
        >
          <TriangleAlert aria-hidden className="mt-0.5 size-4 flex-none" />
          <span>{t('sandboxTab.configBroken')}</span>
        </div>
      ) : null}

      <dl className="m-0 grid max-w-2xl grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt className="sbx-muted">{t('sandboxTab.activeLabel')}</dt>
        <dd className="m-0">{activeText}</dd>
        <dt className="sbx-muted">{t('sandboxTab.imageProviderLabel')}</dt>
        <dd className="m-0">
          {image !== null ? (
            <span className="sbx-mono">{image}</span>
          ) : (
            <span className="sbx-muted">
              {t('sandboxTab.imageProviderNone')}
            </span>
          )}
        </dd>
        <dt className="sbx-muted">{t('sandboxTab.keyLabel')}</dt>
        <dd className="m-0">
          {keyEnv !== null && keyEnv !== '' ? (
            <span className="sbx-mono">{keyEnv}</span>
          ) : (
            <span className="sbx-muted">{t('sandboxTab.keyNotRequired')}</span>
          )}
        </dd>
      </dl>

      <p className="sbx-muted m-0 max-w-[70ch] text-sm">
        {t('sandboxTab.noRestartHint')}
      </p>

      {candidates.length === 0 ? (
        <p className="sbx-muted m-0 max-w-[70ch] text-sm">
          {t('sandboxTab.candidatesEmpty')}
        </p>
      ) : (
        <div className="flex max-w-2xl flex-col gap-3">
          {canShowControls ? (
            <Field
              label={t('sandboxTab.candidateLabel')}
              hint={t('sandboxTab.candidateHint')}
            >
              <Select
                value={choice}
                disabled={controlsDisabled || candidates.length === 0}
                onChange={(event) => setChosen(event.target.value)}
              >
                {candidates.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <p
              role="status"
              aria-label={t('sandboxTab.candidatesLabel')}
              className="sbx-muted m-0 max-w-[70ch] text-sm"
            >
              {t('sandboxTab.candidatesList', {
                names: candidates.join(', '),
              })}
            </p>
          )}

          {canShowControls && keyWarning && selectedSecretEnv !== null ? (
            <div
              role="status"
              className="flex max-w-[70ch] items-start gap-2 rounded-xs border border-warning bg-surface px-3 py-2 text-sm text-warning"
            >
              <TriangleAlert aria-hidden className="mt-0.5 size-4 flex-none" />
              <span>
                {t('sandboxTab.keyWarning', {
                  provider: choice,
                  env: selectedSecretEnv,
                  sandbox,
                })}
              </span>
            </div>
          ) : null}

          {canShowControls ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                disabled={
                  controlsDisabled || choice === '' || choice === current
                }
                loading={mutation.isPending}
                onClick={() => setConfirmTarget({ name: choice })}
              >
                {t('sandboxTab.switch')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={revertDisabled}
                onClick={() => setConfirmTarget({ name: null })}
              >
                {t('sandboxTab.revert')}
              </Button>
            </div>
          ) : null}
        </div>
      )}

      {actionError ? (
        <ApiErrorCard
          title={t('sandboxTab.failed')}
          error={actionError}
          namespaces={ISSUE_NAMESPACES}
        />
      ) : null}

      {currentOperation ? (
        <OperationSummary
          operation={currentOperation}
          successText={successText}
          stepNote={stepNote}
        />
      ) : null}

      <ConfirmDialog
        open={confirmTarget !== null}
        onClose={() => setConfirmTarget(null)}
        onConfirm={runSwitch}
        title={t('sandboxTab.confirmTitle', { sandbox })}
        description={confirmDescription}
        consequences={confirmConsequences}
        consequencesTitle={t('sandboxTab.confirmConsequencesTitle')}
        confirmLabel={
          confirmTarget !== null && confirmTarget.name !== null
            ? t('sandboxTab.switch')
            : t('sandboxTab.revert')
        }
      />
    </div>
  )
}
