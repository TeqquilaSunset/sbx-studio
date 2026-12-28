// Блок «Запуски» обзора (SC-01, T-2.1.16, FR-DASH-02): компактные карточки
// профилей с состоянием, адресом, запуском, открытием клиента и остановкой
// песочницы. Профилей нет — блок не показывается.

import { useId, useState } from 'react'
import { Link } from '@tanstack/react-router'

import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { queryKeys } from '@/shared/api'
import type { ErrorBody, Operation } from '@/shared/api/contracts'
import { Button, buttonVariants } from '@/shared/ui/button'
import { StatusBadge, type StatusTone } from '@/shared/ui/status-badge'
import { ErrorCard } from '@/features/shell/states'
import {
  useSandboxAction,
  useSandboxOperation,
} from '@/features/sandboxes/use-sandboxes-actions'

import { profileErrorBody } from './error-body'
import { useLaunch } from './launch-context'
import { useProfiles } from './use-profiles'

function StopControl({ name }: { name: string }) {
  const { t } = useTranslation('runs')
  const queryClient = useQueryClient()
  const action = useSandboxAction()
  const [operation, setOperation] = useState<Operation | null>(null)
  const [error, setError] = useState<ErrorBody | null>(null)
  const tracked = useSandboxOperation(operation, (done) => {
    if (done.status === 'succeeded') {
      setOperation(null)
    }
    void queryClient.invalidateQueries({ queryKey: queryKeys.profiles })
  })
  const busy = action.isPending || tracked.active

  const stop = () => {
    setError(null)
    action.mutate(
      { kind: 'stop', name },
      {
        onSuccess: (next) => {
          setOperation(next)
        },
        onError: (cause) => {
          setError(profileErrorBody(cause))
        },
      },
    )
  }

  const shownError = tracked.error ?? error
  return (
    <div className="flex flex-col items-start gap-1">
      <Button variant="secondary" size="sm" loading={busy} onClick={stop}>
        {busy ? t('overview.stopping') : t('overview.stop')}
      </Button>
      {shownError ? <ErrorCard error={shownError} /> : null}
    </div>
  )
}

export function RunsOverviewSection() {
  const { t } = useTranslation('runs')
  const titleId = useId()
  const profiles = useProfiles()
  const controller = useLaunch()
  const rows = profiles.data?.profiles ?? []

  if (rows.length === 0) return null

  return (
    <section
      aria-labelledby={titleId}
      className="flex min-w-0 flex-col gap-3"
      data-testid="overview-runs"
    >
      <div className="flex items-center gap-3">
        <h2 id={titleId} className="m-0 flex-1 text-lg font-medium">
          {t('overview.title')}
        </h2>
        <Link
          to="/runs"
          className="text-sm underline underline-offset-2 hover:text-fg-muted"
        >
          {t('title')}
        </Link>
      </div>
      <div className="flex flex-col gap-2">
        {rows.map((view) => {
          const profile = view.profile
          const sandbox = view.sandbox ?? null
          const running = sandbox?.state === 'running'
          const tone: StatusTone = running ? 'success' : 'neutral'
          const stateLabel = running
            ? t('list.stateRunning')
            : sandbox === null
              ? t('list.stateNotCreated')
              : sandbox.state === 'stopped'
                ? t('list.stateStopped')
                : t('list.stateUnknown', { state: sandbox.state })
          const sandboxName =
            sandbox?.name ||
            profile.sandbox?.name ||
            profile.image ||
            profile.id
          return (
            <article
              key={profile.id}
              data-testid="overview-profile"
              data-profile-id={profile.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-sm border border-border bg-surface px-3 py-2"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span className="font-medium">
                    {profile.title || profile.id}
                  </span>
                  <StatusBadge tone={tone}>{stateLabel}</StatusBadge>
                </div>
                {view.address ? (
                  <a
                    href={view.address}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="sbx-mono block truncate text-sm underline underline-offset-2 hover:text-fg-muted"
                  >
                    {view.address}
                  </a>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {running ? (
                  <>
                    {view.address ? (
                      <a
                        href={view.address}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={buttonVariants({
                          variant: 'primary',
                          size: 'sm',
                        })}
                      >
                        {t('overview.openClient')}
                      </a>
                    ) : null}
                    <StopControl name={sandboxName} />
                  </>
                ) : (
                  <Button
                    variant="primary"
                    size="sm"
                    loading={controller.busyId === profile.id}
                    onClick={() => void controller.launch(profile)}
                  >
                    {controller.busyId === profile.id
                      ? t('list.launching')
                      : t('overview.launch')}
                  </Button>
                )}
              </div>
            </article>
          )
        })}
      </div>
    </section>
  )
}
