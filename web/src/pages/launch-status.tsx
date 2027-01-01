// Ход запуска профиля в окне прогресса оболочки (FR-PRF-09, T-3.13.79):
// без каркаса, показывает шаги операции и итог; после успеха закрывается само
// через 5 секунд, если пользователь ничего не нажал.

import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearch } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import {
  api,
  applyOperation,
  isActiveOperationStatus,
  queryKeys,
} from '@/shared/api'
import { useTrackedOperation } from '@/shared/api/queries'
import type { ErrorBody, Operation } from '@/shared/api/contracts'
import { openOperationLog, showMainWindow } from '@/shared/desktop'
import { Button } from '@/shared/ui/button'
import { Notification } from '@/shared/ui/notification'
import { ErrorState, LoadingState } from '@/features/shell/states'
import { messageText } from '@/features/shell/message-text'
import { LaunchPanel } from '@/features/runs/LaunchPanel'
import { profileErrorBody } from '@/features/runs/error-body'
import {
  LaunchContext,
  type LaunchController,
} from '@/features/runs/launch-context'

const AUTO_CLOSE_MS = 5_000

export function LaunchStatusPage() {
  const { profile: profileId, operation: operationId } = useSearch({
    from: '/launch-status',
  })
  const { t, i18n } = useTranslation('runs')
  const queryClient = useQueryClient()
  const [interacted, setInteracted] = useState(false)
  const [cancelError, setCancelError] = useState<ErrorBody | null>(null)
  // Запуск, поданный заново из панели «Нужен ключ» после записи ключа
  const [adopted, setAdopted] = useState<Operation | null>(null)

  useEffect(() => {
    document.title = t('launchStatus.windowTitle')
  }, [t])

  const effectiveId = adopted?.id ?? (operationId === '' ? null : operationId)
  const operation = useTrackedOperation(effectiveId)
  const profile = useQuery({
    queryKey: queryKeys.profile(profileId),
    queryFn: () => api.readProfile(profileId),
    enabled: profileId !== '',
  })

  const current = operation.data ?? adopted ?? undefined
  const succeeded = current?.status === 'succeeded'
  const active =
    current !== undefined && isActiveOperationStatus(current.status)
  const createdMs =
    current === undefined ? 0 : new Date(current.createdAt).getTime()
  const startedAt = Number.isNaN(createdMs) ? 0 : createdMs
  const activeOperationId = current?.id ?? operationId

  useEffect(() => {
    if (!succeeded || interacted) return
    const timer = setTimeout(() => {
      window.close()
    }, AUTO_CLOSE_MS)
    return () => clearTimeout(timer)
  }, [succeeded, interacted])

  const cancel = useMemo(
    () => async () => {
      if (activeOperationId === '') return
      try {
        const next = await api.cancelOperation(activeOperationId)
        applyOperation(queryClient, next)
      } catch (error) {
        setCancelError(profileErrorBody(error))
      }
    },
    [activeOperationId, queryClient],
  )

  const controller = useMemo<LaunchController>(
    () => ({
      current: current ?? null,
      profile: profile.data?.profile ?? null,
      active,
      busyId: null,
      // Панель в окне показывает поданную операцию; подача заново — только
      // из панели «Нужен ключ» (запись ключа и повторный запуск).
      launch: () => Promise.resolve(),
      relaunch: async (target) => {
        const next = await api.launchProfile(target.id)
        applyOperation(queryClient, next)
        setCancelError(null)
        setAdopted(next)
        return next
      },
      retry: () => Promise.resolve(),
      cancel,
      close: () => {
        setInteracted(true)
        window.close()
      },
    }),
    [active, cancel, current, profile.data?.profile, queryClient],
  )

  if (profileId === '' || operationId === '') {
    return (
      <section className="flex flex-col gap-4 p-4">
        <p role="alert" className="m-0 text-sm">
          {t('launchStatus.missingParams')}
        </p>
      </section>
    )
  }

  if ((adopted === null && operation.isPending) || profile.isPending) {
    return (
      <section className="flex flex-col gap-4 p-4">
        <LoadingState label={t('launchStatus.loading')} />
      </section>
    )
  }

  if (adopted === null && operation.isError) {
    return (
      <section className="flex flex-col gap-4 p-4">
        <ErrorState
          error={operation.error}
          retry={() => void operation.refetch()}
        />
      </section>
    )
  }

  if (profile.isError || current === undefined) {
    return (
      <section className="flex flex-col gap-4 p-4">
        <ErrorState
          error={profile.error}
          retry={() => void profile.refetch()}
        />
      </section>
    )
  }

  const openMain = () => {
    setInteracted(true)
    if (showMainWindow()) {
      window.close()
    } else {
      window.location.assign('/')
    }
  }
  const closeWindow = () => {
    setInteracted(true)
    window.close()
  }
  const openLog = () => {
    setInteracted(true)
    if (!openOperationLog(activeOperationId)) {
      window.location.assign(
        `/operations/${encodeURIComponent(activeOperationId)}`,
      )
    }
  }

  return (
    <LaunchContext.Provider value={controller}>
      <section
        className="flex min-h-full flex-col"
        aria-label={t('launchStatus.title')}
        onClick={() => setInteracted(true)}
        onKeyDown={() => setInteracted(true)}
      >
        <LaunchPanel
          profile={profile.data.profile}
          operation={current}
          startedAt={startedAt}
          windowMode={{
            successActions: (
              <>
                <Button variant="primary" size="sm" onClick={openMain}>
                  {t('launchStatus.openApp')}
                </Button>
                <Button variant="secondary" size="sm" onClick={closeWindow}>
                  {t('launchStatus.close')}
                </Button>
              </>
            ),
            failureAction: (
              <Button variant="primary" size="sm" onClick={openLog}>
                {t('launchStatus.openLog')}
              </Button>
            ),
          }}
        />
        {cancelError ? (
          <div data-error-code={cancelError.code} className="p-4">
            <Notification
              tone="error"
              title={t('launchStatus.cancelFailed')}
              description={messageText(i18n, {
                code: cancelError.code,
                params: cancelError.params,
              })}
              onDismiss={() => setCancelError(null)}
            />
          </div>
        ) : null}
      </section>
    </LaunchContext.Provider>
  )
}
