// Панель прогресса запуска (SC-03, FR-PRF-03…05, FR-CLI-01, FR-CLI-06):
// шаги операции с названиями, статусами, подробностями и полосой ожидания
// сервера, живой журнал, отмена, итог с адресом, паролем и командой
// подключения, предупреждение о защите и причина сбоя.

import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, CircleAlert, CircleDot } from 'lucide-react'

import { api, isActiveOperationStatus } from '@/shared/api'
import type { ErrorBody, Operation, Profile } from '@/shared/api/contracts'
import { formatDuration, formatNumber } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { copyText } from '@/shared/lib/clipboard'
import { messageText } from '@/features/shell/message-text'
import { useNowLive } from '@/features/operations/use-operations'
import { LogViewer } from '@/features/operations/LogViewer'
import { ErrorCard } from '@/features/shell/states'
import { LoginRequiredPanel } from '@/features/login/LoginRequiredPanel'
import { KeyNeededPanel } from './KeyNeededPanel'
import { keyNeededOf } from './key-needed'
import { trapTabKey } from '@/shared/lib/focus-trap'
import { Button, buttonVariants } from '@/shared/ui/button'
import { registerDialog } from '@/shared/ui/dialog-stack'
import { Notification, type NotificationTone } from '@/shared/ui/notification'
import { Progress } from '@/shared/ui/progress'
import { Switch } from '@/shared/ui/switch'
import { cn } from '@/shared/lib/cn'

import { profileErrorBody, unknownLaunchError } from './error-body'
import { useLaunch } from './launch-context'
import { launchStepDetail, terminalSessionLabel } from './launch-details'

function stepDetailValue(
  operation: Operation,
  stepId: string,
  key: string,
): unknown {
  return operation.steps?.find((step) => step.id === stepId)?.detail?.[key]
}

/** Вид окна прогресса запуска: действия итога задаёт страница (T-3.13.79) */
export interface LaunchPanelWindowMode {
  /** Кнопки успешного итога: «Открыть sbx-studio» и «Закрыть» */
  successActions: ReactNode
  /** Действие неудачного итога: «Открыть журнал операций» */
  failureAction?: ReactNode
}

export interface LaunchPanelProps {
  profile: Profile
  operation: Operation
  startedAt: number
  /** Окно прогресса запуска: без модальной подложки, свои действия итога */
  windowMode?: LaunchPanelWindowMode
}

export function LaunchPanel({
  profile,
  operation,
  startedAt,
  windowMode,
}: LaunchPanelProps) {
  const { t, i18n } = useTranslation(['runs', 'operations'])
  const locale = useLocale()
  const controller = useLaunch()
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const [logOpen, setLogOpen] = useState(false)
  const [keyContext, setKeyContext] = useState<{
    profileId: string
    provider: string
    env: string
  } | null>(null)
  const [notice, setNotice] = useState<{
    tone: NotificationTone
    title: string
    description?: string
  } | null>(null)
  const autoCopiedRef = useRef<string | null>(null)
  const inWindow = windowMode !== undefined

  // Диалог запуска поверх экрана — в стеке модальных окон: «Назад» закрывает
  const closeRef = useRef(controller.close)
  useEffect(() => {
    closeRef.current = controller.close
  })
  useEffect(() => {
    if (inWindow) return
    return registerDialog(() => closeRef.current())
  }, [inWindow])

  const active = isActiveOperationStatus(operation.status)
  const terminal = !active
  const now = useNowLive(500, active)
  const createdMs = new Date(operation.createdAt).getTime()
  const startMs = Number.isNaN(createdMs) ? startedAt : createdMs
  const elapsedSeconds = Math.max(0, (now - startMs) / 1000)

  useEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    const previousFocus = document.activeElement as HTMLElement | null
    panel.focus()
    return () => {
      previousFocus?.focus()
    }
  }, [])

  useEffect(() => {
    if (inWindow) return
    if (operation.status !== 'succeeded') return
    if ((profile.sandbox?.mode ?? 'server') !== 'server') return
    if (autoCopiedRef.current === operation.id) return
    autoCopiedRef.current = operation.id
    let cancelled = false
    void api
      .showPassword(profile.id)
      .then(async (value) => {
        if (cancelled) return
        const ok = await copyText(value.value)
        if (!cancelled && ok) {
          setNotice({ tone: 'success', title: t('launch.passwordCopied') })
        }
      })
      .catch(() => {
        // пароль ещё не задан — кнопка копирования сообщит причину
      })
    return () => {
      cancelled = true
    }
  }, [
    inWindow,
    operation.id,
    operation.status,
    profile.id,
    profile.sandbox?.mode,
    t,
  ])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const panel = panelRef.current
      if (!panel) return
      if (event.key === 'Escape') {
        event.stopPropagation()
        controller.close()
        return
      }
      trapTabKey(panel, event)
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [controller])

  const launchSandboxName = profile.sandbox?.name || profile.image || profile.id
  const rawFailureBody: ErrorBody | null =
    operation.status === 'failed' || operation.status === 'interrupted'
      ? (operation.error ??
        (operation.status === 'failed'
          ? unknownLaunchError('profile launch failed')
          : null))
      : null
  const failureBody: ErrorBody | null =
    rawFailureBody?.code === 'launch.server_not_ready' &&
    (rawFailureBody.params?.sandbox === undefined ||
      rawFailureBody.params.sandbox === null ||
      rawFailureBody.params.sandbox === '')
      ? {
          ...rawFailureBody,
          params: { ...rawFailureBody.params, sandbox: launchSandboxName },
        }
      : rawFailureBody
  const keyNeeded = keyNeededOf(failureBody)
  // Истёкший вход в Docker (FR-GEN-15): вместо общей карточки ошибки —
  // карточка «Войти и продолжить», повторяющая запуск после входа.
  const loginRequired = failureBody?.code === 'login.required'
  // Панель «Нужен ключ» держит контекст, пока идёт запись и повторный запуск:
  // контекст запоминается при нажатии «Записать и запустить», когда новая
  // операция приходит уже без ошибки, и панель не исчезает.
  const activeKeyContext =
    keyContext !== null && keyContext.profileId === profile.id
      ? keyContext
      : keyNeeded

  const steps = operation.steps ?? []
  const progress = operation.progress
  const guardProtected = stepDetailValue(operation, 'guard', 'protected')
  const guardWarning =
    operation.status === 'succeeded' && guardProtected === false
  const openStep = steps.find((step) => step.id === 'open')
  const openDetail = openStep?.detail ?? {}
  const terminalOutcome =
    operation.status === 'succeeded' && openDetail.client === 'terminal'
      ? openStep?.status === 'succeeded'
        ? 'opened'
        : openStep?.status === 'skipped' && openDetail.reason === 'demo'
          ? 'demo'
          : null
      : null
  const terminalSession =
    terminalOutcome === 'opened'
      ? terminalSessionLabel(
          t,
          typeof openDetail.session === 'string' ? openDetail.session : null,
        )
      : null
  const doneDetail = steps.find((step) => step.id === 'done')?.detail ?? {}
  const templateDetail =
    steps.find((step) => step.id === 'template')?.detail ?? {}
  const registryCache =
    (doneDetail.templateSource === 'registry' &&
      doneDetail.cache === true &&
      doneDetail.registryAvailable === false) ||
    (templateDetail.templateSource === 'registry' &&
      templateDetail.cache === true &&
      templateDetail.registryAvailable === false)
  const address =
    typeof doneDetail.address === 'string' && doneDetail.address !== ''
      ? doneDetail.address
      : null
  const sandboxName =
    (typeof doneDetail.sandbox === 'string' && doneDetail.sandbox) ||
    profile.sandbox?.name ||
    profile.image ||
    profile.id
  const serverMode = (profile.sandbox?.mode ?? 'server') === 'server'

  const reportCopy = (ok: boolean, successKey: string) => {
    setNotice({
      tone: ok ? 'success' : 'error',
      title: ok ? t(successKey) : t('launch.copyFailed'),
    })
  }

  const copyAddress = async () => {
    if (!address) return
    reportCopy(await copyText(address), 'launch.addressCopied')
  }

  const copyCommand = async () => {
    const command = `sbx run --name ${sandboxName}`
    reportCopy(await copyText(command), 'launch.commandCopied')
  }

  const copyPassword = async () => {
    try {
      const value = await api.showPassword(profile.id)
      reportCopy(await copyText(value.value), 'launch.passwordCopied')
    } catch (error) {
      const body = profileErrorBody(error)
      setNotice({
        tone: 'error',
        title: t('launch.passwordCopyFailed'),
        description: messageText(i18n, body),
      })
    }
  }

  return (
    <div
      className={
        inWindow
          ? 'flex min-h-full flex-col p-4'
          : 'fixed inset-0 z-50 flex items-center justify-center p-6'
      }
    >
      {inWindow ? null : (
        <div aria-hidden className="absolute inset-0 bg-overlay/40" />
      )}
      <div
        ref={panelRef}
        role={inWindow ? 'region' : 'dialog'}
        aria-modal={inWindow ? undefined : true}
        aria-labelledby={titleId}
        tabIndex={-1}
        className={
          inWindow
            ? 'flex flex-col gap-4 rounded-sm border border-border bg-surface p-4 outline-none'
            : 'relative flex max-h-full w-full max-w-[760px] flex-col gap-4 overflow-y-auto rounded-md border border-border bg-surface p-6 shadow-layer outline-none'
        }
      >
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <h2 id={titleId} className="m-0 flex-1 text-lg font-medium">
            {t('launch.title', { title: profile.title || profile.id })}
          </h2>
          <span
            className="sbx-mono text-sm text-fg-muted"
            data-testid="launch-timer"
          >
            {t('launch.elapsed', {
              elapsed: formatDuration(elapsedSeconds, { lang: locale }),
            })}
          </span>
          {active ? (
            operation.status === 'cancelling' ? (
              <Button
                variant="secondary"
                size="sm"
                disabled
                loading
                onClick={() => void controller.cancel()}
              >
                {t('launch.cancelling')}
              </Button>
            ) : operation.cancellable ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void controller.cancel()}
              >
                {t('launch.cancel')}
              </Button>
            ) : (
              <span role="status" className="sbx-muted text-sm">
                {t('launch.sandboxLaunchedContinuing')}
              </span>
            )
          ) : null}
        </div>

        <ol
          aria-label={t('launch.stepsAria')}
          className="m-0 flex list-none flex-col p-0"
          data-testid="launch-steps"
        >
          {steps.map((step) => {
            const detail = launchStepDetail(t, step, locale)
            const running = step.status === 'running'
            const waitProgress =
              step.id === 'wait' && running && progress ? progress : null
            const isSkipped = step.status === 'skipped'
            return (
              <li
                key={step.id}
                data-step-id={step.id}
                data-step-status={step.status}
                aria-current={running ? 'step' : undefined}
                className={cn(
                  'grid grid-cols-[16px_minmax(0,1fr)_auto] items-baseline gap-3 border-b border-border-subtle py-2 last:border-b-0',
                  step.status === 'pending' && 'text-fg-muted',
                  isSkipped && 'text-fg-muted',
                  step.status === 'failed' && 'font-medium',
                )}
              >
                <span aria-hidden className="flex-none translate-y-0.5">
                  {step.status === 'succeeded' ? (
                    <span className="flex size-4 items-center justify-center rounded-full bg-success text-surface">
                      <Check className="size-3" />
                    </span>
                  ) : step.status === 'failed' ? (
                    <span className="flex size-4 items-center justify-center rounded-full bg-danger text-surface">
                      <CircleAlert className="size-3" />
                    </span>
                  ) : running ? (
                    <span className="block size-4 animate-spin rounded-full border-2 border-accent border-r-transparent" />
                  ) : isSkipped ? (
                    <CircleDot className="size-4 text-fg-muted" />
                  ) : (
                    <span className="block size-4 rounded-full border-[1.5px] border-fg-muted" />
                  )}
                </span>
                <span
                  className={cn(
                    'min-w-0',
                    step.status === 'pending' && 'text-fg-muted',
                  )}
                >
                  <span className="block">
                    {messageText(i18n, step.title)}
                    <span className="sbx-muted ml-2 text-sm">
                      {t(`operations:stepStatus.${step.status}`)}
                    </span>
                  </span>
                  {detail ? (
                    <span className="sbx-muted block text-sm">{detail}</span>
                  ) : null}
                  {waitProgress ? (
                    <Progress
                      className="mt-2 max-w-[420px]"
                      value={waitProgress.done ?? 0}
                      max={waitProgress.total ?? 100}
                      ariaLabel={t('launch.progressAria')}
                      label={t('launch.progressLabel', {
                        done: formatNumber(waitProgress.done ?? 0, {
                          lang: locale,
                        }),
                        total: formatNumber(waitProgress.total ?? 0, {
                          lang: locale,
                        }),
                      })}
                    />
                  ) : null}
                </span>
                <span className="flex-none font-mono text-xs text-fg-muted">
                  {step.startedAt && step.finishedAt
                    ? formatDuration(
                        Math.max(
                          0,
                          (new Date(step.finishedAt).getTime() -
                            new Date(step.startedAt).getTime()) /
                            1000,
                        ),
                        { lang: locale },
                      )
                    : ''}
                </span>
              </li>
            )
          })}
        </ol>

        {operation.status === 'failed' &&
        activeKeyContext === null &&
        !loginRequired ? (
          <div className="flex flex-col gap-3">
            <p className="m-0 font-medium text-danger">
              {t('launch.failedTitle')}
            </p>
            {failureBody ? <ErrorCard error={failureBody} /> : null}
          </div>
        ) : null}

        {activeKeyContext !== null ? (
          <KeyNeededPanel
            provider={activeKeyContext.provider}
            env={activeKeyContext.env}
            relaunch={async () => {
              if (keyNeeded !== null) {
                setKeyContext({ profileId: profile.id, ...keyNeeded })
              }
              return controller.relaunch(profile)
            }}
          />
        ) : null}

        {loginRequired ? (
          <LoginRequiredPanel
            onContinue={async () => {
              await controller.relaunch(profile)
            }}
          />
        ) : null}

        {operation.status === 'interrupted' ? (
          <p role="status" className="m-0 font-medium">
            {t('launch.interrupted')}
          </p>
        ) : null}

        {operation.status === 'succeeded' && inWindow ? (
          <section
            aria-label={t('launch.successTitle')}
            className="flex flex-col gap-3 rounded-sm border border-border bg-surface-2 p-4"
            data-testid="launch-success"
          >
            <p className="m-0 font-medium text-success">
              {t('launch.launched')}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {windowMode?.successActions}
            </div>
          </section>
        ) : null}

        {operation.status === 'succeeded' && !inWindow ? (
          <section
            aria-label={t('launch.successTitle')}
            className="flex flex-col gap-3 rounded-sm border border-border bg-surface-2 p-4"
            data-testid="launch-success"
          >
            <p className="m-0 font-medium text-success">
              {t('launch.successTitle')}
            </p>
            {address ? (
              <div className="flex flex-col gap-1">
                <span className="sbx-muted text-sm">{t('launch.address')}</span>
                <a
                  href={address}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="sbx-mono break-all underline underline-offset-2 hover:text-fg-muted"
                >
                  {address}
                </a>
              </div>
            ) : null}
            <p className="sbx-muted m-0 text-sm">
              {t('launch.sandbox', { sandbox: sandboxName })}
            </p>
            {registryCache ? (
              <p
                role="alert"
                data-testid="launch-cache-warning"
                className="m-0 rounded-sm border border-warning bg-surface p-3 text-sm text-warning"
              >
                {t('launch.cacheWarning')}
              </p>
            ) : null}
            {guardWarning ? (
              <p
                role="alert"
                className="m-0 rounded-sm border border-warning bg-surface p-3 text-sm text-warning"
              >
                {t('launch.guardWarning')}
              </p>
            ) : null}
            {terminalOutcome === 'opened' && terminalSession !== null ? (
              <p role="status" className="sbx-muted m-0 text-sm">
                {t('launch.terminalOpened', { session: terminalSession })}
              </p>
            ) : terminalOutcome === 'demo' ? (
              <p role="status" className="sbx-muted m-0 text-sm">
                {t('launch.terminalDemo')}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              {address ? (
                <>
                  <a
                    href={address}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={buttonVariants({
                      variant: 'primary',
                      size: 'sm',
                    })}
                  >
                    {t('launch.open')}
                  </a>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void copyAddress()}
                  >
                    {t('launch.copyAddress')}
                  </Button>
                </>
              ) : null}
              {serverMode ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void copyPassword()}
                >
                  {t('launch.copyPassword')}
                </Button>
              ) : null}
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void copyCommand()}
              >
                {t('launch.copyCommand')}
              </Button>
            </div>
            <code className="sbx-mono block rounded-xs border border-border bg-surface px-2 py-1 text-xs">
              {`sbx run --name ${sandboxName}`}
            </code>
          </section>
        ) : null}

        <div className="flex items-center gap-3">
          <Switch
            label={t('launch.log')}
            checked={logOpen}
            onCheckedChange={setLogOpen}
          />
          {logOpen ? (
            <LogViewer operationId={operation.id} height={200} />
          ) : null}
        </div>

        {notice ? (
          <Notification
            tone={notice.tone}
            title={notice.title}
            description={notice.description}
            onDismiss={() => setNotice(null)}
          />
        ) : null}

        {terminal && inWindow && operation.status !== 'succeeded' ? (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border-subtle pt-3">
            {windowMode?.failureAction ?? null}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => controller.close()}
            >
              {t('launch.close')}
            </Button>
          </div>
        ) : null}

        {terminal && !inWindow ? (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border-subtle pt-3">
            {operation.status !== 'succeeded' &&
            activeKeyContext === null &&
            !loginRequired ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setNotice(null)
                  void controller.retry()
                }}
              >
                {t('launch.retry')}
              </Button>
            ) : null}
            <Button
              variant="primary"
              size="sm"
              onClick={() => controller.close()}
            >
              {t('launch.close')}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  )
}
