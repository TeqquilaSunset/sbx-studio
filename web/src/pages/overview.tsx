// Обзор (SC-01, T-2.1.14/17/18, FR-DASH-01/03/04/05/06): панель здоровья
// окружения, блок «Требует внимания» с оповещениями (FR-DASH-04), таблица
// песочниц с живым обновлением и последние операции. Кнопка «Обновить»
// инвалидирует запросы обзора без сетевой пробы окружения (GET /system/health),
// а также оповещения; изменения также приходят событиями op.updated и
// sandbox.updated.

import { useId } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { RefreshCw } from 'lucide-react'

import { queryKeys } from '@/shared/api'
import { useOperations } from '@/shared/api/queries'
import { Button } from '@/shared/ui/button'
import { EmptyStateAction } from '@/shared/ui/empty-state'
import { OperationListItem } from '@/features/operations/OperationListItem'
import { AlertsSection } from '@/features/overview/AlertsSection'
import { alertsKey } from '@/features/overview/use-alerts'
import { HealthPanel } from '@/features/overview/HealthPanel'
import { RunsOverviewSection } from '@/features/runs/RunsOverviewSection'
import { SandboxesSection } from '@/features/sandboxes/SandboxesSection'
import { EmptyState, ErrorState, LoadingState } from '@/features/shell/states'

const RECENT_LIMIT = 5

export function OverviewPage() {
  const { t } = useTranslation('overview')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const operations = useOperations()
  const opsTitleId = useId()

  // Кнопка: немедленное перечитывание окружения (без сетевой пробы),
  // оповещений, песочниц и операций; иначе данные приходят по событиям
  const refresh = () => {
    void queryClient.invalidateQueries({
      queryKey: ['diagnostics', 'health'],
    })
    void queryClient.invalidateQueries({ queryKey: alertsKey })
    void queryClient.invalidateQueries({ queryKey: ['sandboxes'] })
    void queryClient.invalidateQueries({ queryKey: queryKeys.operations })
  }

  const recent = (operations.data ?? []).slice(0, RECENT_LIMIT)

  return (
    <section aria-label={t('title')} className="flex flex-col gap-6">
      <div className="flex items-center gap-3">
        <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
          {t('title')}
        </h1>
        <Button
          variant="secondary"
          size="sm"
          className="ml-auto"
          onClick={refresh}
          title={t('refreshAria')}
        >
          <RefreshCw aria-hidden />
          {t('refresh')}
        </Button>
      </div>

      <HealthPanel />

      <AlertsSection />

      <RunsOverviewSection />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <SandboxesSection />

        <section
          aria-labelledby={opsTitleId}
          className="flex min-w-0 flex-col gap-3"
        >
          <h2 id={opsTitleId} className="m-0 text-lg font-medium">
            {t('operations')}
          </h2>
          {operations.isPending ? (
            <LoadingState label={t('operationsSlowLoading')} />
          ) : operations.isError ? (
            <ErrorState
              error={operations.error}
              retry={() => void operations.refetch()}
            />
          ) : recent.length === 0 ? (
            <EmptyState
              title={t('operationsEmpty')}
              hint={t('operationsEmptyHint')}
              action={
                <EmptyStateAction
                  onClick={() => {
                    void navigate({ to: '/operations' })
                  }}
                >
                  {t('operationsEmptyAction')}
                </EmptyStateAction>
              }
            />
          ) : (
            <div className="flex flex-col gap-2">
              {recent.map((operation) => (
                <OperationListItem
                  key={operation.id}
                  operation={operation}
                  onOpen={(id) => {
                    void navigate({ to: '/operations/$id', params: { id } })
                  }}
                />
              ))}
            </div>
          )}
        </section>
      </div>
    </section>
  )
}
