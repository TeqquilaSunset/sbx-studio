// Мастер первого запуска (SC-23, T-2.1.2): слева перечень шагов с итогом
// по результату (зелёный — выполнен, серый — пропущен, красный — обязательный
// шаг не выполнен), справа текущий шаг; внизу слева «Далее», «Пропустить шаг»
// и «Завершить». Открывается на первом незавершённом шаге (nextStep);
// статусы сохраняются в ядре, цвет решает живое состояние машины.
// В режиме сотрудника (FR-ONB-12) ядро отдаёт пять шагов — sbx, установка,
// вход, хранилище и ключ; список шагов приходит от ядра, а скрытые режимом
// (`SIMPLE_MODE_HIDDEN_STEPS`) отсекаются на случай полного ответа.

import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import type { ErrorBody, OnboardingView } from '@/shared/api/contracts'
import type { OnboardingStepId } from '@/shared/api/domains/onboarding'
import { useSystemStatus } from '@/shared/api/queries'
import {
  imageListInfoKey,
  loadImageListInfo,
} from '@/features/images/image-list-info'
import {
  SIMPLE_MODE_HIDDEN_STEPS,
  useSimpleInterface,
} from '@/features/shell/interface-mode'
import { cn } from '@/shared/lib/cn'
import { Button } from '@/shared/ui/button'

import {
  canAdvance,
  firstOpenStep,
  initialStepId,
  isReadyImage,
  readImageData,
  readSbxData,
  readVirtualizationData,
  stepOutcomeOf,
  toErrorBody,
  type StepOutcome,
} from './model'
import { StepErrorCard } from './StepErrorCard'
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
import { StoreStep } from './StoreStep'
import { useFinishOnboarding, useSetOnboardingStep } from './use-onboarding'

export interface OnboardingWizardProps {
  view: OnboardingView
}

export function OnboardingWizard({ view }: OnboardingWizardProps) {
  const { t } = useTranslation('onboarding')
  const navigate = useNavigate()
  const status = useSystemStatus()
  const isDemo = status.data?.demo === true
  // Упрощённый режим (FR-APP-08): шагов про сборку образа, SSH и ключ модели
  // нет — «Далее» их перепрыгивает, в сохранённом состоянии они остаются
  const simple = useSimpleInterface()
  const hidden = (stepId: string) =>
    simple && SIMPLE_MODE_HIDDEN_STEPS.has(stepId)
  const setStep = useSetOnboardingStep()
  const { mutateAsync: setStepAsync } = setStep
  const finish = useFinishOnboarding()
  const visibleSteps = simple
    ? view.steps.filter((step) => !hidden(step.id))
    : view.steps
  const [selectedId, setSelectedId] = useState<OnboardingStepId>(() =>
    initialStepId({ ...view, steps: visibleSteps }),
  )
  const [selectedImageId, setSelectedImageId] = useState('')
  const [actionError, setActionError] = useState<ErrorBody | null>(null)
  const [retryAction, setRetryAction] = useState<(() => Promise<void>) | null>(
    null,
  )
  const runAction = useCallback(async (action: () => Promise<void>) => {
    setActionError(null)
    setRetryAction(null)
    try {
      await action()
    } catch (error) {
      setActionError(toErrorBody(error))
      setRetryAction(() => action)
    }
  }, [])
  // Пользователь сам переключил шаг (перечень, «Далее», «Пропустить») —
  // автопереход по живым данным больше не выполняется (T-3.12.42)
  const userNavigated = useRef(false)
  const autoOpened = useRef(false)

  const steps = simple
    ? view.steps.filter((step) => !hidden(step.id))
    : view.steps
  const imageStep = steps.find((step) => step.id === 'image')
  const imageCount = imageStep ? readImageData(imageStep.data).count : 0
  // Готовность первого образа — по списку образов библиотеки: нужны и
  // шаблон, и тар; без списка готовность неизвестна
  const imageListQuery = useQuery({
    queryKey: imageListInfoKey,
    queryFn: loadImageListInfo,
    enabled: imageStep !== undefined && imageCount > 0,
  })
  const readyImages = (imageListQuery.data ?? []).filter(isReadyImage)
  const imageReady: boolean | null =
    imageStep === undefined
      ? null
      : imageCount === 0
        ? false
        : imageListQuery.data !== undefined
          ? readyImages.length > 0
          : null
  const imageListPending =
    imageStep !== undefined && imageCount > 0 && imageListQuery.isPending
  // Открытый шаг скрыт режимом (мастер открылся на нём до чтения настроек) —
  // первый незавершённый из видимых
  const current =
    steps.find((step) => step.id === selectedId) ??
    steps.find((step) => step.status === 'pending') ??
    steps[0] ??
    null
  const currentId = (current?.id ?? selectedId) as OnboardingStepId
  const installStep = steps.find((step) => step.id === 'install')
  const virtualization = readVirtualizationData(installStep?.data)
  const sbxFound = readSbxData(
    steps.find((step) => step.id === 'sbx')?.data,
  ).found
  const currentIndex = steps.findIndex((step) => step.id === currentId)
  const busy = setStep.isPending || finish.isPending
  const selectedImageReady = readyImages.some(
    (image) => image.id === selectedImageId,
  )
  const advanceEnabled =
    current?.id === 'image'
      ? selectedImageReady
      : canAdvance(current ?? undefined)

  // Автопереход по живым данным: один раз за открытие мастера (после чтения
  // данных) открыть первый шаг, где условие ещё не выполнено или нарушено;
  // выполненные шаги до него с сохранённым статусом pending отметить
  // выполненными — как кнопка «Далее» (T-3.12.42)
  useEffect(() => {
    if (autoOpened.current) return
    if (!status.isSuccess) return
    if (imageListPending) return
    autoOpened.current = true
    if (userNavigated.current) return
    const outcomes = steps.map((step, index) => ({
      id: step.id as OnboardingStepId,
      outcome: stepOutcomeOf(step, {
        current: false,
        passed: index < currentIndex || step.status !== 'pending',
        sbxFound,
        imageReady,
      }),
    }))
    const openId = firstOpenStep(outcomes)
    if (openId === null) return
    if (openId !== currentId) {
      queueMicrotask(() => setSelectedId(openId))
    }
    for (const entry of outcomes) {
      if (entry.id === openId) break
      const step = steps.find((item) => item.id === entry.id)
      if (step?.status === 'pending' && entry.outcome === 'done') {
        const vars = { stepId: entry.id, status: 'done' as const }
        setStep.mutate(vars, {
          onError: (error) => {
            setActionError(toErrorBody(error))
            setRetryAction(() => () => setStepAsync(vars).then(() => undefined))
          },
        })
      }
    }
  }, [
    status.isSuccess,
    imageListPending,
    imageReady,
    steps,
    currentIndex,
    currentId,
    sbxFound,
    setStep,
    setStepAsync,
  ])

  // Следующий шаг после текущего — минуя скрытые режимом
  const followingStepId = (
    source: OnboardingView,
    from: OnboardingStepId,
  ): OnboardingStepId | null => {
    const index = source.steps.findIndex((step) => step.id === from)
    if (index < 0) return null
    const next = source.steps.slice(index + 1).find((step) => !hidden(step.id))
    return next ? (next.id as OnboardingStepId) : null
  }

  const markDone = useCallback(
    (stepId: OnboardingStepId) => {
      void runAction(() =>
        setStepAsync({ stepId, status: 'done' }).then(() => undefined),
      )
    },
    [runAction, setStepAsync],
  )

  const runSkip = async (advance: boolean) => {
    userNavigated.current = true
    const updated = await setStepAsync({
      stepId: currentId,
      status: 'skipped',
    })
    if (advance) {
      const next = followingStepId(updated, currentId)
      if (next) setSelectedId(next)
    }
  }

  const runFinish = async (source: OnboardingView = view) => {
    const hasPending = source.steps.some((step) => step.status === 'pending')
    await finish.mutateAsync(hasPending)
    void navigate({ to: '/' })
  }

  const runNext = async () => {
    if (!current) return
    userNavigated.current = true
    let updated = view
    if (current.status === 'pending') {
      updated = await setStepAsync({
        stepId: currentId,
        status: 'done',
      })
    }
    const next = followingStepId(updated, currentId)
    if (next) {
      setSelectedId(next)
    } else {
      await runFinish(updated)
    }
  }

  const skipCurrent = (advance: boolean) => {
    void runAction(() => runSkip(advance))
  }

  const finishNow = (source: OnboardingView = view) => {
    void runAction(() => runFinish(source))
  }

  const goNext = () => {
    void runAction(runNext)
  }

  const stepLabel = (stepId: string) =>
    t(`steps.${stepId}`, { defaultValue: stepId })

  const statusLabel = (outcome: StepOutcome) => {
    if (outcome === 'done') return t('stepStatus.done')
    if (outcome === 'skipped') return t('stepStatus.skipped')
    if (outcome === 'failed') return t('stepStatus.failed')
    return outcome === 'current'
      ? t('stepStatus.current')
      : t('stepStatus.pending')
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
          <TelemetryStep
            step={current}
            isDemo={isDemo}
            onOpenSettings={() => {
              void navigate({ to: '/settings/sbx' })
            }}
          />
        )
      case 'library':
        return <LibraryStep step={current} isDemo={isDemo} onDone={markDone} />
      case 'image':
        return (
          <ImageStep
            step={current}
            selectedImageId={selectedImageId}
            onSelectImage={setSelectedImageId}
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
            onDone={markDone}
          />
        )
      case 'store':
        return <StoreStep step={current} onDone={markDone} />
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
            // Образов в библиотеке нет — за ними в хранилище (упрощённый режим)
            onOpenStores={() => {
              void navigate({ to: '/distribution/stores' })
            }}
          />
        )
      default:
        return null
    }
  })()
  const nextHint =
    current?.id === 'image' && !advanceEnabled
      ? t('image.selectRequired')
      : undefined

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(220px,280px)_minmax(0,680px)]">
      <nav aria-label={t('stepsLabel')}>
        <ol className="m-0 flex list-none flex-col gap-1 p-0">
          {steps.map((step, index) => {
            const isCurrent = step.id === currentId
            // Пройден — пользователь минул шаг кнопками или кликом по перечню
            const passed = index < currentIndex || step.status !== 'pending'
            const outcome = stepOutcomeOf(step, {
              current: isCurrent,
              passed,
              sbxFound,
              imageReady,
            })
            const done = outcome === 'done'
            const skipped = outcome === 'skipped'
            const failed = outcome === 'failed'
            // Открытый шаг и шаги впереди — с номером
            const numbered = outcome === 'current' || outcome === 'pending'
            return (
              <li key={step.id}>
                <button
                  type="button"
                  data-step-id={step.id}
                  data-status={outcome}
                  aria-current={isCurrent ? 'step' : undefined}
                  onClick={() => {
                    userNavigated.current = true
                    setSelectedId(step.id as OnboardingStepId)
                  }}
                  className={cn(
                    'flex w-full cursor-pointer items-center gap-2 rounded-xs px-2 py-1.5 text-left text-md transition-colors duration-120 hover:bg-surface-2',
                    isCurrent && 'bg-surface-3 font-medium',
                  )}
                >
                  <span
                    className={cn(
                      'flex size-5 flex-none items-center justify-center rounded-full border text-sm',
                      done && 'border-success bg-success text-surface',
                      skipped && 'border-border bg-surface-2 text-fg-muted',
                      failed && 'border-danger bg-danger-bg text-danger',
                      numbered && isCurrent && 'border-accent text-accent',
                      numbered && !isCurrent && 'border-border text-fg-muted',
                    )}
                  >
                    {numbered ? (
                      index + 1
                    ) : (
                      <StepStatusIcon outcome={outcome} />
                    )}
                  </span>
                  <span className="min-w-0 flex-1 truncate">
                    {stepLabel(step.id)}
                  </span>
                  <span
                    className={cn(
                      'flex-none text-sm',
                      done && 'text-success',
                      failed && 'text-danger',
                      (skipped || numbered) && 'sbx-subtle',
                    )}
                  >
                    {statusLabel(outcome)}
                  </span>
                </button>
              </li>
            )
          })}
        </ol>
      </nav>

      {/* Колонка шага ограничена, как на «Настройках»: длинный текст и кнопки
          не растягиваются на весь экран */}
      <div className="flex min-w-0 max-w-[680px] flex-col gap-4">
        {current ? (
          <p
            className="sbx-subtle m-0 text-sm"
            data-testid="onboarding-step-counter"
          >
            {t('stepCounter', {
              current: currentIndex + 1,
              total: steps.length,
            })}
          </p>
        ) : null}
        <h2 className="m-0 text-lg font-medium">
          {current ? stepLabel(current.id) : ''}
        </h2>
        {content}
        {status.isError ? (
          <StepErrorCard
            title={t('loadError')}
            error={toErrorBody(status.error)}
            onRetry={() => void status.refetch()}
          />
        ) : null}
        {actionError ? (
          <StepErrorCard
            title={t('actionFailed')}
            error={actionError}
            onRetry={
              retryAction
                ? () => {
                    void runAction(retryAction)
                  }
                : undefined
            }
          />
        ) : null}
        {/* Кнопки шага — слева, рядом с текстом шага: «Далее» первой (к ней
            переходят сразу после чтения шага), за ней «Пропустить шаг» и
            «Завершить»; цветом выделена частая «Далее» */}
        <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-4">
          <Button
            variant="primary"
            disabled={!advanceEnabled || busy}
            title={nextHint}
            aria-description={nextHint}
            onClick={() => {
              void goNext()
            }}
          >
            {t('actions.next')}
          </Button>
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
          <Button
            variant="secondary"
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
  )
}
