// Мастер первого запуска (SC-23, T-2.1.2): слева перечень шагов со статусами,
// справа текущий шаг; «Пропустить шаг», «Далее» и «Завершить». Открывается на
// первом незавершённом шаге (nextStep); статусы сохраняются в ядре.

import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { ApiError } from '@/shared/api'
import type { ErrorBody, OnboardingView } from '@/shared/api/contracts'
import type { OnboardingStepId } from '@/shared/api/domains/onboarding'
import { useSystemStatus } from '@/shared/api/queries'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { cn } from '@/shared/lib/cn'
import { Button } from '@/shared/ui/button'

import {
  canAdvance,
  initialStepId,
  nextStepId,
  readVirtualizationData,
  stepStatusOf,
} from './model'
import {
  ImageStep,
  InstallStep,
  LibraryStep,
  LoginStep,
  PolicyStep,
  ProfileStep,
  SbxStep,
  StepStatusIcon,
  TelemetryStep,
} from './OnboardingSteps'
import { KeyStep } from './KeyStep'
import { SshStep } from './SshStep'
import { useFinishOnboarding, useSetOnboardingStep } from './use-onboarding'

export interface OnboardingWizardProps {
  view: OnboardingView
}

function errorBodyOf(error: unknown): ErrorBody | null {
  return error instanceof ApiError ? error.body : null
}

export function OnboardingWizard({ view }: OnboardingWizardProps) {
  const { t } = useTranslation('onboarding')
  const navigate = useNavigate()
  const status = useSystemStatus()
  const isDemo = status.data?.demo === true
  const setStep = useSetOnboardingStep()
  const finish = useFinishOnboarding()
  const [selectedId, setSelectedId] = useState<OnboardingStepId>(() =>
    initialStepId(view),
  )
  const [actionError, setActionError] = useState<ErrorBody | null>(null)

  const steps = view.steps
  const current =
    steps.find((step) => step.id === selectedId) ?? steps[0] ?? null
  const currentId = (current?.id ?? selectedId) as OnboardingStepId
  const installStep = steps.find((step) => step.id === 'install')
  const virtualization = readVirtualizationData(installStep?.data)
  const busy = setStep.isPending || finish.isPending
  const advanceEnabled = canAdvance(current ?? undefined)

  const markDone = (stepId: OnboardingStepId) => {
    setStep.mutate({ stepId, status: 'done' })
  }

  const skipCurrent = async (advance: boolean) => {
    setActionError(null)
    try {
      const updated = await setStep.mutateAsync({
        stepId: currentId,
        status: 'skipped',
      })
      if (advance) {
        const next = nextStepId(updated, currentId)
        if (next) setSelectedId(next)
      }
    } catch (error) {
      setActionError(errorBodyOf(error))
    }
  }

  const finishNow = async (source: OnboardingView = view) => {
    setActionError(null)
    try {
      const hasPending = source.steps.some((step) => step.status === 'pending')
      await finish.mutateAsync(hasPending)
      void navigate({ to: '/' })
    } catch (error) {
      setActionError(errorBodyOf(error))
    }
  }

  const goNext = async () => {
    if (!current) return
    setActionError(null)
    try {
      let updated = view
      if (current.status === 'pending') {
        updated = await setStep.mutateAsync({
          stepId: currentId,
          status: 'done',
        })
      }
      const next = nextStepId(updated, currentId)
      if (next) {
        setSelectedId(next)
      } else {
        await finishNow(updated)
      }
    } catch (error) {
      setActionError(errorBodyOf(error))
    }
  }

  const stepLabel = (stepId: string) =>
    t(`steps.${stepId}`, { defaultValue: stepId })

  const statusLabel = (step: (typeof steps)[number]) => {
    const isCurrent = step.id === currentId
    const status = stepStatusOf(step)
    if (status === 'done') return t('stepStatus.done')
    if (status === 'skipped') return t('stepStatus.skipped')
    return isCurrent ? t('stepStatus.current') : t('stepStatus.pending')
  }

  const content = (() => {
    if (!current) return null
    switch (current.id) {
      case 'sbx':
        return <SbxStep step={current} virtualization={virtualization} />
      case 'install':
        return <InstallStep step={current} />
      case 'login':
        return <LoginStep step={current} isDemo={isDemo} onDone={markDone} />
      case 'ssh':
        return <SshStep step={current} onDone={markDone} />
      case 'policy':
        return <PolicyStep step={current} isDemo={isDemo} onDone={markDone} />
      case 'telemetry':
        return (
          <TelemetryStep step={current} isDemo={isDemo} onDone={markDone} />
        )
      case 'library':
        return <LibraryStep step={current} isDemo={isDemo} onDone={markDone} />
      case 'image':
        return (
          <ImageStep
            step={current}
            onDefer={() => {
              void skipCurrent(true)
            }}
            onOpenBuild={(imageId) => {
              void navigate({
                to: '/images/$imageId/build',
                params: { imageId },
              })
            }}
            onOpenTarImport={() => {
              void navigate({
                to: '/distribution/tars',
                search: { import: '1' },
              })
            }}
          />
        )
      case 'key':
        return (
          <KeyStep
            step={current}
            onOpenKeys={() => {
              void navigate({ to: '/environment/keys' })
            }}
          />
        )
      case 'profile':
        return (
          <ProfileStep
            step={current}
            onOpenForm={(imageId) => {
              void navigate({
                to: '/runs/new',
                search: { image: imageId },
              })
            }}
          />
        )
      default:
        return null
    }
  })()

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(220px,280px)_minmax(0,1fr)]">
      <nav aria-label={t('stepsLabel')}>
        <ol className="m-0 flex list-none flex-col gap-1 p-0">
          {steps.map((step, index) => {
            const isCurrent = step.id === currentId
            const status = stepStatusOf(step)
            const done = status === 'done'
            const skipped = status === 'skipped'
            return (
              <li key={step.id}>
                <button
                  type="button"
                  data-step-id={step.id}
                  data-status={status}
                  aria-current={isCurrent ? 'step' : undefined}
                  onClick={() => setSelectedId(step.id as OnboardingStepId)}
                  className={cn(
                    'flex w-full cursor-pointer items-center gap-2 rounded-xs px-2 py-1.5 text-left text-md transition-colors duration-120 hover:bg-surface-2',
                    isCurrent && 'bg-surface-3 font-medium',
                  )}
                >
                  <span
                    className={cn(
                      'flex size-5 flex-none items-center justify-center rounded-full border text-xs',
                      done && 'border-success bg-success text-surface',
                      skipped && 'border-border bg-surface-2 text-fg-muted',
                      !done &&
                        !skipped &&
                        isCurrent &&
                        'border-accent text-accent',
                      !done &&
                        !skipped &&
                        !isCurrent &&
                        'border-border text-fg-muted',
                    )}
                  >
                    {done || skipped ? (
                      <StepStatusIcon status={status} />
                    ) : (
                      index + 1
                    )}
                  </span>
                  <span className="min-w-0 flex-1 truncate">
                    {stepLabel(step.id)}
                  </span>
                  <span className="sbx-subtle flex-none text-xs">
                    {statusLabel(step)}
                  </span>
                </button>
              </li>
            )
          })}
        </ol>
      </nav>

      <div className="flex min-w-0 flex-col gap-4">
        <h2 className="m-0 text-lg font-medium">
          {current ? stepLabel(current.id) : ''}
        </h2>
        {content}
        {actionError ? (
          <ApiErrorCard
            title={t('loadError')}
            error={actionError}
            namespaces={['onboarding', 'operations', 'common']}
          />
        ) : null}
        <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-4">
          <Button
            variant="secondary"
            loading={setStep.isPending}
            disabled={busy}
            onClick={() => {
              void skipCurrent(true)
            }}
          >
            {t('actions.skip')}
          </Button>
          <div className="ml-auto flex items-center gap-2">
            <Button
              variant="secondary"
              disabled={!advanceEnabled || busy}
              onClick={() => {
                void goNext()
              }}
            >
              {t('actions.next')}
            </Button>
            <Button
              variant="primary"
              loading={finish.isPending}
              disabled={busy}
              onClick={() => {
                void finishNow()
              }}
            >
              {t('actions.finish')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
