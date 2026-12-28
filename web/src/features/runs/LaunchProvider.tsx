// Провайдер запуска профиля: подача операции `profile.launch`, слежение за
// ней по кешу и событиям, уведомления об ошибках подачи и панель прогресса.

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { api, applyOperation, queryKeys, shareOperation } from '@/shared/api'
import type { ErrorBody, Operation, Profile } from '@/shared/api/contracts'
import { Notification } from '@/shared/ui/notification'

import { profileErrorBody } from './error-body'
import { LaunchPanel } from './LaunchPanel'
import { LaunchContext, type LaunchController } from './launch-context'
import { messageText } from '@/features/shell/message-text'

const OPERATION_POLL_MS = 400

function isActiveStatus(status: Operation['status']): boolean {
  return status === 'queued' || status === 'running' || status === 'cancelling'
}

interface LaunchSession {
  profile: Profile
  operation: Operation
  startedAt: number
}

interface SubmitNotice {
  title: string
  body: ErrorBody
}

export function LaunchProvider({ children }: { children: ReactNode }) {
  const { t, i18n } = useTranslation(['runs', 'common'])
  const queryClient = useQueryClient()
  const [session, setSession] = useState<LaunchSession | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [notice, setNotice] = useState<SubmitNotice | null>(null)

  const operation = session?.operation ?? null
  const active = operation !== null && isActiveStatus(operation.status)
  const tracked = useQuery({
    queryKey: queryKeys.operation(operation?.id ?? ''),
    queryFn: () => api.getOperation(operation?.id as string),
    enabled: active,
    structuralSharing: shareOperation,
    refetchInterval: (state) => {
      const status = state.state.data?.status ?? operation?.status
      return status !== undefined && isActiveStatus(status)
        ? OPERATION_POLL_MS
        : false
    },
  })
  const current = tracked.data ?? operation
  const handledRef = useRef<string | null>(null)

  useEffect(() => {
    if (!current) return
    if (isActiveStatus(current.status)) return
    if (handledRef.current === current.id) return
    handledRef.current = current.id
    void queryClient.invalidateQueries({ queryKey: queryKeys.profiles })
    void queryClient.invalidateQueries({ queryKey: queryKeys.sandboxes })
    void queryClient.invalidateQueries({ queryKey: queryKeys.operations })
  }, [current, queryClient])

  const launch = useCallback(
    async (target: Profile) => {
      setNotice(null)
      setBusyId(target.id)
      try {
        const next = await api.launchProfile(target.id)
        applyOperation(queryClient, next)
        setSession({
          profile: target,
          operation: next,
          startedAt: Date.now(),
        })
      } catch (error) {
        const body = profileErrorBody(error)
        setNotice({
          title:
            body.code === 'system.no_sbx'
              ? t('launch.noSbxTitle')
              : t('launch.startFailed'),
          body,
        })
      } finally {
        setBusyId(null)
      }
    },
    [queryClient, t],
  )

  const retry = useCallback(async () => {
    if (!session) return
    await launch(session.profile)
  }, [launch, session])

  const cancel = useCallback(async () => {
    if (!current) return
    try {
      const updated = await api.cancelOperation(current.id)
      applyOperation(queryClient, updated)
    } catch (error) {
      const body = profileErrorBody(error)
      setNotice({ title: t('launch.cancelFailed'), body })
    }
  }, [current, queryClient, t])

  const close = useCallback(() => {
    if (current && isActiveStatus(current.status)) return
    setSession(null)
  }, [current])

  const controller = useMemo<LaunchController>(
    () => ({
      current: current ?? null,
      profile: session?.profile ?? null,
      active,
      busyId,
      launch,
      retry,
      cancel,
      close,
    }),
    [active, busyId, cancel, close, current, launch, retry, session?.profile],
  )

  const noticeDescription = notice
    ? messageText(i18n, { code: notice.body.code, params: notice.body.params })
    : ''

  return (
    <LaunchContext.Provider value={controller}>
      {children}
      {session && current ? (
        <LaunchPanel
          profile={session.profile}
          operation={current}
          startedAt={session.startedAt}
        />
      ) : null}
      {notice ? (
        <div
          data-error-code={notice.body.code}
          className="fixed top-4 right-4 z-[60] flex w-[min(420px,calc(100vw-2rem))] flex-col gap-2"
        >
          <Notification
            tone="error"
            title={notice.title}
            description={noticeDescription}
            onDismiss={() => setNotice(null)}
          />
        </div>
      ) : null}
    </LaunchContext.Provider>
  )
}
