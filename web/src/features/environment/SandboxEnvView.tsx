// Фактические переменные песочницы (SC-15, FR-ENV-05): GET
// /sandboxes/{name}/env. Остановленная песочница даёт 409 env.sandbox_stopped
// — показываем пояснение и не поднимаем её; без sbx — EnvironmentNotice.

import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ApiError, api } from '@/shared/api'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { useEnvironment } from '@/features/shell/use-environment'
import { EmptyState, ErrorCard, LoadingState } from '@/features/shell/states'
import { issueText } from '@/features/network/issue-text'
import { Button } from '@/shared/ui/button'
import { Banner } from '@/shared/ui/banner'

import { EnvEntriesTable } from './EnvEntriesTable'

export interface SandboxEnvViewProps {
  name: string
  /** Состояние песочницы из списка/карточки: остановленную не запрашиваем */
  state?: string
}

export function SandboxEnvView({ name, state }: SandboxEnvViewProps) {
  const { t, i18n } = useTranslation(['environment', 'common'])
  const environment = useEnvironment()
  const stopped = state !== undefined && state !== '' && state !== 'running'

  const query = useQuery({
    queryKey: ['environment', 'sandbox-env', name],
    queryFn: () => api.sandboxEnv(name),
    enabled: name !== '' && !stopped && environment.kind === 'ok',
  })

  if (environment.kind === 'loading') {
    return <LoadingState label={t('variables.sandboxSection.loading')} />
  }
  if (environment.kind !== 'ok') {
    return <EnvironmentNotice kind={environment.kind} />
  }
  if (stopped) {
    return (
      <Banner
        title={issueText(
          i18n,
          { code: 'env.sandbox_stopped', params: { name } },
          ['environment', 'common'],
        )}
      />
    )
  }
  if (query.isPending) {
    return <LoadingState label={t('variables.sandboxSection.loading')} />
  }
  if (query.isError) {
    const error = query.error
    if (error instanceof ApiError) {
      if (error.status === 503 && error.body.code === 'system.no_sbx') {
        return <EnvironmentNotice kind="no_sbx" />
      }
      if (error.body.code === 'env.sandbox_stopped') {
        return (
          <Banner
            title={issueText(i18n, error.body, ['environment', 'common'])}
          />
        )
      }
      return (
        <div className="flex flex-col items-start gap-2">
          <ErrorCard error={error.body} />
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
          {t('variables.sandboxSection.loadFailed')}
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

  const entries = query.data?.entries ?? []
  if (entries.length === 0) {
    return (
      <EmptyState
        title={t('variables.sandboxSection.empty')}
        hint={t('variables.sandboxSection.emptyHint')}
      />
    )
  }
  return (
    <EnvEntriesTable
      key={name}
      entries={entries}
      kind="sandbox"
      sandbox={name}
      ariaLabel={t('variables.sandboxSection.tableLabel', { name })}
      emptyTitle={t('variables.sandboxSection.empty')}
      emptyHint={t('variables.sandboxSection.emptyHint')}
    />
  )
}
