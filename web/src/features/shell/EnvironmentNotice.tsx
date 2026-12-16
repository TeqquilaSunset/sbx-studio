// Объяснение ограниченного окружения (T-2.1.15, FR-GEN-10, NFR-REL-04):
// sbx не найден, демон sbx не отвечает или нет входа в Docker. Баннер с
// заголовком, пояснением и действием — по образцу прежнего SbxMissingState.

import type { ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { CircleAlert } from 'lucide-react'

import { queryKeys } from '@/shared/api'
import { healthKey } from '@/features/diagnostics/use-health'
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

  const recheck = () => {
    void queryClient.invalidateQueries({ queryKey: healthKey })
    void queryClient.invalidateQueries({ queryKey: queryKeys.status })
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
      <div className="flex flex-wrap items-center gap-3">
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
