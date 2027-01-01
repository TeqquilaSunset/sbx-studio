// Диалог переключения профиля на новую версию выпуска (T-3.14.10, FR-REG-17):
// подтверждение (профиль, было → станет, что произойдёт с песочницей,
// предупреждение о данных агента по документу образа), операция
// `profile.switch_release` с ходом шагов и отменой, затем автозапуск
// профиля через обычную панель запуска, если песочница была пересоздана.

import { useContext, useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import {
  api,
  applyOperation,
  isActiveOperationStatus,
  toErrorBody,
  unknownOperationError,
} from '@/shared/api'
import type {
  ErrorBody,
  Operation,
  Profile,
  ProfileView,
} from '@/shared/api/contracts'
import { useTrackedOperation } from '@/shared/api/queries'
import { imagePersistsAgentData } from '@/features/catalog/model'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { StatusChip } from '@/features/operations/status'
import { StoreOperationProgress } from '@/features/stores/StoreOperationProgress'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'
import { Notification } from '@/shared/ui/notification'
import { Select } from '@/shared/ui/select'

import { LaunchContext } from './launch-context'

const ISSUE_NAMESPACES = ['runs', 'common']

export interface SwitchReleaseTarget {
  profile: ProfileView
  version: string
}

export interface SwitchReleaseDialogProps {
  open: boolean
  targets: readonly SwitchReleaseTarget[]
  onClose: () => void
}

interface ActiveSwitch {
  target: SwitchReleaseTarget
  operation: Operation
}

function profileTitleOf(view: ProfileView): string {
  return view.profile.title || view.profile.id
}

function sandboxNameOf(view: ProfileView): string {
  return view.profile.sandbox?.name || view.profile.image || view.profile.id
}

export function SwitchReleaseDialog({
  open,
  targets,
  onClose,
}: SwitchReleaseDialogProps) {
  const { t } = useTranslation(['runs', 'common'])
  const queryClient = useQueryClient()
  const launchController = useContext(LaunchContext)
  const [selectedId, setSelectedId] = useState(
    () => targets[0]?.profile.profile.id ?? '',
  )
  const [active, setActive] = useState<ActiveSwitch | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<ErrorBody | null>(null)
  const handledRef = useRef<string | null>(null)

  const chosen =
    targets.find((item) => item.profile.profile.id === selectedId) ??
    targets[0] ??
    null
  const chosenId = chosen?.profile.profile.id ?? ''
  const chosenVersion = chosen?.version ?? ''
  const image = chosen?.profile.profile.image ?? ''
  const imageQuery = useQuery({
    queryKey: ['library', 'images', 'image', image],
    queryFn: () => api.readImage(image),
    enabled: open && image !== '',
  })
  const imageDocument = imageQuery.data?.document as
    Record<string, unknown> | undefined
  const persistsAgentData = imagePersistsAgentData(imageDocument)

  const tracked = useTrackedOperation(active?.operation.id ?? null)
  const current = active ? (tracked.data ?? active.operation) : null
  const operationActive =
    current !== null && isActiveOperationStatus(current.status)
  const succeeded = current?.status === 'succeeded'
  const sandboxRemoved =
    succeeded &&
    (current.steps?.some(
      (step) => step.id === 'sandbox' && step.status === 'succeeded',
    ) ??
      false)
  // Успех без удалённой песочницы — итог в этом же диалоге; успех с
  // пересозданной песочницей закрывает диалог и запускает профиль панелью.
  const switchedWithoutSandbox = active !== null && succeeded && !sandboxRemoved

  useEffect(() => {
    if (!active || !current) return
    if (isActiveOperationStatus(current.status)) return
    if (handledRef.current === current.id) return
    handledRef.current = current.id
    void queryClient.invalidateQueries({ queryKey: ['profiles'] })
    void queryClient.invalidateQueries({ queryKey: ['sandboxes'] })
    void queryClient.invalidateQueries({ queryKey: ['operations'] })
    if (current.status !== 'succeeded') return
    if (sandboxRemoved !== true) return
    const profile: Profile = active.target.profile.profile
    onClose()
    if (launchController !== null) {
      void launchController.launch(profile)
    } else {
      void api.launchProfile(profile.id).catch(() => undefined)
    }
  }, [active, current, launchController, onClose, queryClient, sandboxRemoved])

  if (!open || chosen === null) return null

  const hadSandbox = chosen.profile.sandbox != null
  const titleText = profileTitleOf(chosen.profile)

  const close = () => {
    if (operationActive || submitting) return
    onClose()
  }

  const confirm = async () => {
    if (submitting || operationActive || chosen === null) return
    setSubmitError(null)
    setSubmitting(true)
    try {
      const operation = await api.switchProfileRelease(chosenId, {
        version: chosenVersion,
      })
      applyOperation(queryClient, operation)
      setActive({ target: chosen, operation })
    } catch (cause) {
      setSubmitError(toErrorBody(cause))
    } finally {
      setSubmitting(false)
    }
  }

  const operationError =
    current?.status === 'failed'
      ? (current.error ??
        unknownOperationError(`profile switch ${current.id} failed`))
      : null

  const footer = switchedWithoutSandbox ? (
    <Button variant="primary" onClick={close}>
      {t('common:actions.close')}
    </Button>
  ) : active !== null ? (
    operationActive ? undefined : (
      <Button variant="secondary" onClick={onClose}>
        {t('common:actions.close')}
      </Button>
    )
  ) : (
    <>
      <Button variant="secondary" onClick={close} disabled={submitting}>
        {t('switch.cancel')}
      </Button>
      <Button
        variant="primary"
        loading={submitting}
        disabled={submitting || chosenVersion === ''}
        onClick={() => void confirm()}
      >
        {t('switch.confirm')}
      </Button>
    </>
  )

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t('switch.title', { title: titleText })}
      size="md"
      footer={footer}
      onPrimary={
        active === null
          ? () => {
              void confirm()
            }
          : undefined
      }
    >
      <div className="flex flex-col gap-3" data-testid="switch-release-dialog">
        {switchedWithoutSandbox && active !== null ? (
          <Notification
            tone="success"
            title={t('switch.done', {
              title: profileTitleOf(active.target.profile),
              version: active.target.version,
            })}
            description={t('switch.doneHint')}
          />
        ) : active !== null && current !== null ? (
          <>
            <div className="flex flex-wrap items-center gap-2 text-md">
              <span className="font-medium">
                {t('switch.operationTitle', {
                  title: profileTitleOf(active.target.profile),
                  version: active.target.version,
                })}
              </span>
              <StatusChip status={current.status} />
            </div>
            <StoreOperationProgress
              operation={current}
              stepsLabel={t('switch.stepsLabel')}
            />
            {operationError ? (
              <ApiErrorCard
                title={t('switch.failed')}
                error={operationError}
                namespaces={ISSUE_NAMESPACES}
              />
            ) : null}
            {current.status === 'interrupted' ? (
              <p role="alert" className="m-0 text-md text-danger">
                {t('switch.interrupted')}
              </p>
            ) : null}
          </>
        ) : (
          <>
            {targets.length > 1 ? (
              <label className="flex flex-col gap-1 text-sm">
                <span className="sbx-muted">{t('switch.profileLabel')}</span>
                <Select
                  value={chosenId}
                  onChange={(event) => {
                    setSelectedId(event.target.value)
                    setSubmitError(null)
                  }}
                >
                  {targets.map((item) => (
                    <option
                      key={item.profile.profile.id}
                      value={item.profile.profile.id}
                    >
                      {profileTitleOf(item.profile)}
                    </option>
                  ))}
                </Select>
              </label>
            ) : null}
            <dl className="m-0 flex flex-col gap-2 text-md">
              <div className="flex flex-wrap items-baseline gap-2">
                <dt className="sbx-muted">{t('switch.versionLabel')}</dt>
                <dd className="m-0">
                  <span className="sbx-mono">
                    {chosen.profile.profile.imageVersion?.trim() || '—'}
                  </span>
                  <span className="sbx-muted"> → </span>
                  <span className="sbx-mono font-medium">{chosenVersion}</span>
                </dd>
              </div>
            </dl>
            <p className="m-0 text-md">
              {hadSandbox
                ? t('switch.sandboxRecreate', {
                    name: sandboxNameOf(chosen.profile),
                  })
                : t('switch.versionOnly')}
            </p>
            {imageQuery.isPending ? (
              <p role="status" className="sbx-muted m-0 text-sm">
                {t('switch.agentDataChecking')}
              </p>
            ) : persistsAgentData ? (
              <p
                role="status"
                data-testid="switch-agent-data-kept"
                className="m-0 rounded-sm border border-success bg-surface p-3 text-sm text-success"
              >
                {t('switch.agentDataKept')}
              </p>
            ) : (
              <p
                role="alert"
                data-testid="switch-agent-data-lost"
                className="m-0 rounded-sm border border-warning bg-surface p-3 text-sm text-warning"
              >
                {t('switch.agentDataLost')}
              </p>
            )}
            {submitError ? (
              <ApiErrorCard
                title={t('switch.failed')}
                error={submitError}
                namespaces={ISSUE_NAMESPACES}
              />
            ) : null}
          </>
        )}
      </div>
    </Dialog>
  )
}
