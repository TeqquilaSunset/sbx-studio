// Объяснение ограниченного окружения (T-2.1.15, FR-GEN-10, NFR-REL-04):
// sbx не найден, демон sbx не отвечает или нет входа в Docker. Баннер с
// заголовком, пояснением и действием — по образцу прежнего SbxMissingState.
// У остановленного демона основное действие — запустить его (T-3.6.1,
// FR-DIA-07): операция с ходом и журналом; после успеха баннер исчезает —
// здоровье перечитывается после отправки и по событию завершения операции.

import { useState, type ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { CircleAlert } from 'lucide-react'

import { queryKeys } from '@/shared/api'
import { healthKey } from '@/features/diagnostics/use-health'
import { DaemonOperationView } from '@/features/diagnostics/DaemonOperationView'
import { useDaemonAction } from '@/features/diagnostics/use-daemon'
import { Banner } from '@/shared/ui/banner'
import { Button } from '@/shared/ui/button'

import type { EnvironmentKind } from './use-environment'

export type EnvironmentNoticeKind = Exclude<EnvironmentKind, 'loading' | 'ok'>

export interface EnvironmentNoticeProps {
  kind: EnvironmentNoticeKind
  /** Своё действие вместо стандартного (например, ссылка по месту) */
  action?: ReactNode
}

export function EnvironmentNotice({ kind, action }: EnvironmentNoticeProps) {
  const { t } = useTranslation('shell')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const daemonSubmit = useDaemonAction()
  const [daemonOpId, setDaemonOpId] = useState<string | null>(null)

  const recheck = () => {
    void queryClient.invalidateQueries({ queryKey: healthKey })
    void queryClient.invalidateQueries({ queryKey: queryKeys.status })
  }

  const startDaemon = () => {
    daemonSubmit.mutate('start', {
      onSuccess: (operation) => setDaemonOpId(operation.id),
    })
  }

  const defaultAction =
    kind === 'no_sbx' ? (
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          void navigate({ to: '/onboarding' })
        }}
      >
        {t('environment.no_sbx.action')}
      </Button>
    ) : kind === 'daemon_down' ? (
      <div className="flex flex-col items-start gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            size="sm"
            disabled={daemonSubmit.isPending}
            onClick={startDaemon}
          >
            {t('environment.daemon_down.start')}
          </Button>
          <Button variant="secondary" size="sm" onClick={recheck}>
            {t('environment.daemon_down.retry')}
          </Button>
          <Link
            to="/diagnostics"
            className="text-sm underline underline-offset-2 hover:text-fg-muted"
          >
            {t('environment.daemon_down.openDoctor')}
          </Link>
        </div>
        {daemonOpId !== null || daemonSubmit.error ? (
          <DaemonOperationView
            operationId={daemonOpId}
            action="start"
            submitError={daemonSubmit.error}
            className="w-full max-w-2xl border-border bg-surface p-3"
          />
        ) : null}
      </div>
    ) : (
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          void navigate({ to: '/login' })
        }}
      >
        {t('environment.no_auth.action')}
      </Button>
    )

  return (
    <div data-environment-notice={kind}>
      <Banner
        icon={CircleAlert}
        title={t(`environment.${kind}.title`)}
        description={t(`environment.${kind}.description`)}
        action={action ?? defaultAction}
      />
    </div>
  )
}
